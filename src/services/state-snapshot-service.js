/**
 * 结构性改动的快照栈（撤销 / 重做）。
 *
 * 核心原则：
 *   记录发生在「写入的必经之路」（store 层的收口函数 requestRecord），
 *   而不是靠每个调用方自觉 markChanged；
 *   撤销/重做写回时绕开收口、直接写字段，所以永远不会自激。
 *
 * 具体约定：
 * 1. 快照 = 纯 JSON 深拷贝，只含「正文 + 区间」。
 *    - `changed/updatedAt/approvedAt/checkedAt` 是显示标记，拍快照时就剥掉：
 *      界面每次刷新都会翻 changed，带着它会让"刷新一下"被当成新的一步；
 *      写回时也不还原它，由 syncSegmentStaleState() 按真实消息重算。
 *    - `approvedBaseline*` 是里程碑，不进快照、不进指纹、不写回：
 *      撤销采纳总结不会推翻里程碑，再点「恢复原版」仍回到该里程碑。
 * 2. 同一 tick 内多次写入合并成一步（微任务），避免"文本新/区间旧"的中间态被记录。
 *    包在 commitStructuralChange 里的事务，内部写入一律不记，事务结束记一步。
 * 3. 指针在中间（有重做尾巴）时记录 → 原地替换当前条目，绝不截断未来。
 * 4. 撤销到底有地板：第一个非空快照。空聊天不能被撤成空。
 * 5. 按钮可用性带「漂移兜底」：即使有没被记录的写入，撤销也不会灰死。
 * 6. 撤销/重做写完回读校验，不一致明确报出来。
 * 7. 栈按 chatKey 隔离并持久化到 sessionStorage（12 小时），刷新页面不丢。
 * 8. 撤销"删除此段"时，若当前暂停是那次操作导致的（reason=manual-operation），
 *    自动把自动化恢复运行。
 */

import { ensureChatStore, getCurrentChatKey } from "../core/context.js";
import { saveMetadataDebounced } from "/scripts/extensions.js";
import { checkAlignment, parseSummaryBlocks } from "./summary-blocks.js";

const MAX_UNDO_STEPS = 10;
const STORAGE_PREFIX = "memoir:history:";
const STORAGE_LIMIT = 1_500_000; // 单聊天历史最大字符数，超了从最老的丢
const STORAGE_TTL = 12 * 60 * 60 * 1000; // 12 小时
// 快照结构变了就换版本号：旧版本留下的历史一律作废，
// 免得刷新/升级后第一次撤销跳到一个你根本没见过的中间状态。
const HISTORY_VERSION = 2;
const stacks = new Map();

// 只影响「显示状态」、不影响内容的区间字段
const VOLATILE_RANGE_KEYS = new Set([
    "changed",
    "updatedAt",
    "approvedAt",
    "checkedAt",
]);

// ---- 记录节流 / 事务 ----
let recordQueued = false;
let txDepth = 0;
let scopeLabel = "";

function jsonClone(value) {
    if (value == null) return value;
    try {
        return JSON.parse(JSON.stringify(value));
    } catch {
        return null;
    }
}

/** 只留内容字段：显示标记全部剥掉，写回后由重新校验补上 */
export function contentRanges(ranges) {
    return (ranges || []).map((range) => {
        const copy = {};
        for (const [key, value] of Object.entries(range || {})) {
            if (VOLATILE_RANGE_KEYS.has(key)) continue;
            copy[key] = value;
        }
        return copy;
    });
}

/** 当前库里的完整状态（纯 JSON，不含 baseline） */
function readDoc() {
    const store = ensureChatStore();
    return {
        summary: String(store.cumulativeSummary || ""),
        ranges: contentRanges(jsonClone(store.approvedRanges || []) || []),
        automation: store.automation
            ? {
                  paused: store.automation.paused === true,
                  reason: String(store.automation.reason || ""),
              }
            : null,
    };
}

/** 内容指纹：只比会丢的东西（正文 + 区间），不含 baseline / 暂停状态 */
function docKey(doc) {
    if (!doc) return "";
    return JSON.stringify([
        String(doc.summary || ""),
        contentRanges(doc.ranges || []),
    ]);
}

function isBlankDoc(doc) {
    return !String(doc?.summary || "").trim() && !(doc?.ranges || []).length;
}

