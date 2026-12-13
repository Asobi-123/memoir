/**
 * 重复区间对比 / 保留 / 合并。
 *
 * 只做三件事：对比、让用户选、把选中的那一份写回去。
 * 写入走 commitStructuralChange()，失败整体回滚；
 * 文本与区间永远同一次事务写入，不允许只改一边。
 */

import { t } from "../i18n.js";
import { notify } from "../utils.js";
import { ensureChatStore } from "../core/context.js";
import {
    getCumulativeSummary,
    overwriteApprovedRanges,
    saveCumulativeSummary,
} from "../state/chat-segment-store.js";
import { commitStructuralChange } from "../services/state-snapshot-service.js";
import { parseSummaryBlocks, buildSummaryText, checkAlignment, headerFor } from "../services/summary-blocks.js";
import { collectDuplicateGroups } from "../services/health-check-service.js";
import { diffText } from "./diff-util.js";
import { syncInjectionPrompt } from "../services/injection-service.js";
import { requestRefresh } from "./refresh-bus.js";

let overlay = null;
let state = null;
let keyHandler = null;

const DEFAULT_PER_PAGE = 3;

function esc(value) {
    return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
}

function buildState() {
    const store = ensureChatStore();
    const summary = getCumulativeSummary();
    const ranges = store.approvedRanges || [];
    const { blocks } = parseSummaryBlocks(summary);
    const groups = collectDuplicateGroups();

    if (!checkAlignment(summary, ranges).ok) {
        return { error: t("dup.misaligned") };
    }

    const entriesByRange = ranges.map((range, index) => ({
        rangeIndex: index,
        range,
        body: blocks[index] ? blocks[index].body : "",
    }));

    return {
        perPage: DEFAULT_PER_PAGE,
        page: 0,
        groups: groups.map((group) => {
            const entries = group.ranges
                .map((range) => entriesByRange.find((item) => item.range === range))
                .filter(Boolean);
            return {
                key: group.key,
                startMes: group.startMes,
                endMes: group.endMes,
                entries,
                winner: 0,
                round: 0,
                resolved: entries.length <= 1,
                mergePreview: null,
            };
        }),
    };
}

export function openDuplicatePanel() {
    // 面板被关掉时弹窗会跟着一起从 DOM 消失，这里兜底复位，避免之后再也打不开。
    if (overlay && !overlay.isConnected) closePanel();
    if (overlay) return;
    state = buildState();
    if (state.error) {
        notify("warning", state.error);
        return;
    }
    if (!state.groups.length) {
        notify("success", t("dup.none"));
        return;
    }

    // 挂在面板内部，继承 --cc-* 主题变量，也不会被面板的 z-index 盖住。
    // 面板没打开时退回 body，用 --fixed 走全屏兜底样式。
    const host = document.getElementById("cc-modal") || document.body;
    overlay = document.createElement("div");
    overlay.className =
        host === document.body ? "cc-dup-overlay cc-dup-overlay--fixed" : "cc-dup-overlay";
    overlay.innerHTML = `<div class="cc-dup-modal" role="dialog" aria-modal="true">
        <div class="cc-dup-head">
            <strong>${esc(t("dup.title"))}</strong>
            <span class="cc-dup-progress" id="cc-dup-progress"></span>
            <button class="cc-dup-close" id="cc-dup-close" title="${esc(t("dup.close"))}">×</button>
        </div>
        <div class="cc-dup-toolbar">
            <label class="cc-dup-perpage">${esc(t("dup.perPage"))}
                <input id="cc-dup-perpage" type="number" min="1" max="10" step="1" value="${state.perPage}">
            </label>
            <span class="cc-dup-legend">
                <mark class="cc-dup-mark">${esc(t("dup.legendLeft"))}</mark>
                <mark class="cc-dup-mark cc-dup-mark-b">${esc(t("dup.legendRight"))}</mark>
            </span>
        </div>
        <div class="cc-dup-body" id="cc-dup-body"></div>
        <div class="cc-dup-foot">
            <button class="cc-btn" id="cc-dup-cancel">${esc(t("dup.cancel"))}</button>
            <button class="cc-btn cc-btn-accent" id="cc-dup-apply">${esc(t("dup.apply"))}</button>
        </div>
    </div>`;
    host.appendChild(overlay);
    host.classList.add("cc-dup-lock");

    keyHandler = (event) => {
        if (event.key === "Escape") {
            event.stopPropagation();
            closePanel();
        }
    };
    document.addEventListener("keydown", keyHandler, true);

    // 遮罩铺满整个面板，点空白处不关闭：避免辛苦选到一半被误触清空。
    // 关闭只有三个入口：右上角 ×、底部「取消」、Esc。
    overlay.querySelector("#cc-dup-close").addEventListener("click", closePanel);
    overlay.querySelector("#cc-dup-cancel").addEventListener("click", closePanel);
    overlay.querySelector("#cc-dup-perpage").addEventListener("change", (event) => {
        const value = Number(event.target.value);
        state.perPage = Math.min(10, Math.max(1, Number.isFinite(value) ? value : DEFAULT_PER_PAGE));
        state.page = 0;
        renderBody();
    });
    overlay.querySelector("#cc-dup-apply").addEventListener("click", applyAll);

    renderBody();
}

