// Read-only interval scan inspired by @klee06's Memoir PR #1. Stored indices are zero-based.
export function inspectSummary(blocks, ranges, length) {
    const issues = new Set();
    const valid = [];
    const previous = new Map();
    const duplicates = [];
    if (blocks.length !== ranges.length) issues.add("alignment");
    ranges.forEach((range, index) => {
        const { startMes: start, endMes: end, changed, sourceHash } = range ?? {};
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || end >= length) {
            issues.add("invalid");
            return;
        }
        if (changed || !sourceHash) issues.add("stale");
        valid.push({ start, end });
        const block = blocks[index];
        if (block?.index !== index + 1 || block.startFloor !== start + 1 || block.endFloor !== end + 1) {
            issues.add("alignment");
            return;
        }
        const key = start + "-" + end;
        if (previous.has(key)) duplicates.push([previous.get(key), block]);
        else previous.set(key, block);
    });
    let last = -1;
    for (const { start, end } of valid.sort((a, b) => a.start - b.start)) {
        if (start > last + 1) issues.add("gap");
        if (start <= last) issues.add("overlap");
        last = Math.max(last, end);
    }
    return { issues: [...issues], duplicates };
}