function storage() {
    try {
        return globalThis.sessionStorage || null;
    } catch {
        return null;
    }
}

function persist(stack) {
    const store = storage();
    if (!store || !stack?.key) return;
    try {
        let payload = JSON.stringify({
            v: HISTORY_VERSION,
            savedAt: Date.now(),
            index: stack.index,
            entries: stack.entries,
        });
        while (
            payload.length > STORAGE_LIMIT &&
            stack.entries.length > 1 &&
            stack.index > 0
        ) {
            stack.entries.shift();
            stack.index -= 1;
            payload = JSON.stringify({
                v: HISTORY_VERSION,
                savedAt: Date.now(),
                index: stack.index,
                entries: stack.entries,
            });
        }
        store.setItem(STORAGE_PREFIX + stack.key, payload);
    } catch {
        /* 存不进就算了，内存里还能撤 */
    }
}

function loadPersisted(key) {
    const store = storage();
    if (!store || !key) return null;
    try {
        const raw = store.getItem(STORAGE_PREFIX + key);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (Number(parsed?.v) !== HISTORY_VERSION) {
            store.removeItem(STORAGE_PREFIX + key);
            return null;
        }
        if (!Array.isArray(parsed?.entries) || !parsed.entries.length) return null;
        if (Date.now() - Number(parsed.savedAt || 0) > STORAGE_TTL) {
            store.removeItem(STORAGE_PREFIX + key);
            return null;
        }
        const entries = parsed.entries
            .filter((entry) => entry && entry.doc)
            .map((entry) => ({
                label: String(entry.label || ""),
                at: Number(entry.at || 0),
                pauseResume: entry.pauseResume === true,
                doc: {
                    summary: String(entry.doc.summary || ""),
                    ranges: contentRanges(entry.doc.ranges || []),
                    automation: entry.doc.automation
                        ? {
                              paused: entry.doc.automation.paused === true,
                              reason: String(entry.doc.automation.reason || ""),
                          }
                        : null,
                },
            }));
        if (!entries.length) return null;
        const index = Math.min(
            Math.max(0, Number(parsed.index) || 0),
            entries.length - 1,
        );
        return { entries, index };
    } catch {
        return null;
    }
}

function stackFor(chatKey) {
    let stack = stacks.get(chatKey);
    if (!stack) {
        stack = { key: chatKey, entries: [], index: -1 };
        stacks.set(chatKey, stack);
    }
    return stack;
}

export function ensureHistory() {
    const key = getCurrentChatKey();
    const stack = stackFor(key);
    if (!stack.entries.length) {
        const restored = loadPersisted(key);
        if (restored) {
            // "漂移"只可能活在当前这一页里；刷新/换版本之后对不上，
            // 说明这是上一段会话留下的历史，直接作废（否则第一次撤销
            // 会突然跳到一个你没见过的中间状态，看起来像丢了总结）。
            const top = restored.entries[restored.index];
            if (top && docKey(top.doc) === docKey(readDoc())) {
                stack.entries = restored.entries;
                stack.index = restored.index;
            } else {
                const store = storage();
                try {
                    store?.removeItem(STORAGE_PREFIX + key);
                } catch {
                    /* ignore */
                }
            }
        }
    }
    if (!stack.entries.length) {
        stack.entries.push({
            label: "初始状态",
            at: Date.now(),
            doc: readDoc(),
        });
        stack.index = 0;
        persist(stack);
    }
    return stack;
}

export function resetHistory(key = getCurrentChatKey()) {
    stacks.delete(key);
    const store = storage();
    try {
        if (key) store?.removeItem(STORAGE_PREFIX + key);
    } catch {
        /* ignore */
    }
}

/** 兼容旧接口 */
export function captureSnapshot(label = "") {
    const doc = readDoc();
    return { label, summary: doc.summary, ranges: doc.ranges, at: Date.now() };
}

/** 兼容旧接口：把一份快照写回库里，绝不记录历史 */
export function applySnapshot(snapshot) {
    applyDoc(snapshot || {});
}

/**
 * 写回快照。
 * - 不碰 approvedBaseline*（里程碑）
 * - 不还原 changed（交给重新校验）
 * - 顺手处理"撤销删除后自动化还停着"的问题
 * 返回 { resumed } 供 UI 决定要不要 schedule()
 */