function closePanel() {
    const host = overlay?.parentElement;
    overlay?.remove();
    if (keyHandler) {
        document.removeEventListener("keydown", keyHandler, true);
        keyHandler = null;
    }
    if (host && !host.querySelector(".cc-dup-overlay")) host.classList.remove("cc-dup-lock");
    overlay = null;
    state = null;
}

function currentPageGroups() {
    const start = state.page * state.perPage;
    return state.groups.slice(start, start + state.perPage);
}

function progressText() {
    const done = state.groups.filter((group) => group.resolved).length;
    const pages = Math.max(1, Math.ceil(state.groups.length / state.perPage));
    return t("dup.progress", {
        done,
        total: state.groups.length,
        page: state.page + 1,
        pages,
    });
}

function renderBody({ keepScroll = true } = {}) {
    const body = overlay?.querySelector("#cc-dup-body");
    if (!body) return;

    // 重绘会把滚动位置清到顶部，先把面板整体的位置按比例记下来
    const bodyRatio = keepScroll ? scrollRatioOf(body) : 0;

    body.innerHTML = currentPageGroups()
        .map((group) => renderGroup(group))
        .join("");

    overlay.querySelector("#cc-dup-progress").textContent = progressText();
    bindGroupEvents(body);
    bindPager(body);

    // 面板整体回到刚才的位置（改一段不会带着你从第 5 组跳回第 1 组）
    // 但翻页时要老老实实回顶部，否则会停在新一页的中间
    if (!keepScroll) {
        body.scrollTop = 0;
    } else if (Number.isFinite(bodyRatio) && bodyRatio > 0) {
        const bodyMax = body.scrollHeight - body.clientHeight;
        if (Number.isFinite(bodyMax) && bodyMax > 0) body.scrollTop = bodyRatio * bodyMax;
    }

    // 进编辑态：光标落在你刚才看到的位置，而不是跳回开头
    body.querySelectorAll(".cc-dup-editor").forEach((editor) => {
        const group = groupOfElement(editor);
        if (!group) return;
        const ratio =
            editor.dataset.role === "merge-editor"
                ? group.mergeScroll
                : group.editScroll;
        restoreEditorPosition(editor, ratio);
    });

    // 退出编辑（取消/保存）后回到只读视图，也要停在同一位置
    body.querySelectorAll(".cc-dup-text").forEach((view) => {
        const group = groupOfElement(view);
        if (!group) return;
        const ratio = view.classList.contains("cc-dup-merge-view")
            ? group.mergeScroll
            : group.editScroll;
        if (!Number.isFinite(ratio)) return;
        const max = view.scrollHeight - view.clientHeight;
        if (Number.isFinite(max) && max > 0) view.scrollTop = ratio * max;
    });
}

function bindPager(body) {
    const pages = Math.max(1, Math.ceil(state.groups.length / state.perPage));
    if (pages <= 1) return;
    const pager = document.createElement("div");
    pager.className = "cc-dup-pager";
    pager.innerHTML = `
        <button class="cc-btn cc-btn-sm" id="cc-dup-prev" ${state.page === 0 ? "disabled" : ""}>‹</button>
        <span>${state.page + 1} / ${pages}</span>
        <button class="cc-btn cc-btn-sm" id="cc-dup-next" ${state.page >= pages - 1 ? "disabled" : ""}>›</button>`;
    body.appendChild(pager);
    pager.querySelector("#cc-dup-prev")?.addEventListener("click", () => {
        state.page = Math.max(0, state.page - 1);
        renderBody({ keepScroll: false });
    });
    pager.querySelector("#cc-dup-next")?.addEventListener("click", () => {
        state.page = Math.min(pages - 1, state.page + 1);
        renderBody({ keepScroll: false });
    });
}

