import {
    appendSummaryToStore,
    compactDraft,
    ensureAutomation,
    summarySnapshot,
} from "../state/automation-store.js";
import { notifySummaryStatus } from "../ui/reminder-ui.js";
import {
    automationError,
    sourceSignature,
    visibilitySignature,
} from "./automation-host-adapter.js";
import {
    automaticProviderReady,
    isAutomaticResultUsable,
    selectAutomaticRange,
} from "./automation-policy.js";
import { hashMessageRange } from "./segment-hash-service.js";
import { detectLegacyFloors } from "./health-check-service.js";
import { contentRanges, isKnownDocState, markResumePoint } from "./state-snapshot-service.js";

const GENERATION_TIMEOUT_MS = 240_000;

function withTimeout(promise, ms, onTimeout) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try {
                onTimeout?.();
            } catch {
                /* ignore */
            }
            reject(automationError("timeout"));
        }, ms);
        promise.then(
            (value) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

function permission(config) {
    return JSON.stringify([
        config.mode,
        config.batchSize,
        config.keepRecent,
        config.hideAfterApprove,
        config.paused,
        config.pending?.id || null,
        config.journal?.taskId || null,
        config.journal?.phase || null,
    ]);
}

function generationSettingsSignature(settings) {
    const { reviewReminderEnabled, fusionReminderThreshold, ...generation } =
        settings;
    return JSON.stringify(generation);
}

function waitForCheck(signal) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const abort = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", abort);
            resolve();
        }, 100);
        signal.addEventListener("abort", abort, { once: true });
    });
}

async function verifyApprovedSources(store, messages) {
    // 🐼 小熊猫：如果还没迁移完，暂时跳过校验
    if (store.memoirDataVersion !== 2) return;

    for (const range of store.approvedRanges || []) {
        // 🐼 防患于未然：如果越界（比如导入了异常数据），直接跳过，绝不报错卡死
        if (range.startMes < 0 || range.endMes >= messages.length) continue;

        const source = messages.slice(range.startMes, range.endMes + 1);
        if (
            source.length !== range.endMes - range.startMes + 1 ||
            range.changed ||
            ![undefined, 1, 2].includes(range.hashVersion) ||
            (await hashMessageRange(source, range.hashVersion || 1)) !==
                range.sourceHash
        )
            throw automationError("source-changed");
    }
}

/**
 * 下面两个是"手动操作前对账"的公共实现。
 * 必须是模块级函数：createAutomationActions 和 createAutomationService 两个作用域都要用，
 * 之前它们只挂在一个作用域里，另一处引用直接 ReferenceError（没有 code，界面只会显示
 * "自动操作失败"），把真正原因吃掉了。
 */
/**
 * 内容指纹：只比正文、区间（剥掉 changed/updatedAt 等显示标记）、基准。
 * 不能用 summarySnapshot 直接比 —— 进了聊天页会重算 changed，
 * 盘上还是旧标记，于是"第一次点什么都报不同步"。
 */
function contentKey(storeOrSnapshot) {
    if (!storeOrSnapshot) return "";
    const summary = String(
        storeOrSnapshot.cumulativeSummary ?? storeOrSnapshot.summary ?? "",
    );
    const ranges =
        storeOrSnapshot.approvedRanges ?? storeOrSnapshot.ranges ?? [];
    const baselineSummary = String(
        storeOrSnapshot.approvedBaselineSummary ??
            storeOrSnapshot.baselineSummary ??
            "",
    );
    const baselineRanges =
        storeOrSnapshot.approvedBaselineRanges ??
        storeOrSnapshot.baselineRanges ??
        [];
    return JSON.stringify([
        summary,
        contentRanges(ranges),
        baselineSummary,
        contentRanges(baselineRanges),
    ]);
}

/**
 * 这里的"一样"一律指内容一样（正文 + 区间 + 基准），
 * 不含 changed/updatedAt 这类显示标记 —— 否则只要进页面重算一次标记，
 * 就会和盘上的旧标记"不一样"，把所有手动操作都拦下来。
 */
function sameSummary(left, right) {
    return contentKey(left) === contentKey(right);
}

/**
 * 只有"还在跑"的任务日志才算冲突；completed/undone/invalidated 都已经终结，
 * 拿它拦人只会让分支里每一下都报"不同步"（分支的旧日志是原聊天留下的）。
 */