function applyDoc(doc, { allowResume = false } = {}) {
    const store = ensureChatStore();
    store.cumulativeSummary = String(doc.summary || "");
    store.approvedRanges = contentRanges(jsonClone(doc.ranges || []) || []);
    store.updatedAt = Date.now();

    let resumed = false;
    const automation = store.automation;
    const want = doc.automation;
    if (
        allowResume &&
        automation &&
        want &&
        want.paused === false &&
        automation.paused === true &&
        automation.reason === "manual-operation"
    ) {
        automation.paused = false;
        automation.reason = "";
        if (automation.status === "paused") automation.status = "idle";
        resumed = true;
    }

    saveMetadataDebounced();
    return { resumed };
}

/**
 * 压一步。
 * - 内容和栈顶一致 → 只刷新时间，不新增；
 * - 指针在末尾 → 追加；
 * - 指针在中间 → 原地替换，绝不截断未来。
 */
function pushDoc(stack, doc, label) {
    const key = docKey(doc);
    // 每记录一步，顺手清掉已经对不上的融合快照，别让它在存档里长期占体积
    pruneFusionSnapshot(doc);
    const current = stack.entries[stack.index];
    if (current && docKey(current.doc) === key) {
        current.doc = doc;
        current.at = Date.now();
        if (!current.label && label) current.label = label;
        persist(stack);
        return;
    }
    if (stack.index < stack.entries.length - 1) {
        // 撤回后又改动：插入一步并保留后面的步骤。
        // 不能截断（用户会丢步骤），也不能覆盖当前格（当前那一步就没了），
        // 所以插在当前格之后 —— 撤回永远能回到刚才看到的样子。
        stack.entries.splice(stack.index + 1, 0, {
            label: label || current?.label || "",
            at: Date.now(),
            doc,
        });
        stack.index += 1;
    } else {
        stack.entries.push({ label: label || "", at: Date.now(), doc });
        stack.index = stack.entries.length - 1;
    }
    while (stack.entries.length > MAX_UNDO_STEPS + 1) {
        stack.entries.shift();
        stack.index -= 1;
    }
    if (stack.index < 0) stack.index = 0;
    persist(stack);
}

/** 把「库里的真实现状」和「栈顶」对齐（外部改动兜底） */
function syncWithStore(stack) {
    const current = readDoc();
    const top = stack.entries[stack.index];
    if (!top) {
        pushDoc(stack, current, "初始状态");
        return;
    }
    if (docKey(top.doc) === docKey(current)) {
        // 内容一样，但暂停状态可能变了：顺手同步，不产生新步
        top.doc = { ...top.doc, automation: current.automation };
        return;
    }
    pushDoc(stack, current, "外部改动");
}

function floorIndex(stack) {
    for (let i = 0; i < stack.entries.length; i++) {
        if (!isBlankDoc(stack.entries[i].doc)) return i;
    }
    return Math.max(0, stack.entries.length - 1);
}

/** 库里现状是否已经偏离栈顶（有没被记录的写入） */
function hasDrift(stack) {
    const top = stack.entries[stack.index];
    if (!top) return true;
    return docKey(top.doc) !== docKey(readDoc());
}

export function historyState() {
    const stack = ensureHistory();
    const floor = floorIndex(stack);
    const drifted = hasDrift(stack);
    const current = stack.entries[stack.index];
    const next = stack.entries[stack.index + 1];
    const liveDoc = readDoc();
    const snapshotUndo =
        stack.index <= floor && Boolean(fusionUndoDoc(liveDoc));
    const snapshotRedo =
        stack.index >= stack.entries.length - 1 &&
        Boolean(fusionRedoDoc(liveDoc));
    const undoLabel = snapshotUndo
        ? "融合"
        : (current?.label || "").replace(/:before$/, "");
    const redoLabel = snapshotRedo
        ? "融合"
        : (next?.label || "").replace(/:before$/, "");
    return {
        canUndo: drifted || stack.index > floor || snapshotUndo,
        canRedo: stack.index < stack.entries.length - 1 || snapshotRedo,
        drifted,
        depth: Math.max(0, stack.index - floor),
        index: stack.index,
        total: stack.entries.length,
        maxSteps: MAX_UNDO_STEPS,
        currentLabel: (current?.label || "").replace(/:before$/, ""),
        undoLabel,
        redoLabel,
    };
}

