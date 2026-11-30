import { test } from "node:test";
import assert from "node:assert/strict";
import { createReminderService } from "../src/services/reminder-service.js";

function storageFixture() {
    const values = new Map();
    return { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), values };
}

test("a review result is announced once across reloads and is isolated by account and chat", async () => {
    const storage = storageFixture();
    const service = () => createReminderService({ storage, storageKey: "account-a" });
    let shown = 0;
    const event = { chatKey: "a", draftId: "d1", show: () => { shown++; return true; } };
    assert.equal(await service().review(event), true);
    assert.equal(await service().review(event), false);
    assert.equal(await service().review({ ...event, chatKey: "b" }), true);
    assert.equal(await createReminderService({ storage, storageKey: "account-b" }).review(event), true);
    assert.equal(shown, 3);
    assert.equal(await service().review({ ...event, draftId: "d2", visible: true }), true);
    assert.equal(shown, 3);
});

test("unavailable presentation does not consume a reminder, unavailable storage falls back to the session", async () => {
    const service = createReminderService({ storageKey: "a", storage: {
        getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); },
    } });
    const event = { chatKey: "a", draftId: "d1" };
    assert.equal(await service.review(event), false);
    assert.equal(await service.review({ ...event, show: () => true }), true);
    assert.equal(await service.review({ ...event, show: () => true }), false);
});

test("missing storage and write-only failures retain session deduplication", async () => {
    for (const storage of [undefined, { getItem: () => null, setItem() { throw new Error("quota"); } }]) {
        const service = createReminderService({ storage, storageKey: "a" });
        const event = { chatKey: "a", draftId: "d1", show: () => true };
        assert.equal(await service.review(event), true);
        assert.equal(await service.review(event), false);
    }
});

test("review metadata is bounded to 100 chats without storing content", async () => {
    const storage = storageFixture();
    const service = createReminderService({ storage, storageKey: "a" });
    for (let i = 0; i < 105; i++) await service.review({ chatKey: `c${i}`, draftId: "d1", visible: true });
    const records = JSON.parse(storage.getItem("a"));
    assert.equal(Object.keys(records).length, 100);
    assert.deepEqual(records.c104.reviewIds, ["d1"]);
    assert.deepEqual(Object.keys(records.c104).sort(), ["reviewIds", "touched"]);
});

test("tabs serialize reminder claims using fresh browser-local storage", async () => {
    const storage = storageFixture();
    let held = false;
    const locks = { request: async (_, __, callback) => {
        if (held) return callback(null);
        held = true;
        try { return await callback({}); } finally { held = false; }
    } };
    const a = createReminderService({ storage, storageKey: "a", locks });
    const b = createReminderService({ storage, storageKey: "a", locks });
    let shown = 0;
    const event = { chatKey: "a", draftId: "d1", show: () => { shown++; return true; } };
    await Promise.all([a.review(event), b.review(event)]);
    assert.equal(shown, 1);
    assert.equal(await b.review(event), false);
});

test("fusion thresholds rearm only below threshold, after fusion, or after a rule change", async () => {
    const storage = storageFixture();
    const service = () => createReminderService({ storage, storageKey: "a" });
    let shown = 0;
    const event = { chatKey: "a", threshold: 100, tokens: 99, rangeCount: 2,
        show: () => { shown++; return true; } };
    assert.equal(await service().fusion(event), false);
    assert.equal(await service().fusion({ ...event, tokens: 100 }), true);
    assert.equal(await service().fusion({ ...event, tokens: 200, rangeCount: 3 }), false);
    assert.equal(shown, 1);
    assert.equal(await service().fusion(event), false);
    assert.equal(await service().fusion({ ...event, tokens: 120 }), true);
    assert.equal(await service().fusion({ ...event, tokens: 120, fusionEpoch: "fused-1" }), true);
    assert.equal(await service().fusion({ ...event, tokens: 120, fusionEpoch: "fused-1" }), false);
    assert.equal(await service().fusion({ ...event, threshold: 110, tokens: 120, fusionEpoch: "fused-1" }), true);
});

test("disabled, invalid and unavailable counts or single blocks do not announce fusion", async () => {
    const service = createReminderService();
    let shown = 0;
    const event = { chatKey: "a", threshold: 100, tokens: 150, rangeCount: 2,
        show: () => { shown++; return true; } };
    for (const threshold of [0, -1, 1.5, NaN, Infinity]) {
        assert.equal(await service.fusion({ ...event, threshold }), false);
    }
    for (const tokens of [null, undefined, NaN, Infinity, -1]) {
        assert.equal(await service.fusion({ ...event, tokens }), false);
    }
    assert.equal(await service.fusion({ ...event, rangeCount: 1 }), false);
    assert.equal(shown, 0);
    assert.equal(await service.fusion(event), true);
    await service.fusion({ ...event, threshold: 0 });
    assert.equal(await service.fusion(event), true);
});
