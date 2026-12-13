/**
 * 分支聊天（酒馆的「创建分支」）识别与记忆同步。
 *
 * 酒馆创建分支时会在聊天元数据里写 `main_chat`（父聊天文件名），
 * 我们就靠这个判断"当前是分支"，而不是去猜文件名里的 "Branch #"。
 *
 * 分支有三种状态：
 *   1. 完全没带记忆（老版本/手动建的文件）→ 体检里报警，给「同步原聊天记忆」
 *   2. 带了记忆（建分支时复制过来的整套元数据）→ 体检里给一条可点掉的提示：
 *      点一次就和原聊天对比，一致就记下 branchNoticeSeen，之后不再打扰
 *   3. 已确认一致 → 什么都不显示
 *
 * 同步动作走 commitStructuralChange：失败整体回滚，成功可撤回。
 */

import { ensureChatStore, getCurrentChatKey, getSafeContext } from "../core/context.js";
import { EXTENSION_ID } from "../constants.js";
import { commitStructuralChange, contentRanges } from "./state-snapshot-service.js";
import { checkAlignment } from "./summary-blocks.js";
import { saveMetadataDebounced } from "/scripts/extensions.js";
import { t } from "../i18n.js";

/** 当前是不是分支聊天；返回父聊天的文件名 */
export function getBranchInfo() {
    const context = getSafeContext();
    const metadata = context?.chatMetadata || {};
    const parent = String(metadata.main_chat || "").trim();
    const current = String(context?.chatId || "").trim();
    if (!parent || parent === current) return { isBranch: false, parent: "" };
    return { isBranch: true, parent };
}

/** 从磁盘读某个聊天文件的 memoir 记忆 */
async function readChatMemory(file) {
    const context = getSafeContext();
    const character = context?.characters?.[context.characterId];
    // 群聊的分支存档格式不同，不在这里猜
    if (!file || !character?.avatar) return { ok: false, reason: "unsupported" };
    try {
        const response = await fetch("/api/chats/get", {
            method: "POST",
            cache: "no-store",
            headers: context.getRequestHeaders(),
            body: JSON.stringify({
                ch_name: character.name,
                file_name: file,
                avatar_url: character.avatar,
            }),
            signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) return { ok: false, reason: "read-failed" };
        const data = await response.json();
        const store = data?.[0]?.chat_metadata?.extensions?.[EXTENSION_ID];
        if (!store) return { ok: false, reason: "empty" };
        const snapshot = {
            cumulativeSummary: String(store.cumulativeSummary || ""),
            approvedRanges: Array.isArray(store.approvedRanges)
                ? structuredClone(store.approvedRanges)
                : [],
            approvedBaselineSummary: String(
                store.approvedBaselineSummary || "",
            ),
            approvedBaselineRanges: Array.isArray(
                store.approvedBaselineRanges,
            )
                ? structuredClone(store.approvedBaselineRanges)
                : [],
        };
        // 原聊天自己就正文/记录对不上时不许搬过来，否则分支直接坏掉
        if (snapshot.approvedRanges.length) {
            const check = checkAlignment(
                snapshot.cumulativeSummary,
                snapshot.approvedRanges,
            );
            if (!check.ok) return { ok: false, reason: "inconsistent" };
        }
        return { ok: true, store: snapshot };
    } catch {
        return { ok: false, reason: "read-failed" };
    }
}

/** 预读父聊天的记忆（给确认框显示段数用） */
export async function previewParentMemory() {
    const info = getBranchInfo();
    if (!info.isBranch) return { ok: false, reason: "not-branch" };
    const result = await readChatMemory(info.parent);
    return { ...result, parent: info.parent };
}

/**
 * 记下"这个分支的继承提示已经看过/已确认一致"，之后体检不再提示。
 * 存在聊天自己的 store 里，换分支/换聊天互不影响。
 */
export function markBranchNoticeSeen() {
    const info = getBranchInfo();
    if (!info.isBranch) return false;
    const store = ensureChatStore();
    if (store.branchNoticeSeen === info.parent) return false;
    store.branchNoticeSeen = info.parent;
    saveMetadataDebounced();
    return true;
}

/**
 * 父聊天那份记忆和当前这份是不是"同一份内容"。
 * 只比内容：正文 + 区间（剥掉 changed/updatedAt 这类显示标记）+ 基准。
 * 正文一样、区间不一样，也属于"不一致"，必须让用户决定，不能静默跳过。
 */
export function sameParentContent(parent) {
    if (!parent) return false;
    const store = ensureChatStore();
    const mine = JSON.stringify([
        String(store.cumulativeSummary || "").trim(),
        contentRanges(store.approvedRanges || []),
        String(store.approvedBaselineSummary || "").trim(),
        contentRanges(store.approvedBaselineRanges || []),
    ]);
    const theirs = JSON.stringify([
        String(parent.cumulativeSummary || "").trim(),
        contentRanges(parent.approvedRanges || []),
        String(parent.approvedBaselineSummary || "").trim(),
        contentRanges(parent.approvedBaselineRanges || []),
    ]);
    return mine === theirs;
}

/**
 * 把父聊天的记忆写进当前分支。
 * 走事务：写入失败整体回滚，成功后是一步可撤回的操作。
 */
export async function inheritBranchMemory(parentStore) {
    const info = getBranchInfo();
    if (!info.isBranch) return { ok: false, reason: "not-branch" };
    if (!parentStore) return { ok: false, reason: "empty" };

    const chatKey = getCurrentChatKey();
    let ranges = 0;
    await commitStructuralChange(t("health.opInherit"), async () => {
        const store = ensureChatStore();
        store.cumulativeSummary = String(parentStore.cumulativeSummary || "");
        store.approvedRanges = structuredClone(parentStore.approvedRanges || []);
        store.approvedBaselineSummary =
            String(parentStore.approvedBaselineSummary || "") ||
            store.cumulativeSummary;
        store.approvedBaselineRanges = structuredClone(
            parentStore.approvedBaselineRanges?.length
                ? parentStore.approvedBaselineRanges
                : parentStore.approvedRanges || [],
        );
        // 分支自己的自动化认领：原聊天那套 ownerChatKey 不能带过来
        if (store.automation && chatKey) {
            store.automation.ownerChatKey = chatKey;
        }
        // 已经同步过了，体检里的分支提示不用再出现
        store.branchNoticeSeen = info.parent;
        store.updatedAt = Date.now();
        saveMetadataDebounced();
        ranges = store.approvedRanges.length;
    });
    return { ok: true, ranges, parent: info.parent };
}