/**
 * 盘上的内容是不是"我们自己历史上的某一格"。
 * 用来区分两种情况：
 *   - 只是还没落盘（盘上=刚才那一格）→ 可以放心先保存再继续
 *   - 别人/别的标签页改了（盘上=没见过的内容）→ 必须报冲突，不能覆盖
 */
export function isKnownDocState(doc) {
    if (!doc) return false;
    // 两种形状都要认：历史里的快照 {summary, ranges}，
    // 以及存档 store {cumulativeSummary, approvedRanges}。
    // 以前只认前者，传 store 进来永远 false，"先落盘再重试"形同虚设。
    const normalized =
        Array.isArray(doc.ranges) || typeof doc.summary === "string"
            ? doc
            : {
                  summary: String(doc.cumulativeSummary || ""),
                  ranges: doc.approvedRanges || [],
              };
    if (!Array.isArray(normalized.ranges) && !normalized.summary) return false;
    const key = docKey(normalized);
    if (!key) return false;
    const stack = ensureHistory();
    return stack.entries.some((entry) => docKey(entry.doc) === key);
}

/** 只读：给"步骤列表"用 */
export function historySteps() {
    const stack = ensureHistory();
    return {
        index: stack.index,
        floor: floorIndex(stack),
        steps: stack.entries.map((entry, i) => ({
            index: i,
            label: (entry.label || "").replace(/:before$/, ""),
            rawLabel: entry.label || "",
            at: entry.at || 0,
            current: i === stack.index,
            blank: isBlankDoc(entry.doc),
        })),
    };
}

// ---- 记录入口 ----

/**
 * 给一整个异步操作打标签（例如融合压缩）。
 * 收口函数触发的记录会优先用这个标签。
 */
export function beginScope(label = "") {
    if (label) scopeLabel = String(label);
}

export function endScope() {
    scopeLabel = "";
}

/**
 * store 层写完之后调这里。同一 tick 内的多次调用只记一步。
 * 事务（commitStructuralChange）内部调用会被忽略，由事务结束时统一记录。
 */
export function requestRecord(label = "") {
    if (txDepth > 0) return;
    if (recordQueued) return;
    // 标签在"入队那一刻"定死：出队时作用域可能已经结束了
    const resolved = scopeLabel || label;
    recordQueued = true;
    const flush = () => {
        recordQueued = false;
        try {
            markChanged(resolved);
        } catch {
            /* 记录失败绝不能影响写入本身 */
        }
    };
    if (typeof queueMicrotask === "function") queueMicrotask(flush);
    else Promise.resolve().then(flush);
}

/** 自由编辑类操作开始前调用：把真正的前态记牢 */
export function beginEdit() {
    syncWithStore(ensureHistory());
}

/** 直接记一步（内部用；UI 一般不用再调） */
export function markChanged(label = "") {
    const stack = ensureHistory();
    pushDoc(stack, readDoc(), label);
}

/**
 * 融合这类"把多段压成一段"的操作，撤不回来代价太大：
 * 开跑前把前态存进聊天存档，跑完再存后态，并且**保留最近几次**（链）。
 * 存成前后两态之后，刷新页面、换标签页也能来回撤/重做，重做不用再调模型；
 * 连着融合好几次也能一层层退回去，不会被下一次融合直接抹掉。
 */
const MAX_FUSION_STEPS = 3;

function fusionChain() {
    const store = ensureChatStore();
    let dirty = false;
    if (store.fusionBackup) {
        delete store.fusionBackup; // 旧版单向前态备份
        dirty = true;
    }
    if (store.fusionSnapshot) {
        const old = store.fusionSnapshot;
        if (old?.after && old.keyAfter && old.keyBefore) {
            store.fusionSnapshots = [
                {
                    v: 2,
                    at: old.createdAt || Date.now(),
                    before: old.before,
                    after: old.after,
                    keyBefore: old.keyBefore,
                    keyAfter: old.keyAfter,
                },
            ];
        }
        delete store.fusionSnapshot;
        dirty = true;
    }
    if (!Array.isArray(store.fusionSnapshots)) {
        store.fusionSnapshots = [];
        dirty = true;
    }
    if (dirty) saveMetadataDebounced();
    return store.fusionSnapshots;
}

