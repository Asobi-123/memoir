/**
 * 健康检查：只读诊断，输出「问题 + 可执行的修复动作」。
 *
 * 约定：
 * 1. 每条问题带 code / severity / fix，UI 只按 fix 渲染按钮，不再自己判断；
 * 2. issues 的数组顺序就是建议修复顺序（有依赖关系：先对齐，才能去重/校验）；
 * 3. 这里绝不改数据，所有写操作都在 summary-repair-service.js 里走事务。
 */

import { getChatMessages, ensureChatStore } from "../core/context.js";
import { parseSummaryBlocks } from "./summary-blocks.js";
import { getBranchInfo } from "./branch-memory-service.js";
import { IGNORE_SYMBOL } from "/scripts/constants.js";

const FLOOR_IN_TITLE = /\(楼\s*(\d+)\s*-\s*(\d+)\s*\)/;

function readState() {
    const store = ensureChatStore();
    return {
        summary: String(store.cumulativeSummary || ""),
        ranges: store.approvedRanges || [],
        baselineRanges: store.approvedBaselineRanges || [],
    };
}

/** 旧数据判定：老版从 1 开始编号，新版从 0 开始。只看第一条记录。 */
export function detectLegacyFloors() {
    const { summary, ranges } = readState();
    if (!ranges.length) return "ok";

    const first = ranges[0];
    const startMes = Number(first.startMes);
    const { blocks } = parseSummaryBlocks(summary);
    let shown = blocks.length ? blocks[0].startFloor : null;
    if (shown === null && first.title) {
        const match = FLOOR_IN_TITLE.exec(String(first.title));
        shown = match ? Number(match[1]) : null;
    }
    if (shown === null) return "unknown";

    if (shown === startMes + 1) return "legacy";
    if (shown === startMes) return "ok";
    return "unknown";
}

export function collectDuplicateGroups() {
    const { ranges } = readState();
    const map = new Map();
    for (const range of ranges) {
        const key = `${range.startMes}-${range.endMes}`;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(range);
    }
    const groups = [];
    for (const [key, list] of map) {
        if (list.length < 2) continue;
        const [startMes, endMes] = key.split("-").map(Number);
        groups.push({ key, startMes, endMes, count: list.length, ranges: list });
    }
    return groups;
}

function computeFloorGaps(ranges) {
    if (!ranges.length) return [];
    const maxFloor = ranges.reduce(
        (max, range) => Math.max(max, Number(range.endMes) || 0),
        0,
    );
    const mask = new Array(maxFloor + 1).fill(false);
    for (const range of ranges) {
        const start = Math.max(0, Number(range.startMes) || 0);
        const end = Math.min(maxFloor, Number(range.endMes) || 0);
        for (let i = start; i <= end; i++) mask[i] = true;
    }
    const gaps = [];
    let from = -1;
    for (let i = 0; i < mask.length; i++) {
        if (!mask[i] && from === -1) from = i;
        if (mask[i] && from !== -1) {
            gaps.push({ start: from, end: i - 1 });
            from = -1;
        }
    }
    if (from !== -1) gaps.push({ start: from, end: mask.length - 1 });
    return gaps;
}

/** 被隐藏、却不在任何已总结区间里的楼层：注入后这部分内容会直接消失 */
function collectOrphanHidden(ranges) {
    const messages = getChatMessages();
    if (!messages.length) return [];
    const covered = new Array(messages.length).fill(false);
    for (const range of ranges) {
        const start = Math.max(0, Number(range.startMes) || 0);
        const end = Math.min(messages.length - 1, Number(range.endMes) || 0);
        for (let i = start; i <= end; i++) covered[i] = true;
    }
    const mask = messages.map((message, index) => {
        if (!message || covered[index]) return false;
        if (message.role === "system") return false; // /sys 之类的系统消息不算
        return (
            message.is_system === true ||
            Boolean(message.extra?.[IGNORE_SYMBOL])
        );
    });
    const out = [];
    let from = -1;
    for (let i = 0; i < mask.length; i++) {
        if (mask[i] && from === -1) from = i;
        if (!mask[i] && from !== -1) {
            out.push({ start: from, end: i - 1 });
            from = -1;
        }
    }
    if (from !== -1) out.push({ start: from, end: mask.length - 1 });
    return out;
}

function collectOutOfRange(ranges) {
    const total = getChatMessages().length;
    const bad = [];
    ranges.forEach((range, index) => {
        const start = Number(range.startMes);
        const end = Number(range.endMes);
        const invalid =
            !Number.isFinite(start) ||
            !Number.isFinite(end) ||
            start < 0 ||
            end < start ||
            (total > 0 && end > total - 1);
        if (invalid) bad.push({ index, start, end });
    });
    return { bad, total };
}

/**
 * 体检结果。issues 的顺序 = 建议修复顺序。
 */
