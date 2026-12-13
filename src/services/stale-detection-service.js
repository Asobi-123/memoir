import { getChatRange, getCurrentChatKey } from "../core/context.js";
import {
    clearApprovedRangeChanged,
    listApprovedRanges,
    markApprovedRangeChanged,
} from "../state/chat-segment-store.js";
import { hashMessageRange } from "./segment-hash-service.js";

export async function syncSegmentStaleState() {
    const chatKey = getCurrentChatKey();
    const ranges = listApprovedRanges();

    for (const range of ranges) {
        const currentMessages = getChatRange(range.startMes, range.endMes);
        if (currentMessages.length !== range.endMes - range.startMes + 1) {
            markApprovedRangeChanged(range.id);
            continue;
        }

        const currentHash = await hashMessageRange(currentMessages, range.hashVersion || 1);
        if (getCurrentChatKey() !== chatKey) return;
        if (currentHash !== range.sourceHash) {
            markApprovedRangeChanged(range.id);
            continue;
        }

        if (range.changed) {
            clearApprovedRangeChanged(range.id);
        }
        // 注意：这里不再把旧记录静默升级到 hashVersion 2。
        // v1 指纹已经把 is_system 归一化，隐藏不再造成“有变动”；
        // 悄悄升到 2 会让数据单向依赖新版算法，回退作者版就会全线报错。
    }
}