export function markFusionSnapshot() {
    const store = ensureChatStore();
    const doc = readDoc();
    fusionChain();
    store.fusionPending = {
        at: Date.now(),
        before: { summary: doc.summary, ranges: doc.ranges },
        keyBefore: docKey(doc),
    };
    saveMetadataDebounced();
}

/** 融合写完之后把"后态"补齐，连同前态一起压进链里 */
export function sealFusionSnapshot() {
    const store = ensureChatStore();
    const chain = fusionChain();
    const pending = store.fusionPending;
    delete store.fusionPending;
    if (!pending?.keyBefore) {
        saveMetadataDebounced();
        return;
    }
    const doc = readDoc();
    chain.push({
        v: 2,
        at: Date.now(),
        before: pending.before,
        after: { summary: doc.summary, ranges: doc.ranges },
        keyBefore: pending.keyBefore,
        keyAfter: docKey(doc),
    });
    while (chain.length > MAX_FUSION_STEPS) chain.shift();
    saveMetadataDebounced();
}

/**
 * 当前内容落在链上哪一格。
 * 撤销只认"融合后"，重做只认"融合前"——连续融合时中间态既是上一条的 after
 * 又是下一条的 before，混在一起找会挑错方向。
 */
function findFusionEntry(key, side) {
    const chain = fusionChain();
    const field = side === "undo" ? "keyAfter" : "keyBefore";
    for (let i = chain.length - 1; i >= 0; i -= 1) {
        if (chain[i]?.[field] === key) return chain[i];
    }
    return null;
}

function fusionDocOf(side, current) {
    return {
        summary: String(side?.summary || ""),
        ranges: side?.ranges || [],
        automation: current.automation,
    };
}

function fusionUndoDoc(current, key) {
    const entry = findFusionEntry(key || docKey(current), "undo");
    if (!entry) return null;
    const doc = fusionDocOf(entry.before, current);
    return isBlankDoc(doc) ? null : doc;
}

function fusionRedoDoc(current, key) {
    const entry = findFusionEntry(key || docKey(current), "redo");
    if (!entry) return null;
    return fusionDocOf(entry.after, current);
}

/** 内容彻底离开融合链之后才清空，别在存档里白占体积 */
function pruneFusionSnapshot(current) {
    const store = ensureChatStore();
    if (store.fusionPending) return; // 融合正在跑，别动
    const chain = fusionChain();
    if (!chain.length) return;
    const key = docKey(current);
    if (chain.some((entry) => entry?.keyAfter === key || entry?.keyBefore === key))
        return;
    store.fusionSnapshots = [];
    saveMetadataDebounced();
}

/** 栈走不动时，用融合快照这一对来回翻 */
function applyFusionStep(stack, doc, label, direction) {
    if (direction === "undo") {
        // 把"融合前"插在当前这格之前，指针落在它上面：
        // 这样再按撤销不会跳回融合后，按重做才回到融合后
        stack.entries.splice(stack.index, 0, {
            label,
            at: Date.now(),
            doc,
        });
    } else {
        const next = stack.entries[stack.index + 1];
        if (next && docKey(next.doc) === docKey(doc)) {
            stack.index += 1;
        } else {
            stack.entries.push({ label, at: Date.now(), doc });
            stack.index = stack.entries.length - 1;
        }
    }
    while (stack.entries.length > MAX_UNDO_STEPS + 1) {
        stack.entries.shift();
        stack.index = Math.max(0, stack.index - 1);
    }
    applyDoc(doc);
    persist(stack);
}

/**
 * 给"当前这一步"打标记：这是靠停止自动化换来的改动（删除此段）。
 * 撤销回到它之前时，允许把暂停一并解除；其它步骤不会误触发。
 */
export function markResumePoint() {
    const stack = ensureHistory();
    const tag = () => {
        const entry = stack.entries[stack.index];
        if (!entry) return;
        entry.pauseResume = true;
        persist(stack);
    };
    // 如果刚好有一条写入还在微任务队列里，等它落地再打标记
    if (recordQueued) queueMicrotask(tag);
    else tag();
}

/**
 * 包一个结构性改动：记录前态 → 执行（内部写入不单独记）→ 对齐自检 → 失败整体回滚 → 记一步。
 */
