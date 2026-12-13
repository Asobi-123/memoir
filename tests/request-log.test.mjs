import test from "node:test";
import assert from "node:assert/strict";
import { createRequestLog } from "../src/services/request-log-service.js";

test("diagnostics require opt-in and never retain payload or provider errors", async () => {
    const log = createRequestLog();
    let rows;
    log.configure(false, data => { rows = data; });
    await log.track(() => "secret");
    assert.deepEqual(rows, []);
    log.configure(true, data => { rows = data; });
    for (let i = 0; i < 10; i++) await log.track(() => "secret");
    await assert.rejects(log.track(() => { throw Error("secret"); }, true));
    assert.equal(rows.length, 8);
    assert.equal(rows[0].ok, false);
    assert.equal(JSON.stringify(rows).includes("secret"), false);
    const pending = log.track(async () => "secret");
    log.clear();
    await pending;
    assert.deepEqual(rows, []);
});
