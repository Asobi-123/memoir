import { stripSummaryHeaderLines } from "../utils.js";
import { requestRecord } from "../services/state-snapshot-service.js";
import { getSafeContext } from "../core/context.js";

export const AUTOMATION_DEFAULTS = Object.freeze({
    mode: "manual", batchSize: 20, keepRecent: 10, hideAfterApprove: false, paused: false,
});

/** 当前聊天是不是「从别的聊天分支出来的」 */
function isBranchChat() {
    try {
        const context = getSafeContext();
        const parent = String(context?.chatMetadata?.main_chat || "").trim();
        const current = String(context?.chatId || "").trim();
        return Boolean(parent) && parent !== current;
    } catch {
        return false;
    }
}

export function ensureAutomation(store, chatKey) {
    const previous = store.automation;
    const ownsIt =
        previous &&
        (!previous.ownerChatKey || previous.ownerChatKey === chatKey);
    if (previous && !ownsIt && isBranchChat()) {
        // 分支聊天：酒馆会把原聊天整套元数据（含自动化设置）复制过来，
        // 但 ownerChatKey 还是原聊天的 → 以前这里会整份重置成半自动，
        // 看起来就像"建了分支自动总结就没了"。改成只换归属、清掉
        // 属于原聊天的进行中任务，设置照旧继承。
        store.automation = {
            ...AUTOMATION_DEFAULTS,
            ...previous,
            schemaVersion: 1,
            ownerChatKey: chatKey,
            pending: null,
            journal: null,
            reason: previous.paused === true ? String(previous.reason || "") : "",
            status: previous.paused === true ? "paused" : "idle",
        };
    } else if (previous && ownsIt) {
        // 老版本自己写的 automation 往往没有 ownerChatKey：认作本聊天的，
        // 补个归属就行，绝不能当成"别人的存档"整份重置掉。
        if (!previous.ownerChatKey) previous.ownerChatKey = chatKey;
        if (previous.schemaVersion === undefined) previous.schemaVersion = 1;
    } else {
        store.automation = { ...AUTOMATION_DEFAULTS, schemaVersion: 1, ownerChatKey: chatKey,
            pending: null, journal: null, reason: "", status: "idle" };
    }
    const state = store.automation;
    if (state.schemaVersion === undefined) {
        // 老版本自己写的 automation 没有 schemaVersion：
        // 以前这里直接判成 unsupported-state 并强制暂停，
        // 结果老聊天的自动总结永远停在"自动操作失败，已暂停"。
        // 字段能认就当 1 用，认不了才真暂停。
        const usable = ["manual", "draft", "auto-approve"].includes(state.mode);
        if (usable) {
            state.schemaVersion = 1;
        } else {
            return { ...AUTOMATION_DEFAULTS, paused: true,
                reason: "unsupported-state", status: "paused", ownerChatKey: chatKey };
        }
    }
    if (state.schemaVersion !== 1) return { ...AUTOMATION_DEFAULTS, paused: true,
        reason: "unsupported-state", status: "paused", ownerChatKey: chatKey };
    state.mode = ["manual", "draft", "auto-approve"].includes(state.mode) ? state.mode : "manual";
    state.batchSize = positiveInteger(state.batchSize, 20);
    state.keepRecent = positiveInteger(state.keepRecent, 10);
    state.hideAfterApprove = state.hideAfterApprove === true;
    state.paused = state.paused === true;
    return state;
}

function positiveInteger(value, fallback) {
    return Number.isSafeInteger(Number(value)) && Number(value) >= 1 ? Number(value) : fallback;
}

export function summarySnapshot(store) {
    return structuredClone({ cumulativeSummary: store.cumulativeSummary || "",
        approvedRanges: store.approvedRanges || [], approvedBaselineSummary: store.approvedBaselineSummary || "",
        approvedBaselineRanges: store.approvedBaselineRanges || [] });
}

export function sameSummary(store, snapshot) {
    return JSON.stringify(summarySnapshot(store)) === JSON.stringify(snapshot);
}

export function compactDraft(draft) {
    return { id: draft.id, chatKey: draft.chatKey, origin: "automation", status: "draft",
        range: structuredClone(draft.range), sourceHash: draft.sourceHash, hashVersion: draft.hashVersion,
        visibilitySignature: draft.visibilitySignature,
        createdAt: draft.createdAt, response: { archiveSummary: String(draft.response?.archiveSummary || ""),
            parseError: draft.response?.parseError ? "needs-review" : "" },
        providerInfo: { requestedMode: draft.providerInfo?.requestedMode, resolvedMode: draft.providerInfo?.resolvedMode,
            model: draft.providerInfo?.model || "", localFallbackUsed: !!draft.providerInfo?.localFallbackUsed,
            fallbackUsed: !!draft.providerInfo?.fallbackUsed, emptyRetryUsed: !!draft.providerInfo?.emptyRetryUsed } };
}

export function appendSummaryToStore(store, draft, taskId = null) {
    if (taskId && store.approvedRanges?.some(r => r.taskId === taskId || r.sourceTaskIds?.includes(taskId))) return false;
    const index = (store.approvedRanges?.length || 0) + 1;
    const title = `【第${index}次总结】(楼 ${draft.range.startMes }-${draft.range.endMes })`;
    const block = `${title}\n${stripSummaryHeaderLines(draft.response.archiveSummary)}`;
    store.cumulativeSummary = [store.cumulativeSummary, block].filter(Boolean).join("\n\n");
    store.approvedRanges ||= [];
    store.approvedRanges.push({ id: taskId || draft.id, taskId, index, title,
        startMes: draft.range.startMes, endMes: draft.range.endMes, sourceHash: draft.sourceHash,
        hashVersion: draft.hashVersion || 2, changed: false, approvedAt: Date.now() });
    store.approvedBaselineSummary = store.cumulativeSummary;
    store.approvedBaselineRanges = structuredClone(store.approvedRanges);
    // 采纳总结也是"总结区的一次改动"，必须能被撤销（这里同样走记录收口）
    requestRecord("采纳总结");
    return true;
}
