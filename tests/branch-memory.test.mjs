import test from "node:test";
import assert from "node:assert/strict";
import { commonMemory, importBranch } from "../src/services/branch-memory-service.js";
import { hashMessageRange } from "../src/services/segment-hash-service.js";

const messages = Array.from({ length: 10 }, (_, i) => ({ mes: "msg" + i }));
const parent = { messages, store: {
    cumulativeSummary: "【第1次总结】(楼 1-4)\npast\n\n【第2次总结】(楼 5-10)\nfuture",
    approvedRanges: await Promise.all([[0,3],[4,9]].map(async ([startMes,endMes]) => ({
        startMes, endMes, hashVersion: 2, taskId: "parent", sourceHash: await hashMessageRange(messages.slice(startMes,endMes + 1))
    })))
} };
test("branch gets only completed verified prefix without future text, baseline or authority", async () => {
    const result = await commonMemory(parent, messages.slice(0,4));
    assert.equal(result.approvedRanges.length, 1);
    assert.equal(JSON.stringify(result).includes("future"), false);
    assert.equal(result.approvedRanges[0].taskId, undefined);
    assert.equal(await commonMemory(parent, messages.slice(0,3)), null);
    assert.equal(await commonMemory(parent, [{mes:"fork"}, ...messages.slice(1)]), null);
    const stale = structuredClone(parent);
    stale.store.approvedRanges[0].sourceHash = "bad";
    assert.equal(await commonMemory(stale, messages), null);
});

test("switching during preview never applies a proposal", async () => {
    const ctx = { chat: messages, chatMetadata: { main_chat: "parent" } };
    let switched = false;
    const runtime = { state: () => ({mode:"manual"}), host: { identity: () => ({kind:"character",file:"branch"}),
        context: () => ctx, capable: () => true, saving: () => false, busy: () => false,
        assertCurrent: () => { if (switched) throw Error("changed"); },
        read: async () => { switched = true; return parent; } } };
    await assert.rejects(importBranch(runtime, () => ({}), () => false, () => true), /changed/);
});

test("empty branch import verifies after confirmation and reverts local state on save failure", async () => {
    const ctx = { chat: messages, chatMetadata: { main_chat: "parent" } };
    const store = {};
    const runtime = { state: () => ({mode:"manual"}), host: { identity: () => ({kind:"character",file:"branch"}),
        context: () => ctx, capable: () => true, saving: () => false, busy: () => false,
        assertCurrent: () => {}, read: async target => target.file === "parent" ? parent : {store:{},messages} },
        manual: async fn => { await fn(); throw Error("save"); } };
    const run = () => importBranch(runtime, () => store, () => false, () => true);
    await assert.rejects(run(), /save/);
    assert.equal(store.cumulativeSummary, "");
    runtime.manual = fn => fn();
    assert.equal(await run(), true);
    assert.equal(store.approvedRanges.length, 2);
    await assert.rejects(run(), /stale-tab/);
});

test("native copied summaries stay quarantined after ownership resets until verified", async () => {
    const { detectCopiedMemory } = await import("../src/services/branch-memory-service.js");
    const store = { ...structuredClone(parent.store), automation:{ownerChatKey:"p"} };
    assert.equal(detectCopiedMemory(store,"child","file","branch"),true);
    assert.equal(detectCopiedMemory(store,"child",null,"branch"),false);
    store.branchReviewRequired=true;
    store.automation.ownerChatKey="child";
    assert.equal(detectCopiedMemory(store,"child","file","branch"),true);
    const ctx = { chat: messages.slice(0,4), chatMetadata: { main_chat: "parent" } };
    const runtime = { state: () => ({mode:"manual"}), host: { identity: () => ({kind:"character",file:"branch"}),
        context: () => ctx, capable: () => true, saving: () => false, busy: () => false,
        assertCurrent: () => {}, read: async target => target.file === "parent" ? parent : {store,messages} },
        manual: fn => fn() };
    const run=()=>importBranch(runtime,()=>store,()=>false,()=>true);
    await assert.rejects(run(),/source-changed/);
    assert.equal(store.branchReviewRequired,true);
    ctx.chat=messages;
    assert.equal(await run(),true);
    assert.equal(store.branchReviewRequired,undefined);
});

test("native parent tasks do not lock a fresh branch, while a different child task still blocks writes", async () => {
    const { createAutomationService } = await import("../src/services/automation-service.js");
    const key = file => JSON.stringify(["character", "a.png", file]);
    const target = { kind: "character", owner: "a.png", file: "branch", key: key("branch") };
    const ctx = { chat: messages, chatMetadata: { main_chat: "parent" } };
    const state = { ownerChatKey: key("parent"), mode: "auto-approve", hideAfterApprove: true,
        journal: { taskId: "parent-task", phase: "completed" } };
    const disk = structuredClone({ ...parent.store, automation: state });
    const store = { ...structuredClone(disk), branchReviewRequired: true };
    let saved = 0;
    const host = { identity: () => target, context: () => ctx, capable: () => true, saving: () => false,
        busy: () => false, assertCurrent: () => {}, lock: (_, action) => action(),
        read: async t => t.file === "parent" ? parent : { store: structuredClone(disk), messages } };
    const runtime = createAutomationService({ host, getStore: () => store,
        actions: { saveState: async () => { saved++; } } });
    const run = () => importBranch(runtime, () => store, () => false, () => true);
    disk.automation.ownerChatKey = target.key;
    await assert.rejects(run(), /stale-tab/);
    assert.equal(saved, 0);
    disk.automation.ownerChatKey = key("parent");
    assert.equal(await run(), true);
    assert.equal(saved, 1);
    assert.equal(store.automation.mode, "manual");
    assert.equal(store.automation.hideAfterApprove, false);
    assert.equal(store.automation.journal, null);
    assert.equal(disk.automation.journal.taskId, "parent-task");
});

test("legacy unversioned fingerprints remain verifiable without changing the parent archive", async () => {
    const legacy = structuredClone(parent);
    const first = legacy.store.approvedRanges[0];
    delete first.hashVersion;
    first.sourceHash = await hashMessageRange(messages.slice(0, 4), 1);
    const original = structuredClone(legacy);
    const imported = await commonMemory(legacy, messages.slice(0, 4));
    assert.equal(imported.approvedRanges[0].hashVersion, 1);
    assert.equal(imported.approvedRanges[0].sourceHash, first.sourceHash);
    assert.deepEqual(legacy, original);
    legacy.store.approvedRanges[0].hashVersion = 99;
    assert.equal(await commonMemory(legacy, messages), null);
});