function comparePair(group) {
    const left = group.entries[group.winner];
    const right = group.entries[group.round + 1];
    return { left, right };
}

function renderGroup(group) {
    const index = state.groups.indexOf(group) + 1;
    const head = `<div class="cc-dup-card-head">
            <span class="cc-dup-badge">${esc(t("dup.groupLabel", { index }))}</span>
            <span class="cc-dup-range">(楼 ${group.startMes}-${group.endMes})</span>
            <span class="cc-dup-count">×${group.entries.length}</span>
            ${group.resolved ? `<span class="cc-dup-done">${esc(t("dup.resolved"))}</span>` : ""}
        </div>`;

    if (group.resolved) {
        const keptText = group.entries[group.winner]?.body || "";
        return `<section class="cc-dup-card is-resolved" data-key="${esc(group.key)}">
            ${head}
            <div class="cc-dup-kept">${esc(keptText.slice(0, 400))}${keptText.length > 400 ? "…" : ""}</div>
        </section>`;
    }

    const { left, right } = comparePair(group);
    if (!left || !right) {
        return `<section class="cc-dup-card" data-key="${esc(group.key)}">${head}</section>`;
    }

    const diff = diffText(left.body, right.body);
    const editorOpen = group.editing;
    const preview = group.mergePreview;

    return `<section class="cc-dup-card" data-key="${esc(group.key)}">
        ${head}
        <div class="cc-dup-cols">
            ${renderColumn(group, "left", left, diff.left, editorOpen === "left")}
            ${renderColumn(group, "right", right, diff.right, editorOpen === "right")}
        </div>
        <div class="cc-dup-card-actions">
            <button class="cc-dup-btn" data-act="merge">${esc(t("dup.previewMerge"))}</button>
            <span class="cc-hint">${esc(t("dup.compareRound", { round: group.round + 1, total: group.entries.length - 1 }))}</span>
        </div>
        ${preview === null ? "" : renderMergePreview(group, preview)}
    </section>`;
}

function renderColumn(group, side, entry, segments, editing) {
    const isWinner = group.entries[group.winner] === entry;
    const bodyHtml = segments
        .map((segment) =>
            segment.changed
                ? `<mark class="cc-dup-mark${side === "right" ? " cc-dup-mark-b" : ""}">${esc(segment.text)}</mark>`
                : esc(segment.text),
        )
        .join("");

    const inner = editing
        ? `<textarea class="cc-dup-editor" data-side="${side}">${esc(entry.body)}</textarea>
           <div class="cc-dup-edit-actions">
             <button class="cc-dup-btn cc-dup-btn-primary" data-act="save-edit" data-side="${side}">${esc(t("dup.saveEdit"))}</button>
             <button class="cc-dup-btn" data-act="cancel-edit" data-side="${side}">${esc(t("dup.cancel"))}</button>
           </div>`
        : `<div class="cc-dup-text" data-act="edit" data-side="${side}" title="${esc(t("dup.editHint"))}">${bodyHtml}</div>`;

    return `<div class="cc-dup-col${isWinner ? " is-winner" : ""}" data-side="${side}">
        <div class="cc-dup-col-head">
            <span>${side === "left" ? "A" : "B"}${isWinner ? ` · ${esc(t("dup.currentKeep"))}` : ""}</span>
        </div>
        ${inner}
        <div class="cc-dup-col-foot">
            <button class="cc-dup-btn cc-dup-btn-primary" data-act="keep" data-side="${side}">${esc(t("dup.keepThis"))}</button>
        </div>
    </div>`;
}

function renderMergePreview(group, preview) {
    const editing = group.mergeEditing === true;
    const body = editing
        ? `<textarea class="cc-dup-editor" data-role="merge-editor">${esc(preview)}</textarea>
           <div class="cc-dup-edit-actions">
             <button class="cc-dup-btn cc-dup-btn-primary" data-act="merge-save">${esc(t("dup.saveEdit"))}</button>
             <button class="cc-dup-btn" data-act="merge-cancel">${esc(t("dup.cancel"))}</button>
           </div>`
        : `<div class="cc-dup-text cc-dup-merge-view" data-act="merge-edit" title="${esc(t("dup.editHint"))}">${esc(preview)}</div>`;

    return `<div class="cc-dup-merge">
        <div class="cc-dup-merge-head">
            <strong>${esc(t("dup.mergeTitle"))}</strong>
            <span class="cc-hint">${esc(t("dup.mergeHint"))}</span>
        </div>
        ${body}
        <div class="cc-dup-merge-actions">
            <button class="cc-dup-btn cc-dup-btn-primary" data-act="merge-accept">${esc(t("dup.useMerge"))}</button>
            <button class="cc-dup-btn" data-act="merge-reset">${esc(t("dup.resetMerge"))}</button>
            <button class="cc-dup-btn" data-act="merge-copy">${esc(t("dup.copyMerge"))}</button>
            <button class="cc-dup-btn" data-act="merge-close">${esc(t("dup.close"))}</button>
        </div>
    </div>`;
}