export async function commitStructuralChange(label, mutate) {
    const stack = ensureHistory();
    syncWithStore(stack);
    const before = readDoc();
    const finalLabel = scopeLabel || label;

    txDepth += 1;
    let failure = null;
    try {
        await mutate();
    } catch (error) {
        failure = error;
    } finally {
        txDepth -= 1;
    }
    if (failure) {
        // 中途失败：整份退回操作前，绝不留下"半截改动"让随后的同步当成外部改动
        applyDoc(before);
        persist(stack);
        throw failure;
    }

    const after = readDoc();
    const check = checkAlignment(after.summary, after.ranges);
    if (!check.ok) {
        applyDoc(before);
        persist(stack);
        throw Object.assign(new Error(check.problems[0] || "inconsistent"), {
            code: "inconsistent",
        });
    }
    pushDoc(stack, after, finalLabel);
    return { label: finalLabel, summary: after.summary, ranges: after.ranges, at: Date.now() };
}

export function undo() {
    const stack = ensureHistory();
    syncWithStore(stack);
    const liveDoc = readDoc();
    const liveKey = docKey(liveDoc);
    pruneFusionSnapshot(liveDoc);

    const floor = floorIndex(stack);
    if (stack.index <= floor) {
        // 栈里已经没有更早的步骤了：当前正好是某次融合的结果，就退回那次融合前
        const doc = fusionUndoDoc(liveDoc, liveKey);
        if (doc) {
            applyFusionStep(stack, doc, "融合", "undo");
            return {
                ok: true,
                verified: docKey(readDoc()) === docKey(doc),
                automationResumed: false,
                label: "融合",
                targetLabel: "融合",
                segments: parseSummaryBlocks(doc.summary).blocks.length,
                ...historyState(),
            };
        }
        return { ok: false, reason: "start", ...historyState() };
    }

    let target = stack.index - 1;
    while (target > floor && isBlankDoc(stack.entries[target].doc)) target -= 1;
    if (target < floor || isBlankDoc(stack.entries[target].doc)) {
        return { ok: false, reason: "start", ...historyState() };
    }

    // 被撤掉的是"当前这一格怎么来的"
    const leavingEntry = stack.entries[stack.index];
    const leaving = (leavingEntry?.label || "").replace(/:before$/, "");
    const allowResume = leavingEntry?.pauseResume === true;
    stack.index = target;
    const entry = stack.entries[target];
    const { resumed } = applyDoc(entry.doc, { allowResume });
    persist(stack);

    const verified = docKey(readDoc()) === docKey(entry.doc);
    return {
        ok: true,
        verified,
        automationResumed: resumed,
        label: leaving,
        targetLabel: (entry.label || "").replace(/:before$/, ""),
        segments: parseSummaryBlocks(entry.doc.summary).blocks.length,
        ...historyState(),
    };
}

export function redo() {
    const stack = ensureHistory();
    syncWithStore(stack);
    const liveDoc = readDoc();
    const liveKey = docKey(liveDoc);
    pruneFusionSnapshot(liveDoc);

    if (stack.index >= stack.entries.length - 1) {
        // 栈走到头：当前正好是某次融合之前的样子，就重做回那次融合后
        const doc = fusionRedoDoc(liveDoc, liveKey);
        if (doc) {
            applyFusionStep(stack, doc, "融合", "redo");
            return {
                ok: true,
                verified: docKey(readDoc()) === docKey(doc),
                automationResumed: false,
                label: "融合",
                segments: parseSummaryBlocks(doc.summary).blocks.length,
                ...historyState(),
            };
        }
        return { ok: false, reason: "end", ...historyState() };
    }

    let target = stack.index + 1;
    while (
        target < stack.entries.length - 1 &&
        isBlankDoc(stack.entries[target].doc)
    ) {
        target += 1;
    }

    stack.index = target;
    const entry = stack.entries[target];
    const { resumed } = applyDoc(entry.doc);
    persist(stack);

    const verified = docKey(readDoc()) === docKey(entry.doc);
    return {
        ok: true,
        verified,
        automationResumed: resumed,
        label: (entry.label || "").replace(/:before$/, ""),
        segments: parseSummaryBlocks(entry.doc.summary).blocks.length,
        ...historyState(),
    };
}