export function analyzeSummaryHealth() {
    const { summary, ranges } = readState();
    const legacy = detectLegacyFloors();
    const { blocks, preamble } = parseSummaryBlocks(summary);
    const issues = [];

    // 0. 分支聊天：建分支时酒馆会把原聊天的记忆整套复制过来，所以"有记忆"是正常的。
    //    但完全不出行会让人不知道这是分支、也没有"重新同步"的入口，
    //    所以第一次进来给一条可点掉的提示（写过 branchNoticeSeen 就不再出现）；
    //    真的没带记忆才是 warning。
    const branch = getBranchInfo();
    if (branch.isBranch) {
        const seen = String(ensureChatStore().branchNoticeSeen || "");
        if (!ranges.length) {
            issues.push({
                code: "branchEmpty",
                severity: "warning",
                fix: "inherit",
                params: { parent: branch.parent },
            });
        } else if (seen !== branch.parent) {
            issues.push({
                code: "branchOk",
                severity: "info",
                fix: "inherit",
                params: { parent: branch.parent, count: ranges.length },
            });
        }
    }

    // 1. 旧版编号：必须先处理，否则之后所有楼层都会差 1
    if (legacy === "legacy") {
        issues.push({
            code: "legacy",
            severity: "danger",
            fix: "migrate",
            params: { firstFloor: blocks[0]?.startFloor ?? 0 },
        });
    }

    // 2. 文本与区间整体对不上
    const countMismatch = blocks.length !== ranges.length;
    const floorMismatch = [];
    const limit = Math.min(blocks.length, ranges.length);
    for (let i = 0; i < limit; i++) {
        if (
            blocks[i].startFloor !== Number(ranges[i].startMes) ||
            blocks[i].endFloor !== Number(ranges[i].endMes)
        ) {
            floorMismatch.push(i);
        }
    }
    if (countMismatch || floorMismatch.length || preamble) {
        issues.push({
            code: "alignment",
            severity: "danger",
            fix: "normalize",
            params: {
                blocks: blocks.length,
                ranges: ranges.length,
                preamble: preamble ? 1 : 0,
            },
        });
    } else if (blocks.length) {
        // 3. 只有序号不对：展示级问题，单独提示，修法一样
        const brokenNumber = blocks.findIndex((block, i) => block.index !== i + 1);
        if (brokenNumber >= 0) {
            issues.push({
                code: "renumber",
                severity: "warning",
                fix: "normalize",
                params: { index: brokenNumber + 1, actual: blocks[brokenNumber].index },
            });
        }
    }

    // 4. 区间越界（超出聊天消息数 / 负数 / 倒序）
    const { bad, total } = collectOutOfRange(ranges);
    if (bad.length) {
        issues.push({
            code: "outOfRange",
            severity: "danger",
            fix: "normalize",
            params: {
                count: bad.length,
                sample: `${bad[0].start}-${bad[0].end}`,
                total,
            },
        });
    }

    // 5. 重复区间
    const duplicates = collectDuplicateGroups();
    if (duplicates.length) {
        issues.push({
            code: "duplicate",
            severity: "warning",
            fix: "dedupe",
            params: { count: duplicates.length },
        });
    }

    // 6. 隐藏了却没有对应总结（自动化本身能读到隐藏楼层，只做提示，不给修复动作）
    const orphanHidden = collectOrphanHidden(ranges);
    if (orphanHidden.length) {
        const floors = orphanHidden
            .map((range) =>
                range.start === range.end
                    ? `${range.start}`
                    : `${range.start}-${range.end}`,
            )
            .join(", ");
        issues.push({
            code: "orphanHidden",
            severity: "info",
            fix: null,
            params: { count: orphanHidden.length, floors },
        });
    }

    // 7. 缺指纹（融合会被 source-changed 拦住）
    const emptyHash = ranges.filter((range) => !range.sourceHash).length;
    if (emptyHash) {
        issues.push({
            code: "emptyHash",
            severity: "info",
            fix: "revalidate",
            params: { count: emptyHash },
        });
    }

    // 8. 有变动
    const changed = ranges.filter((range) => range.changed).length;
    if (changed) {
        issues.push({
            code: "changed",
            severity: "warning",
            fix: "revalidate",
            params: { count: changed },
        });
    }

    // 9. 楼层空洞（旧版编号本来就差 1，不重复提示）
    const gaps = legacy === "legacy" ? [] : computeFloorGaps(ranges);
    if (gaps.length) {
        issues.push({
            code: "floorGap",
            severity: "info",
            fix: null,
            params: {
                count: gaps.length,
                ranges: gaps
                    .slice(0, 3)
                    .map((gap) =>
                        gap.start === gap.end
                            ? `${gap.start}`
                            : `${gap.start}-${gap.end}`,
                    )
                    .join(", "),
            },
        });
    }

    // 10. 首段不从 0 开始（可能故意留白，只提示）
    if (ranges.length && Number(ranges[0].startMes) > 0) {
        issues.push({
            code: "firstNotZero",
            severity: "info",
            fix: null,
            params: { start: Number(ranges[0].startMes) },
        });
    }

    return {
        legacy,
        issues,
        duplicates,
        blocks,
        ranges,
        ok: !issues.some(
            (issue) => issue.severity === "danger" || issue.severity === "warning",
        ),
        primary:
            issues.find((issue) => issue.severity === "danger") ||
            issues.find((issue) => issue.severity === "warning") ||
            null,
    };
}

/** 给自动化门禁用：只要一个布尔 */
export function hasLegacyFloors() {
    return detectLegacyFloors() === "legacy";
}