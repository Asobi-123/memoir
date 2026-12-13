import test from "node:test";
import assert from "node:assert/strict";
import { parseSummaryBlocks } from "../src/services/summary-blocks.js";

test("summary copy preserves every character including preamble, whitespace, CRLF and quoted titles", () => {
    const source = " note\r\n【第1次总结】(楼 1-4)\r\n引用【第2次总结】(楼 2-3)\n\n【第 2 次总结】（楼 5—8）\n  tail ";
    const blocks = parseSummaryBlocks(source);
    assert.equal(blocks.length, 3);
    assert.equal(blocks[1].startFloor, 1);
    assert.equal(blocks[2].endFloor, 8);
    assert.equal(blocks.map(b => b.text).join(""), source);
    assert.equal(blocks[2].text, "【第 2 次总结】（楼 5—8）\n  tail ");
});

test("freeform and malformed text remains available intact", () => {
    assert.deepEqual(parseSummaryBlocks(""), []);
    const source = "【第1次总结】(楼 1-?)\n<raw>";
    assert.equal(parseSummaryBlocks(source)[0].text, source);
});