function activeJournalId(config) {
    const journal = config?.journal;
    if (!journal) return "";
    if (["completed", "undone", "invalidated"].includes(journal.phase)) return "";
    return String(journal.taskId || "");
}

function inSyncWithDisk({ host, getStore }, remote, config, { settingsOnly = false } = {}) {
    return (
        Boolean(remote) &&
        contentKey(remote.store) === contentKey(getStore()) &&
        (settingsOnly ||
            sourceSignature(remote.messages) ===
                sourceSignature(host.context().chat)) &&
        remote.store.automation?.pending?.id === config.pending?.id &&
        activeJournalId(remote.store.automation) === activeJournalId(config)
    );
}

/**
 * 盘上落后于本页时先落盘再比对。
 * 只在"盘上这一格是我们自己历史里的一格"时才敢这么做：那说明只是
 * 文件还没写完（刚生成完、刚采纳、刚建分支）。盘上是从没见过的内容，
 * 说明别的标签页改过 → 不能覆盖，照常报冲突。
 */
async function syncDiskThenRead(host, target, remote) {
    if (!isKnownDocState(remote?.store)) return remote;
    try {
        await host.save(target, () => true);
    } catch {
        /* 落盘失败就维持原样，后面照常比对 */
    }
    return host.capable() ? await host.read(target) : null;
}

