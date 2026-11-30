import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = (await readFile(new URL("../src/services/summary-token-service.js", import.meta.url), "utf8"))
    .replace(/import[^\n]*\n/g, "");
let sequence = 0;
async function fixture() {
    const f = { calls: 0, value: 42, context: { mainApi: "openai", powerUserSettings: { tokenizer: 1 },
        getTokenizerModel: () => "fixture-tokenizer" } };
    f.context.getTokenCountAsync = async () => { f.calls++; return f.value; };
    globalThis.__tokenFixture = f;
    f.service = await import(`data:text/javascript;base64,${Buffer.from(
        `const f=globalThis.__tokenFixture;const seq=${++sequence};const getSafeContext=()=>f.context;const getCumulativeSummary=()=>"saved";\n` + source,
    ).toString("base64")}`);
    return f;
}

test("token stats cache shares in-flight counts and invalidates on text or tokenizer changes", async () => {
    const f = await fixture();
    await Promise.all([f.service.getApprovedSummaryTokenStats(), f.service.getApprovedSummaryTokenStats()]);
    assert.equal(f.calls, 1);
    await f.service.getApprovedSummaryTokenStats("new saved body");
    assert.equal(f.calls, 2);
    f.context.powerUserSettings.tokenizer = 2;
    await f.service.getApprovedSummaryTokenStats("new saved body");
    assert.equal(f.calls, 3);
});

test("null, failed and unavailable token counters never produce guessed counts", async () => {
    const f = await fixture();
    for (const value of [null, undefined, "", NaN, Infinity, -1]) {
        f.value = value;
        assert.equal((await f.service.getApprovedSummaryTokenStats()).summaryTokens, null);
    }
    f.value = 42;
    assert.equal((await f.service.getApprovedSummaryTokenStats()).summaryTokens, 42);
    f.context.getTokenCountAsync = undefined;
    const result = await f.service.getApprovedSummaryTokenStats();
    assert.equal(result.available, false);
    assert.equal(result.summaryTokens, null);
});
