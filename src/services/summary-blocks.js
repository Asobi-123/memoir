// Header grammar adapted from @klee06, Asobi-123/memoir#1.
// Keep exact source slices. A header is only a navigation hint, never authority to modify ranges.
const HEADER = /^[ \t]*【第\s*(\d+)\s*次总结】\s*[（(]\s*楼\s*(\d+)\s*[-~－—]\s*(\d+)\s*[)）]\s*$/;

export function parseSummaryBlocks(text) {
    const source = String(text ?? "");
    const blocks = [];
    let offset = 0;
    for (const line of source.split("\n")) {
        const match = HEADER.exec(line);
        if (match) {
            blocks.push({ offset, title: line.trim(), index: Number(match[1]),
                startFloor: Number(match[2]), endFloor: Number(match[3]) });
        }
        offset += line.length + 1;
    }
    if (source && blocks[0]?.offset !== 0) blocks.unshift({ offset: 0, title: "" });
    return blocks.map((block, i) => ({
        ...block, text: source.slice(block.offset, blocks[i + 1]?.offset),
    }));
}
