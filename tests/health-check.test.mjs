import test from "node:test";
import assert from "node:assert/strict";
import { inspectSummary } from "../src/services/health-check-service.js";
import { diffText } from "../src/ui/diff-util.js";

test("duplicate comparisons use aligned one-based headings and never mutate data", () => {
    const range = Object.freeze({ startMes: 2, endMes: 4, sourceHash: "h" });
    const blocks = [1, 2].map(index => ({ index, startFloor: 3, endFloor: 5 }));
    const report = inspectSummary(blocks, Object.freeze([range, range]), 6);
    assert.deepEqual(report.issues, ["gap", "overlap"]);
    assert.deepEqual(report.duplicates, [blocks]);
    assert.deepEqual(inspectSummary([], [null, { startMes: 1, endMes: Number.MAX_SAFE_INTEGER }], 6).issues, ["alignment", "invalid"]);
    assert.equal(inspectSummary(blocks.slice(1), [range, range], 6).duplicates.length, 0);
});

test("comparison preserves both inputs and limits long comparisons", () => {
    for (const [n, mode] of [[1, "char"], [100, "line"], [500, "plain"], [50000, "plain"]]) {
        const a = "甲乙1234567890\n".repeat(n);
        const b = a.replaceAll("乙", "丙");
        const diff = diffText(a, b);
        assert.equal(diff.mode, mode);
        assert.equal(diff.left.map(x => x.text).join(""), a);
        assert.equal(diff.right.map(x => x.text).join(""), b);
    }
});