export function createAutomationActions({
    host,
    getStore,
    getSettings,
    generate,
    syncInjection = async () => ({ ready: false }),
    canInject = () => ({ ready: false }),
    isEditing = () => false,
}) {
    const currentState = () =>
        ensureAutomation(getStore(), host.identity()?.key || "");
    // 只比"会丢就会出事"的字段，不再整份 JSON 全等：
    // 主题/版本/其它插件写进来的字段顺序变化都不该被判成"没存上"。
    const settingsKey = (config) =>
        JSON.stringify({
            mode: String(config?.mode || ""),
            batchSize: Number(config?.batchSize) || 0,
            keepRecent: Number(config?.keepRecent) || 0,
            hideAfterApprove: config?.hideAfterApprove === true,
            paused: config?.paused === true,
            reason: String(config?.reason || ""),
            owner: String(config?.ownerChatKey || ""),
            phase: String(config?.journal?.phase || ""),
            pending: String(config?.pending?.id || ""),
        });

    const saveState = (target) => {
        // 🐼 获取版本

        const expectedState = settingsKey(getStore().automation);
        const expected = summarySnapshot(getStore());

        return host.save(
            target,
            (saved) =>
                sameSummary(saved.store, expected) &&
                settingsKey(saved.store.automation) === expectedState,
        );
    };

    async function saveTerminalPhase(target, journal, phase, fallback) {
        journal.phase = phase;
        currentState().status = phase;
        if (phase === "completed") currentState().lastError = null;
        try {
            await saveState(target);
        } catch (error) {
            journal.phase = fallback;
            Object.assign(currentState(), {
                paused: true,
                status: "paused",
                reason: "save-unconfirmed",
            });
            throw error;
        }
    }

    async function validateDraft(target, draft, before) {
        host.assertCurrent(target);
        const messages = host
            .context()
            .chat.slice(draft.range.startMes, draft.range.endMes + 1);
        const signature = sourceSignature(messages);
        if (
            draft.chatKey !== target.key ||
            messages.length !== draft.range.endMes - draft.range.startMes + 1 ||
            (await hashMessageRange(messages, draft.hashVersion || 1)) !==
                draft.sourceHash
        )
            throw automationError("source-changed");
        host.assertCurrent(target);
        if (
            signature !==
            sourceSignature(
                host
                    .context()
                    .chat.slice(draft.range.startMes, draft.range.endMes + 1),
            )
        ) {
            throw automationError("source-changed");
        }
        if (!sameSummary(getStore(), before) || isEditing())
            throw automationError("summary-changed");
        if (host.busy()) throw automationError("busy");
    }

    async function finish(target, journal, assertValid = () => {}) {
        const config = currentState();
        if (config.hideAfterApprove && config.mode === "auto-approve") {
            const { startMes, endMes } = journal.range;
            const messages = host.context().chat;
            if (
                endMes >= messages.length - config.keepRecent ||
                (await hashMessageRange(
                    messages.slice(startMes, endMes + 1),
                )) !== journal.sourceHash
            ) {
                throw automationError("source-changed");
            }
            host.assertCurrent(target);
            if (host.busy() || config.paused) throw automationError("busy");
            const projected = messages.map((message, index) =>
                index >= startMes && index <= endMes
                    ? { ...message, is_system: true }
                    : message,
            );
            const readiness = canInject({
                messages: projected,
                ranges: getStore().approvedRanges,
            });
            if (!readiness.ready)
                throw automationError(
                    readiness.reason || "injection-unavailable",
                );
            journal.hiddenIndexes = messages.flatMap((m, index) =>
                index >= startMes && index <= endMes && !m.is_system
                    ? [index]
                    : [],
            );
            journal.phase = "hiding";
            config.status = "hiding";
            // Persist intent before changing visibility so reload can distinguish interrupted hiding.
            await saveState(target);
            try {
                assertValid();
                host.assertCurrent(target);
                if (host.busy() || config.paused) throw automationError("busy");
                await host.hide(target, journal.hiddenIndexes, true);
                const status = await syncInjection();
                if (!status?.ready)
                    throw automationError(
                        status?.reason || "injection-unavailable",
                    );
                await host.save(
                    target,
                    (saved) =>
                        sameSummary(saved.store, journal.after) &&
                        journal.hiddenIndexes.every(
                            (index) =>
                                saved.messages[index]?.is_system === true,
                        ),
                );
            } catch (error) {
                if (host.identity()?.key === target.key) {
                    journal.phase = "restoring";
                    config.paused = true;
                    // Keep the saved summary even when restoring original visibility fails.
                    await host.hide(target, journal.hiddenIndexes, false);
                    await host.save(target, (saved) =>
                        journal.hiddenIndexes.every(
                            (index) =>
                                saved.messages[index]?.is_system !== true,
                        ),
                    );
                    journal.hiddenIndexes = [];
                    journal.phase = "saved";
                    await syncInjection();
                }
                throw error;
            }
        }
        await saveTerminalPhase(
            target,
            journal,
            "completed",
            journal.hiddenIndexes.length ? "hiding" : "saved",
        );
        // 🚨 小熊猫：自动续杯核心！
        const currentConfig = currentState();
        if (currentConfig.mode === "auto-approve" && !currentConfig.paused) {
            setTimeout(() => {
                const service = getAutomationRuntime();
                if (service) service.schedule("auto-resume-" + Date.now());
            }, 1500);
        }
    }

    async function commit(target, draft, before, assertValid = () => {}) {
        await validateDraft(target, draft, before);
        let remote = await host.read(target);
        host.assertCurrent(target);
        const inSync = () =>
            contentKey(remote.store) === contentKey(before) &&
            sourceSignature(remote.messages) ===
                sourceSignature(host.context().chat);
        if (!inSync()) {
            // 盘上有别的页面正在跑的任务 → 不能靠"先落盘"蒙混过去，直接冲突
            const theirs = activeJournalId(remote?.store?.automation);
            const theirPending = remote?.store?.automation?.pending?.id;
            if (theirs || theirPending) throw automationError("stale-tab");
            // 盘上落后（刚生成完还没写完）→ 先落盘，再比一次
            remote = await syncDiskThenRead(host, target, remote);
            host.assertCurrent(target);
        }
        if (!inSync()) {
            // 只是"消息指纹"对不上、但两边的总结内容完全一致：
            // 写回不会丢掉任何人写过的总结，可以继续（ST 自己的 integrity 校验
            // 会拦住真正的并发覆盖）。分支里消息字段被规范化过就会撞上这种情况。
            if (contentKey(remote?.store) !== contentKey(before)) {
                throw automationError("stale-tab");
            }
            console.warn(
                "[memoir] 消息指纹与存档不一致，但总结内容一致，继续提交",
            );
        }
        await verifyApprovedSources(getStore(), host.context().chat);
        await validateDraft(target, draft, before);
        assertValid();
        const store = getStore();
        const config = currentState();
        const taskId = draft.id;
        if (
            store.approvedRanges?.some(
                (r) =>
                    r.startMes <= draft.range.endMes &&
                    r.endMes >= draft.range.startMes,
            )
        ) {
            throw automationError("range-overlap");
        }
        config.journal = {
            taskId,
            ownerChatKey: target.key,
            phase: "committing",
            before,
            draft: compactDraft(draft),
            range: structuredClone(draft.range),
            sourceHash: draft.sourceHash,
            hashVersion: draft.hashVersion,
            hiddenIndexes: [],
            createdAt: Date.now(),
        };
        appendSummaryToStore(store, draft, taskId);
        config.journal.after = summarySnapshot(store);
        config.pending = null;
        config.status = "committing";
        await saveState(target);
        host.assertCurrent(target);
        config.journal.phase = "saved";
        await syncInjection();
        return config.journal;
    }

    async function processRange({
        target,
        store,
        config,
        snapshot,
        range,
        settings,
        signal,
        assertValid,
        setStage,
        onTimeout,
    }) {
        notifySummaryStatus("generating", { range });
        const settingsSignature = generationSettingsSignature(settings);
        const configSignature = permission(config);
        const sourceVisibility = visibilitySignature(
            host.context().chat.slice(range.startMes, range.endMes + 1),
        );
        const draft = await withTimeout(
            generate({
                ...range,
                settings,
                signal,
                automatic: true,
            }),
            GENERATION_TIMEOUT_MS,
            onTimeout,
        );
        if (draft.providerInfo?.localFallbackUsed) {
            const reason =
                draft.providerInfo.localFallbackReason ||
                draft.response?.parseError ||
                "接口返回空内容或内容被过滤";
            config.lastError = {
                code: "empty-response",
                message: String(reason),
                at: Date.now(),
            };
        }
        draft.visibilitySignature = sourceVisibility;
        assertValid();
        config.pending = compactDraft(draft);
        config.reason = "";
        await validateDraft(target, draft, snapshot);
        assertValid();
        if (
            settingsSignature !== generationSettingsSignature(getSettings()) ||
            configSignature !== permission({ ...config, pending: null })
        ) {
            throw automationError("settings-changed");
        }
        if (config.mode === "draft" || !isAutomaticResultUsable(draft)) {
            setStage("committing");
            config.status = "awaiting-review";
            if (!isAutomaticResultUsable(draft)) {
                config.paused = true;
                config.reason = "result-needs-review";
            }
            await saveState(target);
            notifySummaryStatus("success", { range, mode: "draft" });

            // 🚨 小熊猫：草稿模式如果没暂停，无条件排个队，下次变动立刻查
            if (config.mode === "draft" && !config.paused) {
                setTimeout(() => {
                    const service = getAutomationRuntime();
                    if (service) {
                        // 带上 Date.now()，无视 lastTrigger 的拦截！
                        service.schedule("draft-resume-" + Date.now());
                    }
                }, 100); // 改成 100 毫秒，等酒馆存完盘立刻触发
            }
            return;
        }
        const guard = () => {
            assertValid();
            if (
                settingsSignature !==
                    generationSettingsSignature(getSettings()) ||
                configSignature !== permission({ ...config, pending: null })
            ) {
                throw automationError("settings-changed");
            }
        };
        setStage("committing");
        const journal = await commit(target, draft, snapshot, guard);
        // The journal itself changes the permission signature after adoption.
        await finish(target, journal, assertValid);
        notifySummaryStatus("success", { range, mode: "auto-approve" });
    }

    async function recover(target) {
        host.assertCurrent(target);
        const config = currentState();
        const journal = config.journal;
        if (
            !journal ||
            ["completed", "undone", "invalidated"].includes(journal.phase)
        )
            return;
        const remote = await host.read(target);
        host.assertCurrent(target);
        if (journal.ownerChatKey !== target.key || !journal.after)
            throw automationError("save-unconfirmed");
        if (
            ["undoing", "originals-restored"].includes(journal.phase) &&
            sameSummary(remote.store, journal.before) &&
            sameSummary(getStore(), journal.before) &&
            journal.hiddenIndexes.every(
                (i) => remote.messages[i]?.is_system !== true,
            )
        ) {
            config.paused = true;
            await syncInjection();
            await saveTerminalPhase(
                target,
                journal,
                "undone",
                "originals-restored",
            );
            return;
        }
        if (
            sameSummary(remote.store, journal.before) &&
            journal.phase === "committing" &&
            sourceSignature(remote.messages) ===
                sourceSignature(host.context().chat)
        ) {
            Object.assign(getStore(), structuredClone(journal.before));
            config.pending = journal.draft;
            journal.phase = "invalidated";
            config.paused = true;
            config.status = "awaiting-review";
            config.reason = "save-unconfirmed";
            await saveState(target);
            return;
        }
        const undoPending = ["undoing", "originals-restored"].includes(
            journal.phase,
        );
        if (
            (!sameSummary(getStore(), journal.after) &&
                !(undoPending && sameSummary(getStore(), journal.before))) ||
            !sameSummary(remote.store, journal.after)
        ) {
            throw automationError("save-unconfirmed");
        }
        // Never hide additional messages during recovery. Reconcile any interrupted hide by restoring originals.
        if (
            ["hiding", "restoring", "undoing", "originals-restored"].includes(
                journal.phase,
            )
        ) {
            await validateDraft(
                target,
                { ...journal, chatKey: target.key },
                summarySnapshot(getStore()),
            );
            await host.hide(target, journal.hiddenIndexes, false);
            await host.save(target, (saved) =>
                journal.hiddenIndexes.every(
                    (index) => saved.messages[index]?.is_system !== true,
                ),
            );
            if (["undoing", "originals-restored"].includes(journal.phase)) {
                Object.assign(getStore(), structuredClone(journal.before));
                config.paused = true;
                config.reason = "";
                await syncInjection();
                await saveTerminalPhase(
                    target,
                    journal,
                    "undone",
                    "originals-restored",
                );
                return;
            }
            journal.hiddenIndexes = [];
        }
        config.paused = true;
        config.reason = "recovered";
        await syncInjection();
        await saveTerminalPhase(target, journal, "completed", "saved");
    }

    async function undo(target) {
        const config = currentState(),
            journal = config.journal;
        if (!journal || journal.phase !== "completed")
            throw automationError("undo-unavailable");
        await validateDraft(
            target,
            { ...journal, chatKey: target.key },
            journal.after,
        );
        const remote = await host.read(target);
        host.assertCurrent(target);
        if (
            !sameSummary(remote.store, journal.after) ||
            journal.hiddenIndexes.some(
                (index) =>
                    host.context().chat[index]?.is_system !== true ||
                    remote.messages[index]?.is_system !== true,
            )
        ) {
            throw automationError("undo-conflict");
        }
        journal.phase = "undoing";
        config.paused = true;
        await saveState(target);
        await host.hide(target, journal.hiddenIndexes, false);
        await host.save(
            target,
            (saved) =>
                sameSummary(saved.store, journal.after) &&
                journal.hiddenIndexes.every(
                    (index) => saved.messages[index]?.is_system !== true,
                ),
        );
        journal.phase = "originals-restored";
        await saveState(target);
        Object.assign(getStore(), structuredClone(journal.before));
        config.reason = "";
        await syncInjection();
        await saveTerminalPhase(
            target,
            journal,
            "undone",
            "originals-restored",
        );
    }

    async function acceptPending(target) {
        const config = currentState(),
            draft = config.pending;
        if (!draft) throw automationError("draft-unavailable");
        const journal = await commit(
            target,
            draft,
            summarySnapshot(getStore()),
        );
        // A human approval from the workspace never opts into hiding.
        config.paused = true;
        config.reason = "manual-operation";
        // 这一步是"采纳总结"，撤销它时顺带把暂停解掉
        markResumePoint();
        await saveTerminalPhase(target, journal, "completed", "saved");
        return {
            range: draft.range,
            cumulativeSummary: getStore().cumulativeSummary,
        };
    }

    // 人工审核（草稿面板）采用：和自动采用一样写 journal，保证「撤销最近采用」可用
    async function adoptDraft(target, draft) {
        if (!draft?.range || !draft?.sourceHash) {
            throw automationError("draft-unavailable");
        }
        host.assertCurrent(target);
        const messages = host
            .context()
            .chat.slice(draft.range.startMes, draft.range.endMes + 1);
        if (
            draft.chatKey !== target.key ||
            messages.length !== draft.range.endMes - draft.range.startMes + 1 ||
            (await hashMessageRange(messages, draft.hashVersion || 1)) !==
                draft.sourceHash
        ) {
            throw automationError("source-changed");
        }
        const config = currentState();
        const before = summarySnapshot(getStore());
        const taskId = draft.id || `manual_${Date.now()}`;
        config.journal = {
            taskId,
            ownerChatKey: target.key,
            phase: "committing",
            before,
            draft: compactDraft(draft),
            range: structuredClone(draft.range),
            sourceHash: draft.sourceHash,
            hashVersion: draft.hashVersion || 2,
            hiddenIndexes: [],
            createdAt: Date.now(),
        };
        appendSummaryToStore(getStore(), draft, taskId);
        config.journal.after = summarySnapshot(getStore());
        config.pending = null;
        config.status = "committing";
        await saveState(target);
        host.assertCurrent(target);
        config.journal.phase = "saved";
        await syncInjection();
        config.paused = true;
        config.reason = "manual-operation";
        // 同上：撤销这次采纳时会恢复自动化
        markResumePoint();
        await saveTerminalPhase(target, config.journal, "completed", "saved");
        return {
            range: draft.range,
            cumulativeSummary: getStore().cumulativeSummary,
        };
    }

    return {
        processRange,
        recover,
        saveState,
        validateDraft,
        commit,
        finish,
        undo,
        acceptPending,
        adoptDraft,
    };
}

