/**
 * 批量重新校验「有变动 / 缺指纹」区间。
 *
 * 只做一件事：把标记了 changed=true、或者压根没有 sourceHash 的已确认区间，
 * 按当前聊天里的真实消息重算一次 sourceHash，并把 changed 清掉。
 * （缺指纹的也在这里补：否则体检里那条提示带着「重新校验」按钮，
 *   点下去什么都不做，行永远不消失。）
 *
 * 硬性边界：
 * 1. 只处理 changed === true 或 sourceHash 为空的区间，正常区间一个都不碰；
 * 2. 只写 range.sourceHash / range.hashVersion / range.changed 三个字段，
 *    不碰 startMes / endMes / 总结文本 / 消息本体 / journal；
 * 3. 单条区间出错只跳过该条，不会中断整批；
 * 4. 计算结果与原 sourceHash 完全相同就跳过，不产生任何写入；
 * 5. 不会被任何流程自动调用，只由用户点击按钮触发。
 */

import { getChatRange, getCurrentChatKey } from "../core/context.js";
import { listApprovedRanges } from "../state/chat-segment-store.js";
import { hashMessageRange } from "./segment-hash-service.js";
import { saveMetadataDebounced } from "/scripts/extensions.js";

function expectedLength(range) {
    const start = Number(range.startMes);
    const end = Number(range.endMes);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return -1;
    return end - start + 1;
}

/**
 * @returns {Promise<{total:number, updated:number, failed:number, aborted:boolean}>}
 */
export async function revalidateChangedRanges() {
    const chatKey = getCurrentChatKey();
    // 取当前 changed / 缺指纹 区间的快照：循环过程中 store 可能被别处改写，快照更安全
    const targets = listApprovedRanges().filter(
        (range) => range.changed || !range.sourceHash,
    );
    const result = {
        total: targets.length,
        updated: 0,
        failed: 0,
        aborted: false,
    };
    if (!targets.length) return result;

    let dirty = false;

    for (const range of targets) {
        try {
            if (!range?.id) {
                result.failed++;
                continue;
            }

            const want = expectedLength(range);
            if (want <= 0) {
                result.failed++;
                continue;
            }

            const messages = getChatRange(range.startMes, range.endMes);
            if (messages.length !== want) {
                // 区间对应的消息已经不完整，无法重算，跳过不动
                result.failed++;
                continue;
            }

            // 与 syncSegmentStaleState 保持完全一致的算法与版本号
            const version = range.hashVersion || 1;
            const currentHash = await hashMessageRange(messages, version);

            // 等待期间用户切了聊天，立刻停手，避免把 A 的指纹写到 B 上
            if (getCurrentChatKey() !== chatKey) {
                result.aborted = true;
                break;
            }

            // 区间可能已被别处改动或删除，重新确认一次仍然存在、且仍然需要校验
            const live = listApprovedRanges().find(
                (item) => item?.id === range.id,
            );
            if (!live || !(live.changed || !live.sourceHash)) continue;

            if (live.sourceHash === currentHash) {
                live.changed = false;
                dirty = true;
                result.updated++;
                continue;
            }

            live.sourceHash = currentHash;
            live.changed = false;
            // 只有原本就没版本号的才补，已有版本号一律不动（不静默升级）
            if (!live.hashVersion) live.hashVersion = version;
            dirty = true;
            result.updated++;
        } catch {
            result.failed++;
        }
    }

    if (dirty) saveMetadataDebounced();
    return result;
}