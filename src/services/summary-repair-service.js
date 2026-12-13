/**
 * 体检结果对应的修复动作。
 *
 * 铁律：任何写操作都走 commitStructuralChange（有快照、可撤回、失败整体回滚），
 * 并且一次事务里同时写文本和区间，绝不允许只改一边。
 */

import { ensureChatStore, getChatMessages, getSafeContext } from "../core/context.js";
import {
    overwriteApprovedRanges,
    saveCumulativeSummary,
} from "../state/chat-segment-store.js";
import { commitStructuralChange } from "./state-snapshot-service.js";
import { buildSummaryText, headerFor, pairBlocksByFloors } from "./summary-blocks.js";
import { IGNORE_SYMBOL } from "/scripts/constants.js";
import { t } from "../i18n.js";

/** 区间是否落在当前聊天的有效楼层内 */
function isValidRange(range, total) {
    const start = Number(range.startMes);
    const end = Number(range.endMes);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
    if (start < 0 || end < start) return false;
    if (total > 0 && end > total - 1) return false;
    return true;
}

/**
 * 只算不改：把记录整理成一份「可写」的文本 + 区间。
 * - 丢掉越界/倒序的区间；
 * - 文本块按楼层重新配给区间（允许顺序乱、允许缺块）；
 * - 序号重排 1..N，标题楼层以区间为准。
 */
export function planRepair() {
    const store = ensureChatStore();
    const ranges = store.approvedRanges || [];
    const summary = String(store.cumulativeSummary || "");
    const total = getChatMessages().length;

    const keptRanges = [];
    const dropped = [];
    ranges.forEach((range, index) => {
        if (isValidRange(range, total)) keptRanges.push(range);
        else dropped.push({ index, start: range.startMes, end: range.endMes });
    });

    const { paired, missing, orphans } = pairBlocksByFloors(summary, keptRanges);

    const nextBlocks = paired.map((block) => ({
        startFloor: block.startFloor,
        endFloor: block.endFloor,
        body: block.missing ? "（这段正文缺失，请手动补写）" : block.body,
    }));

    const nextRanges = keptRanges.map((range, index) => ({
        ...range,
        index: index + 1,
        title: headerFor(index + 1, range.startMes, range.endMes),
    }));

    const nextText = nextBlocks.length ? buildSummaryText(nextBlocks) : "";
    const changed = nextText !== summary || nextRanges.length !== ranges.length;

    return {
        nextText,
        nextBlocks,
        nextRanges,
        changed,
        dropped,
        missing,
        orphans,
        total,
    };
}

/**
 * 「修复记录」：对齐文本与区间。幂等，重复点不会有新变化。
 * 同时解决：块数不符、楼层不符、序号断档、开头杂项、区间越界。
 */
export async function repairSummaryRecords() {
    const plan = planRepair();
    if (!plan.changed) {
        return { ok: true, changed: false, ...plan };
    }

    await commitStructuralChange(t("health.fixNormalize"), async () => {
        saveCumulativeSummary(plan.nextText);
        overwriteApprovedRanges(plan.nextRanges);
    });

    return { ok: true, changed: true, ...plan };
}

/**
 * 把指定楼层的隐藏解除（删除段落 / 修复「隐藏但没有总结」时共用）。
 * 只处理用户/助手消息，不碰 /sys 这类系统消息。
 */
export async function revealFloors(startMes, endMes) {
    const messages = getChatMessages();
    let touched = 0;
    const from = Math.max(0, Math.floor(Number(startMes) || 0));
    const to = Math.min(messages.length - 1, Math.floor(Number(endMes) || 0));

    for (let i = from; i <= to; i++) {
        const message = messages[i];
        if (!message) continue;
        let changed = false;
        if (message.is_system === true) {
            message.is_system = false;
            changed = true;
        }
        if (message.extra && message.extra[IGNORE_SYMBOL]) {
            message.extra[IGNORE_SYMBOL] = false;
            changed = true;
        }
        if (changed) touched += 1;
    }

    if (touched) {
        try {
            await getSafeContext().saveChat?.();
        } catch {
            /* 保存失败不影响元数据一致性 */
        }
    }
    return touched;
}

/** 找出「被隐藏但不属于任何已总结区间」的楼层并放出来 */
export async function revealOrphanHiddenFloors() {
    const messages = getChatMessages();
    const ranges = ensureChatStore().approvedRanges || [];
    if (!messages.length) return 0;

    const covered = new Array(messages.length).fill(false);
    for (const range of ranges) {
        const start = Math.max(0, Number(range.startMes) || 0);
        const end = Math.min(messages.length - 1, Number(range.endMes) || 0);
        for (let i = start; i <= end; i++) covered[i] = true;
    }

    let touched = 0;
    messages.forEach((message, index) => {
        if (!message || covered[index]) return;
        if (message.role === "system") return;
        let changed = false;
        if (message.is_system === true) {
            message.is_system = false;
            changed = true;
        }
        if (message.extra && message.extra[IGNORE_SYMBOL]) {
            message.extra[IGNORE_SYMBOL] = false;
            changed = true;
        }
        if (changed) touched += 1;
    });

    if (touched) {
        try {
            await getSafeContext().saveChat?.();
        } catch {
            /* 同上 */
        }
    }
    return touched;
}