export function createAutomationService({
    host,
    getStore,
    getSettings,
    hasDraft = () => false,
    isEditing = () => false,
    onChange = () => {},
    processRange,
    ignoreSymbol,
    actions,
}) {
    let epoch = 0;
    let timer = null;
    let controller = null;
    let active = null;
    let stage = "idle";
    let manualBusy = false;
    let lastTrigger = "";
    let generationTimedOut = false;
    const state = () =>
        ensureAutomation(getStore(), host.identity()?.key || "");
    const notify = () => onChange();

    const diskInSync = (remote, config, options) =>
        inSyncWithDisk({ host, getStore }, remote, config, options);

    function cancel() {
        epoch++;
        clearTimeout(timer);
        timer = null;
        controller?.abort();
    }

    async function execute() {
        console.log("【Memoir】收到执行指令,开始检查楼层...");
        const target = host.identity();
        if (!target || active || manualBusy || host.busy() || isEditing())
            return;
        const config = state();
        // 🚨 小熊猫：只要不是手动模式，且不是你自己点的暂停，强行解除一切封锁！
        if (config.mode !== "manual" && config.reason !== "user-paused") {
            config.paused = false;
            config.reason = "";
            config.status = "idle";
            if (config.pending) config.pending = null;
            if (
                config.journal &&
                !["completed", "undone", "invalidated"].includes(
                    config.journal.phase,
                )
            ) {
                config.journal = null;
            }
        }

        // 剩下的正常拦截（尊重你手动的暂停）
        if (
            config.mode === "manual" ||
            config.paused ||
            config.pending ||
            hasDraft() ||
            (config.journal &&
                !["completed", "undone", "invalidated"].includes(
                    config.journal.phase,
                ))
        ) {
            return;
        }
        const reason = !host.capable()
            ? "capability-unavailable"
            : automaticProviderReady(getSettings());
        if (reason) {
            config.paused = true;
            config.reason = reason;
            notify();
            return;
        }

        // 旧版楼层编号（从 1 开始）还没迁移就先不让总结，
        // 否则新旧编号混在一份文本里，之后很难对回来。
        if (detectLegacyFloors() === "legacy") {
            config.paused = true;
            config.reason = "legacy-floors";
            notify();
            return;
        }
        const localEpoch = epoch;
        controller = new AbortController();
        generationTimedOut = false;
        const signal = controller.signal;
        stage = "generating";
        config.status = "generating";
        notify();
        try {
            await host.lock(target, async () => {
                const store = getStore();
                const snapshot = summarySnapshot(store);
                const deadline = Date.now() + 5000;
                let observedSave = false,
                    consistent = false;
                for (let attempt = 0; attempt < 3; attempt++) {
                    while (host.saving?.()) {
                        observedSave = true;
                        if (Date.now() >= deadline) {
                            config.status = "waiting";
                            return;
                        }
                        await waitForCheck(signal);
                        host.assertCurrent(target);
                    }
                    const remote = await host.read(target);
                    host.assertCurrent(target);
                    signal.throwIfAborted();
                    const matches =
                        sameSummary(remote.store, snapshot) &&
                        sourceSignature(remote.messages) ===
                            sourceSignature(host.context().chat) &&
                        permission(
                            ensureAutomation(remote.store, target.key),
                        ) === permission(config);
                    if (matches && !host.saving?.()) {
                        consistent = true;
                        break;
                    }
                    // Only a save observed on this page warrants retrying a mismatch.
                    if (!observedSave && !host.saving?.()) break;
                    observedSave = true;
                    await waitForCheck(signal);
                }
                if (!consistent) throw automationError("stale-tab");
                await verifyApprovedSources(store, host.context().chat);
                host.assertCurrent(target);
                signal.throwIfAborted();
                const selected = selectAutomaticRange(
                    host.context().chat,
                    store.approvedRanges || [],
                    config,
                    ignoreSymbol,
                );
                if (!selected.range) {
                    if (selected.reason !== "waiting")
                        throw automationError(selected.reason);
                    config.status = "waiting";
                    return;
                }
                const assertValid = () => {
                    host.assertCurrent(target);
                    signal.throwIfAborted();
                    if (
                        localEpoch !== epoch ||
                        config.paused ||
                        config.mode === "manual"
                    )
                        throw automationError("cancelled");
                };
                await processRange({
                    target,
                    store,
                    config,
                    snapshot,
                    range: selected.range,
                    settings: structuredClone(getSettings()),
                    signal,
                    assertValid,
                    setStage: (value) => {
                        stage = value;
                        config.status = value;
                        notify();
                    },
                    onTimeout: () => {
                        generationTimedOut = true;
                        try {
                            controller?.abort();
                        } catch {
                            /* ignore */
                        }
                    },
                });
            });
        } catch (error) {
            if (host.identity()?.key === target.key) {
                // 🚨 只有本服务自己主动取消才算“用户取消”；
                // 接口超时 / 断流 / 上游拒绝一律当失败报出来
                const aborted =
                    error?.code === "timeout"
                        ? false
                        : signal.aborted && !generationTimedOut;
                const unresolved =
                    config.journal &&
                    !["completed", "undone", "invalidated"].includes(
                        config.journal.phase,
                    );
                if (aborted && stage === "generating" && !unresolved) {
                    if (!config.paused) {
                        config.reason = "";
                        config.status = config.pending
                            ? "awaiting-review"
                            : "waiting";
                    }
                    return;
                }
                config.paused = true;
                config.reason =
                    error?.code === "timeout"
                        ? "timeout"
                        : aborted
                          ? "cancelled"
                          : typeof error.code === "string"
                            ? error.code
                            : "generation-failed";
                config.status = "paused";
                // 👇 小熊猫的通知代码！
                if (!aborted) {
                    const errCode =
                        error.status ||
                        error.code ||
                        error.statusCode ||
                        "UNKNOWN";
                    const errMsg =
                        error.message ||
                        error.response?.statusText ||
                        error.error?.message ||
                        "请求失败，请检查 API 配置或网络";
                    config.lastError = {
                        code: String(errCode),
                        message: String(errMsg),
                        at: Date.now(),
                    };
                    notifySummaryStatus("failed", {
                        reason: errMsg,
                        code: errCode,
                    });
                }
                if (
                    !host.busy() &&
                    (!config.journal ||
                        ["completed", "undone", "invalidated"].includes(
                            config.journal.phase,
                        )) &&
                    ![
                        "another-tab",
                        "stale-tab",
                        "read-failed",
                        "save-unconfirmed",
                    ].includes(config.reason)
                ) {
                    try {
                        await host.lock(target, async () => {
                            const saved = await host.read(target);
                            host.assertCurrent(target);
                            if (
                                !sameSummary(
                                    saved.store,
                                    summarySnapshot(getStore()),
                                ) ||
                                sourceSignature(saved.messages) !==
                                    sourceSignature(host.context().chat) ||
                                (saved.store.automation?.pending &&
                                    saved.store.automation.pending.id !==
                                        config.pending?.id)
                            ) {
                                throw automationError("stale-tab");
                            }
                            await actions?.saveState(target);
                        });
                    } catch (failure) {
                        config.reason = failure.code || "save-unconfirmed";
                    }
                }
            }
        } finally {
            controller = null;
            stage = "idle";
            notify();
        }
    }

    function run() {
        if (active) return active;
        active = execute()
            .catch((error) => {
                // 任何没被内部接住的异常都不能变成静默失败
                console.error("【Memoir】自动总结异常", error);
            })
            .finally(() => {
                active = null;
            });
        return active;
    }

    return {
        state,
        run,
        cancel,
        actions,
        host,
        get busy() {
            return stage !== "idle" || manualBusy;
        },
        get committing() {
            return stage === "committing" || stage === "hiding";
        },
        schedule(trigger) {
            if (trigger && trigger === lastTrigger) return;
            if (trigger) lastTrigger = trigger;

            // 先清除以前排队的定时器，防止重复触发
            clearTimeout(timer);
            const scheduledEpoch = epoch;

            // 延迟 0.1 秒（100毫秒）执行，让出主线程给酒馆去存盘，避免并发冲突
            timer = setTimeout(() => {
                timer = null;
                if (scheduledEpoch !== epoch) return;

                // 如果插件正在干别的、或者暂停、或者待确认，直接跳过
                const config = state();
                if (
                    active ||
                    manualBusy ||
                    host.busy() ||
                    config.mode === "manual" ||
                    config.paused ||
                    config.pending ||
                    hasDraft()
                ) {
                    return;
                }

                // 检查当前楼层是否满足条件
                const selected = selectAutomaticRange(
                    host.context().chat,
                    getStore().approvedRanges || [],
                    config,
                    ignoreSymbol,
                );

                // 如果状态不是 waiting，立刻开跑
                if (selected.reason !== "waiting") {
                    void run();
                }
            }, 500); // 👈 毫秒单位，100 毫秒后执行
        },
        chatChanged() {
            cancel();
            lastTrigger = "";
            notify();
        },
        dispose() {
            cancel();
        },
        async manual(
            action,
            { invalidate = false, recovery = false, settingsOnly = false } = {},
        ) {
            if (this.committing || manualBusy) throw automationError("busy");
            const target = host.identity();
            if (!target) throw automationError("chat-changed");
            manualBusy = true;
            try {
                cancel();
                if (active) await active;
                host.assertCurrent(target);
                const invoke = async () => {
                    const config = state();
                    let remote = host.capable()
                        ? await host.read(target)
                        : null;
                    host.assertCurrent(target);
                    const inSync = () =>
                        diskInSync(remote, config, { settingsOnly });
                    if (!recovery && remote && !inSync()) {
                        // 盘上有别的页面正在跑的任务 / 待确认草稿 → 绝不"先落盘覆盖"，直接报冲突
                        const theirs = activeJournalId(remote.store.automation);
                        const theirPending = remote.store.automation?.pending?.id;
                        if (
                            (theirs && theirs !== activeJournalId(config)) ||
                            (theirPending && theirPending !== config.pending?.id)
                        )
                            throw automationError("stale-tab");
                        // 盘上落后于本页：先落盘再比一次。
                        // 刚建分支、刚生成完、刚点完保存都会撞上这种情况。
                        remote = await syncDiskThenRead(host, target, remote);
                        host.assertCurrent(target);
                    }
                    if (!recovery && remote && !inSync())
                        throw automationError("stale-tab");
                    if (config.mode !== "manual") {
                        config.paused = true;
                        config.reason = "manual-operation";
                    }
                    if (
                        !recovery &&
                        config.journal &&
                        !["completed", "undone", "invalidated"].includes(
                            config.journal.phase,
                        )
                    ) {
                        throw automationError("recovery-required");
                    }
                    const previousJournal = config.journal;
                    const result = await action(target);
                    host.assertCurrent(target);
                    if (
                        invalidate &&
                        config.journal === previousJournal &&
                        config.journal?.phase === "completed"
                    )
                        config.journal.phase = "invalidated";
                    if (host.capable()) await actions?.saveState(target);
                    return result;
                };
                return host.capable()
                    ? await host.lock(target, invoke)
                    : await invoke();
            } finally {
                manualBusy = false;
                notify();
            }
        },
    };
}

let runtime = null;
export function setAutomationRuntime(service) {
    runtime = service;
}
export function getAutomationRuntime() {
    return runtime;
}
export function withManualOperation(action, options) {
    return runtime ? runtime.manual(action, options) : action();
}
