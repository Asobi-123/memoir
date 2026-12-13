/**
 * 大总结文本 ⇄ 已确认区间 的解析与对齐校验。
 *
 * 约定：`approvedRanges` 是唯一真源，文本是它的投影。
 * 任何结构性改动之后都要用 checkAlignment() 复查一次，不一致就整体回滚。
 */

const HEADER_RE =
    /^\s*【第\s*(\d+)\s*次总结】\s*[（(]\s*楼\s*(\d+)\s*[-~－—－]\s*(\d+)\s*[)）]\s*$/;

export function parseSummaryBlocks(text) {
    const lines = String(text ?? "").split(/\r?\n/);
    const blocks = [];
    const preamble = [];
    let current = null;

    for (const line of lines) {
        const match = HEADER_RE.exec(line);
        if (match) {
            current = {
                index: Number(match[1]),
                startFloor: Number(match[2]),
                endFloor: Number(match[3]),
                bodyLines: [],
            };
            blocks.push(current);
            continue;
        }
        if (current) current.bodyLines.push(line);
        else preamble.push(line);
    }

    return {
        preamble: preamble.join("\n").trim(),
        blocks: blocks.map((block) => ({
            index: block.index,
            startFloor: block.startFloor,
            endFloor: block.endFloor,
            body: block.bodyLines.join("\n").trim(),
        })),
    };
}

export function headerFor(index, startFloor, endFloor) {
    return `【第${index}次总结】(楼 ${startFloor}-${endFloor})`;
}

/** 按顺序重新编号并拼接，序号永远 1..N 连续 */
export function buildSummaryText(blocks) {
    return (blocks || [])
        .map(
            (block, i) =>
                `${headerFor(i + 1, block.startFloor, block.endFloor)}\n${String(block.body ?? "").trim()}`,
        )
        .join("\n\n")
        .trim();
}

/**
 * 把「文本块」和「区间记录」按顺序配对。
 * 返回的是 block 结构，楼层数字取区间记录（真源）。
 */
export function pairBlocksWithRanges(text, ranges) {
    const { blocks } = parseSummaryBlocks(text);
    return (ranges || []).map((range, i) => ({
        startFloor: Number(range.startMes),
        endFloor: Number(range.endMes),
        body: blocks[i] ? blocks[i].body : "",
    }));
}

/**
 * 按楼层把文本块配给区间（允许顺序错乱、允许块数少）。
 * 同一楼层有多条重复区间时，按出现顺序依次领取同楼层的块，正文不会串到别段。
 */
export function pairBlocksByFloors(text, ranges) {
    const { blocks } = parseSummaryBlocks(text);
    const buckets = new Map();
    for (const block of blocks) {
        const key = `${block.startFloor}-${block.endFloor}`;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(block);
    }
    const used = new Set();
    const paired = [];
    let missing = 0;

    for (const range of ranges) {
        const startFloor = Number(range.startMes);
        const endFloor = Number(range.endMes);
        const key = `${startFloor}-${endFloor}`;
        const queue = buckets.get(key) || [];
        const block = queue.find((item) => !used.has(item));
        if (block) used.add(block);
        else missing += 1;
        paired.push({ startFloor, endFloor, body: block ? block.body : "", missing: !block });
    }

    return { paired, missing, orphans: blocks.length - used.size };
}

/**
 * 文本与区间是否严格对齐。任何一条不满足都不允许做结构性改动。
 */
export function checkAlignment(text, ranges) {
    const { blocks, preamble } = parseSummaryBlocks(text);
    const list = ranges || [];
    const problems = [];

    if (preamble) {
        problems.push("文本开头存在不属于任何段落的内容");
    }
    if (blocks.length !== list.length) {
        problems.push(
            `段落数 ${blocks.length} 与区间数 ${list.length} 不一致`,
        );
    }

    const limit = Math.min(blocks.length, list.length);
    for (let i = 0; i < limit; i++) {
        const block = blocks[i];
        const range = list[i];
        if (block.index !== i + 1) {
            problems.push(`第 ${i + 1} 段的序号是 ${block.index}，序号断档`);
            break;
        }
        if (
            block.startFloor !== Number(range.startMes) ||
            block.endFloor !== Number(range.endMes)
        ) {
            problems.push(
                `第 ${i + 1} 段标题是 ${block.startFloor}-${block.endFloor}，区间记录是 ${range.startMes}-${range.endMes}`,
            );
            break;
        }
    }

    return { ok: problems.length === 0, problems, blocks, ranges: list };
}