/** 只读时滚到哪，进编辑就停在那个位置（按可视比例换算，字号有差也不跑偏） */
function scrollRatioOf(el) {
    const max = (el?.scrollHeight || 0) - (el?.clientHeight || 0);
    if (!Number.isFinite(max) || max <= 0) return 0;
    return Math.min(1, Math.max(0, (el.scrollTop || 0) / max));
}

function restoreEditorPosition(editor, ratio) {
    const safe = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
    try {
        editor.focus({ preventScroll: true });
    } catch {
        /* 老浏览器不支持 preventScroll，忽略即可 */
    }
    const offset = Math.round(safe * editor.value.length);
    try {
        editor.setSelectionRange(offset, offset);
    } catch {
        /* 某些环境不支持，忽略 */
    }
    const max = editor.scrollHeight - editor.clientHeight;
    if (Number.isFinite(max) && max > 0) editor.scrollTop = safe * max;
}

function bindGroupEvents(body) {
    // 事件委托：面板重绘后不会出现"按钮还在、点了没反应"的失灵区
    if (body.dataset.bound === "1") return;
    body.dataset.bound = "1";
    body.addEventListener("click", handleGroupClick);
    body.addEventListener("input", handleGroupInput);
}

function groupOfElement(el) {
    const card = el?.closest?.(".cc-dup-card");
    if (!card || !state) return null;
    return state.groups.find((item) => item.key === card.dataset.key) || null;
}

async function handleGroupClick(event) {
    const button = event.target.closest("[data-act]");
    if (!button || !event.currentTarget.contains(button)) return;
    const group = groupOfElement(button);
    if (!group || group.resolved) return;

    const act = button.dataset.act;
    const side = button.dataset.side;
    const card = button.closest(".cc-dup-card");
    const { left, right } = comparePair(group);

    if (act === "keep") {
        if (!left || !right) return;
        group.winner = side === "left" ? group.winner : group.round + 1;
        group.round += 1;
        group.editing = null;
        group.mergeEditing = false;
        group.mergePreview = null;
        group.resolved = group.round >= group.entries.length - 1;
        renderBody();
        return;
    }

    if (act === "edit") {
        if (!left && !right) return;
        group.editScroll = scrollRatioOf(button); // 记住你滚到哪，进编辑别跳回开头
        group.editing = side === "right" ? "right" : "left";
        renderBody();
        return;
    }

    if (act === "merge-edit") {
        group.mergeScroll = scrollRatioOf(button);
        group.mergeEditing = true;
        renderBody();
        return;
    }

    if (act === "merge-save") {
        const box = card?.querySelector('.cc-dup-editor[data-role="merge-editor"]');
        const next = (box ? box.value : group.mergePreview || "").trim();
        if (!next) {
            notify("warning", t("dup.emptyBody"));
            box?.focus?.();
            return;
        }
        group.mergePreview = next;
        group.mergeEditing = false;
        renderBody();
        notify("success", t("dup.editSaved"));
        return;
    }

    if (act === "merge-cancel") {
        const box = card?.querySelector('.cc-dup-editor[data-role="merge-editor"]');
        if (box) group.mergeScroll = scrollRatioOf(box);
        group.mergeEditing = false;
        renderBody();
        return;
    }

    if (act === "cancel-edit") {
        // 取消也要停在原地：把编辑框当前滚动位置记下来
        const box = card?.querySelector(`.cc-dup-editor[data-side="${side}"]`);
        if (box) group.editScroll = scrollRatioOf(box);
        group.editing = null;
        renderBody();
        return;
    }

    if (act === "save-edit") {
        const textarea = card?.querySelector(`.cc-dup-editor[data-side="${side}"]`);
        if (!textarea) return;
        const target = side === "left" ? left : right;
        if (!target) return;
        const next = textarea.value.trim();
        if (!next) {
            notify("warning", t("dup.emptyBody"));
            textarea.focus();
            return;
        }
        target.body = next;
        group.editing = null;
        group.mergePreview = null; // 改过原段之后，旧的合并结果就不再可信
        renderBody();
        notify("success", t("dup.editSaved"));
        return;
    }

    if (act === "merge") {
        if (!left || !right) return;
        group.mergePreview = mergeBodies(left.body, right.body);
        group.editing = null;
        group.mergeEditing = false;
        renderBody();
        return;
    }

    if (act === "merge-reset") {
        group.mergePreview = mergeBodies(left?.body || "", right?.body || "");
        group.mergeEditing = false;
        renderBody();
        return;
    }

    if (act === "merge-close") {
        group.mergePreview = null;
        group.mergeEditing = false;
        renderBody();
        return;
    }

    if (act === "merge-copy") {
        const box = card?.querySelector('.cc-dup-editor[data-role="merge-editor"]');
        const text = box ? box.value : group.mergePreview || "";
        try {
            await navigator.clipboard.writeText(text);
            notify("success", t("dup.copied"));
        } catch {
            notify("warning", t("dup.copyFailed"));
        }
        return;
    }

    if (act === "merge-accept") {
        if (!left) return;
        const box = card?.querySelector('.cc-dup-editor[data-role="merge-editor"]');
        const merged = (box ? box.value : group.mergePreview || "").trim();
        if (!merged) {
            notify("warning", t("dup.emptyBody"));
            return;
        }
        left.body = merged;
        group.round += 1;
        group.mergePreview = null;
        group.mergeEditing = false;
        group.editing = null;
        group.resolved = group.round >= group.entries.length - 1;
        renderBody();
    }
}

