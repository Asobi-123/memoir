/**
 * 楼层对齐：原作插件用 1 索引（第 1 条楼 = 楼 1），酒馆前端用 0 索引（第 1 条楼 = 楼 0）。
 * 这个模块是唯一真源：体检、迁移按钮、测试都从这里取，避免两边各写一份 regex 越改越乱。
 */

export const FLOOR_PATTERN = /\(楼\s*(\d+)\s*-\s*(\d+)\s*\)/;
const FLOOR_PATTERN_G = /\(楼\s*(\d+)\s*-\s*(\d+)\s*\)/g;

export function firstFloorStart(text) {
    if (!text) return null;
    const match = FLOOR_PATTERN.exec(String(text));
    return match ? Number(match[1]) : null;
}

/** 只看开头那一条：它不是 0，说明整段还是 1 索引 */
export function hasOneBasedFloorBlock(text) {
    const start = firstFloorStart(text);
    return start !== null && start > 0;
}

/** 整段一起减：开头是 1 的话，第 2、3、N 次总结全部跟着减；开头已经是 0 时原样返回，绝不重复减 */
export function shiftFloorsInText(text) {
    if (!text) return text;
    const source = String(text);
    if (!hasOneBasedFloorBlock(source)) return source;
    return source.replace(
        FLOOR_PATTERN_G,
        (match, start, end) =>
            `(楼 ${Math.max(0, Number(start) - 1)}-${Math.max(0, Number(end) - 1)})`,
    );
}

/** 区间跟着正文一起减；标题按同一套新数字重写 */
export function shiftedFloorRanges(ranges) {
    const list = ranges || [];
    if (!list.length) return list;
    if (Number(list[0].startMes) <= 0) {
        return list.map((range) => ({ ...range }));
    }
    return list.map((range) => {
        const startMes = Math.max(0, Number(range.startMes) - 1);
        const endMes = Math.max(0, Number(range.endMes) - 1);
        const next = {
            ...range,
            startMes,
            endMes,
            startFloor: startMes,
            endFloor: endMes,
            // sourceHash 是按消息内容算的：楼层数字变了、消息没变，指纹依然有效。
            // 这里清空的话，迁移之后融合会一律报 source-changed，等于把功能弄坏。
        };
        if (range.title) {
            next.title = String(range.title).replace(
                FLOOR_PATTERN_G,
                `(楼 ${startMes}-${endMes})`,
            );
        }
        return next;
    });
}