function handleGroupInput(event) {
    const box = event.target.closest?.(".cc-dup-editor");
    if (!box) return;
    if (box.dataset.role !== "merge-editor") return;
    const group = groupOfElement(box);
    if (!group) return;
    // 合并结果边打字边存进状态，免得重绘（翻页/点别的按钮）把刚改的字丢掉
    group.mergePreview = box.value;
}

function mergeBodies(a, b) {
    const aLines = String(a || "").split("\n");
    const bLines = String(b || "").split("\n");
    const seen = new Set();
    const merged = [];
    for (const line of aLines) {
        merged.push(line);
        seen.add(line.trim());
    }
    for (const line of bLines) {
        const key = line.trim();
        if (!key) continue;
        if (seen.has(key)) continue;
        merged.push(line);
        seen.add(key);
    }
    return merged.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function applyAll() {
    const unfinished = state.groups.filter((group) => !group.resolved);
    if (unfinished.length) {
        notify("warning", t("dup.notResolved", { count: unfinished.length }));
        return;
    }

    const store = ensureChatStore();
    const ranges = store.approvedRanges || [];
    const summary = getCumulativeSummary();
    const { blocks } = parseSummaryBlocks(summary);

    const keepBody = new Map();
    const dropIndexes = new Set();
    for (const group of state.groups) {
        const kept = group.entries[group.winner];
        if (!kept) continue;
        keepBody.set(kept.rangeIndex, kept.body);
        for (const entry of group.entries) {
            if (entry !== kept) dropIndexes.add(entry.rangeIndex);
        }
    }

    const nextBlocks = [];
    const nextRanges = [];
    ranges.forEach((range, index) => {
        if (dropIndexes.has(index)) return;
        nextBlocks.push({
            startFloor: Number(range.startMes),
            endFloor: Number(range.endMes),
            body: keepBody.has(index) ? keepBody.get(index) : (blocks[index]?.body || ""),
        });
        nextRanges.push(range);
    });

    try {
        await commitStructuralChange(t("dup.opLabel"), async () => {
            const text = buildSummaryText(nextBlocks);
            const rangesWithMeta = nextRanges.map((range, index) => ({
                ...range,
                index: index + 1,
                title: headerFor(index + 1, range.startMes, range.endMes),
            }));
            saveCumulativeSummary(text);
            overwriteApprovedRanges(rangesWithMeta);
        });
        await syncInjectionPrompt();
        requestRefresh();
        notify("success", t("dup.applied", { count: state.groups.length }));
        closePanel();
    } catch (error) {
        notify("error", t("dup.applyFailed", { reason: String(error?.message || error) }));
    }
}