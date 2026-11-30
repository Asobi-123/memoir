import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./automation-fixture.mjs";
import { createAutomationService } from "../src/services/automation-service.js";
import { summarySnapshot } from "../src/state/automation-store.js";

function service(f) {
    return createAutomationService({ host: f.host, getStore: () => f.store, getSettings: () => f.settings,
        processRange: f.actions.processRange, actions: f.actions });
}
test("full automatic chain persists once; subsequent triggers do not summarize covered history", async () => {
    const f = await fixture();
    const runtime = service(f);
    await runtime.run();
    assert.equal(f.state.status, "completed");
    assert.equal(f.state.paused, false);
    assert.equal(f.disk().store.approvedRanges.length, 1);
    await runtime.run();
    assert.equal(f.store.approvedRanges.length, 1);
    assert.equal(f.state.reason, "");
});
test("automatic draft persists across reload without adoption or hiding", async () => {
    const f = await fixture(); f.state.mode = "draft";
    // Persist the user-selected mode before evaluating the background task.
    await f.actions.saveState({ key: "a" });
    await service(f).run();
    assert.equal(f.disk().store.automation.pending.response.archiveSummary, "The team arrived.");
    assert.equal(f.store.approvedRanges, undefined);
    assert.equal(f.chat.some(m => m.is_system), false);
});
test("local fallback requires manual review in automatic adoption mode", async () => {
    let f;
    f = await fixture({ generate: async () => ({ ...f.draft, providerInfo: { localFallbackUsed: true } }) });
    await service(f).run();
    assert.equal(f.state.reason, "result-needs-review");
    assert.equal(f.disk().store.automation.pending.providerInfo.localFallbackUsed, true);
    assert.equal(f.store.approvedRanges, undefined);
});
test("visibility changed while generating blocks adoption", async () => {
    let f;
    f = await fixture({ generate: async () => { await f.host.hide({ key: "a" }, [0], true); return f.draft; } });
    await service(f).run();
    assert.equal(f.state.reason, "hidden-source");
    assert.equal(f.store.approvedRanges, undefined);
});
test("injection failure keeps saved summary but does not hide originals", async () => {
    const f = await fixture({ canInject: () => ({ ready: false, reason: "injection-disabled" }) });
    f.state.hideAfterApprove = true; await f.actions.saveState({ key: "a" });
    await service(f).run();
    assert.equal(f.store.approvedRanges.length, 1);
    assert.equal(f.chat.some(m => m.is_system), false);
    assert.equal(f.state.reason, "injection-disabled");
});
test("unconfirmed initial save can be reconciled back to a reviewable draft", async () => {
    const f = await fixture();
    f.failSave(true);
    await assert.rejects(f.actions.commit({ key: "a" }, f.draft, summarySnapshot(f.store)));
    f.failSave(false);
    await f.actions.recover({ key: "a" });
    assert.equal(f.store.cumulativeSummary, "");
    assert.equal(f.state.pending.id, "task-1");
    assert.equal(f.state.paused, true);
});

test("two tabs cannot run the same request and stale tab cannot overwrite adoption", async () => {
    let release, entered;
    const barrier = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { entered = resolve; });
    let calls = 0, f;
    f = await fixture({ generate: async () => { calls++; entered(); await barrier; return f.draft; } });
    let locked = false;
    f.host.lock = async (_, action) => {
        if (locked) throw Object.assign(new Error("another-tab"), { code: "another-tab" });
        locked = true;
        try { return await action(); } finally { locked = false; }
    };
    const staleStore = structuredClone(f.store);
    const stale = createAutomationService({ host: f.host, getStore: () => staleStore, getSettings: () => f.settings,
        processRange: async () => { calls++; } });
    const first = service(f).run(); await started;
    await stale.run(); assert.equal(stale.state().reason, "another-tab");
    release(); await first;
    stale.state().paused = false; await stale.run();
    assert.equal(stale.state().reason, "stale-tab");
    assert.equal(calls, 1);
    assert.equal(f.disk().store.approvedRanges.length, 1);
});

test("a failed final undo save remains recoverable and does not re-hide originals", async () => {
    const f = await fixture(); f.state.hideAfterApprove = true;
    const journal = await f.actions.commit({ key: "a" }, f.draft, summarySnapshot(f.store));
    await f.actions.finish({ key: "a" }, journal);
    const save = f.host.save;
    f.host.save = async (...args) => {
        if (f.state.journal.phase === "undone") throw Object.assign(new Error("save-unconfirmed"), { code: "save-unconfirmed" });
        return save(...args);
    };
    await assert.rejects(f.actions.undo({ key: "a" }));
    assert.equal(journal.phase, "originals-restored");
    assert.equal(f.chat.some(m => m.is_system), false);
    f.host.save = save;
    await f.actions.recover({ key: "a" });
    assert.equal(journal.phase, "undone");
    assert.equal(f.disk().store.cumulativeSummary, "");
});

test("a failed final adoption save preserves a nonterminal recovery journal", async () => {
    const f = await fixture();
    const journal = await f.actions.commit({ key: "a" }, f.draft, summarySnapshot(f.store));
    const save = f.host.save;
    f.host.save = async (...args) => {
        if (journal.phase === "completed") throw Object.assign(new Error("read-failed"), { code: "read-failed" });
        return save(...args);
    };
    await assert.rejects(f.actions.finish({ key: "a" }, journal));
    assert.equal(journal.phase, "saved");
    f.host.save = save;
    await f.actions.recover({ key: "a" });
    assert.equal(f.store.approvedRanges.length, 1);
    assert.equal(journal.phase, "completed");
});

test("changed archived source is checked even before the UI stale flag updates", async () => {
    let calls = 0;
    const f = await fixture({ generate: async () => { calls++; throw new Error("must not run"); } });
    const journal = await f.actions.commit({ key: "a" }, f.draft, summarySnapshot(f.store));
    await f.actions.finish({ key: "a" }, journal);
    f.chat[0].mes = "changed historical fact";
    f.chat.push(...Array.from({ length: 20 }, () => ({ name: "A", mes: "new tail" })));
    await f.host.save({ key: "a" }, () => true);
    await service(f).run();
    assert.equal(calls, 0);
    assert.equal(f.state.reason, "source-changed");
    assert.equal(f.disk().store.automation.paused, true);
});

test("saved configuration changes during generation retain result for human review", async () => {
    let f;
    f = await fixture({ generate: async () => { f.settings.independentApiConfig.model = "different"; return f.draft; } });
    await service(f).run();
    assert.equal(f.state.reason, "settings-changed");
    assert.equal(f.state.pending.id, "task-1");
    assert.equal(f.store.approvedRanges, undefined);
});

test("an incomplete batch waits without comparing an unsaved reply to disk", async () => {
    const f = await fixture();
    f.chat.splice(5);
    let reads = 0;
    f.host.read = async () => { reads++; return { store: {}, messages: [] }; };
    await service(f).run();
    assert.equal(f.state.paused, false);
    assert.equal(f.state.status, "waiting");
    assert.equal(reads, 0);
});

for (const delay of [350, 1000, 3000]) {
    test(`native save pending for ${delay}ms does not pause or duplicate generation`, async () => {
        let f, calls = 0, saving = true;
        f = await fixture({ generate: async () => { calls++; return structuredClone(f.draft); } });
        f.host.saving = () => saving;
        const read = f.host.read;
        f.host.read = async target => {
            const saved = await read(target);
            if (saving) saved.messages.pop();
            return saved;
        };
        const timer = setTimeout(() => { saving = false; }, delay);
        try {
            await service(f).run();
            assert.equal(f.state.paused, false);
            assert.equal(f.state.status, "completed");
            assert.equal(calls, 1);
            assert.equal(f.disk().store.approvedRanges.length, 1);
        } finally { clearTimeout(timer); }
    });
}

test("a genuine saved conflict still pauses without saving or generating", async () => {
    let calls = 0;
    const f = await fixture({ generate: async () => { calls++; throw new Error("must not generate"); } });
    const read = f.host.read;
    f.host.read = async target => {
        const saved = await read(target);
        saved.messages[0].mes = "a different page edited this message";
        return saved;
    };
    await service(f).run();
    assert.equal(f.state.reason, "stale-tab");
    assert.equal(f.state.paused, true);
    assert.equal(calls, 0);
    assert.deepEqual(f.events, []);
});

test("a native save that starts during readback is rechecked before generation", async () => {
    const f = await fixture();
    let saving = false, reads = 0;
    f.host.saving = () => saving;
    const read = f.host.read;
    f.host.read = async target => {
        const saved = await read(target);
        if (++reads === 1) {
            saved.messages.pop();
            saving = true;
            setTimeout(() => { saving = false; }, 150);
        }
        return saved;
    };
    await service(f).run();
    assert.equal(f.state.status, "completed");
    assert.equal(f.state.paused, false);
    assert.equal(f.store.approvedRanges.length, 1);
});

test("a stalled native save returns to waiting within its budget without writes", async () => {
    const f = await fixture();
    f.host.saving = () => true;
    let reads = 0;
    f.host.read = async () => { reads++; throw new Error("must not read while saving"); };
    await service(f).run();
    assert.equal(f.state.status, "waiting");
    assert.equal(f.state.paused, false);
    assert.equal(reads, 0);
    assert.deepEqual(f.events, []);
});

test("normal chat cancellation before a result allows the next complete reply", async () => {
    let f, entered, release, calls = 0;
    const started = new Promise(resolve => { entered = resolve; });
    const barrier = new Promise(resolve => { release = resolve; });
    f = await fixture({ generate: async ({ signal }) => {
        calls++;
        if (calls === 1) { entered(); await barrier; signal.throwIfAborted(); }
        return structuredClone(f.draft);
    } });
    const runtime = service(f);
    const running = runtime.run();
    await started;
    runtime.cancel(); // MESSAGE_SENT / GENERATION_STARTED
    release();
    await running;
    assert.equal(f.state.paused, false);
    assert.equal(f.state.status, "waiting");
    assert.equal(f.state.reason, "");
    assert.equal(f.store.approvedRanges, undefined);
    await runtime.run();
    assert.equal(f.state.status, "completed");
    assert.equal(f.disk().store.approvedRanges.length, 1);
    assert.equal(calls, 2);
});

test("an explicit user pause survives cancellation of an in-flight request", async () => {
    let f, entered, release;
    const started = new Promise(resolve => { entered = resolve; });
    const barrier = new Promise(resolve => { release = resolve; });
    f = await fixture({ generate: async ({ signal }) => { entered(); await barrier; signal.throwIfAborted(); } });
    const runtime = service(f);
    const running = runtime.run();
    await started;
    Object.assign(f.state, { paused: true, reason: "user-paused", status: "paused" });
    runtime.cancel(); release(); await running;
    assert.equal(f.state.paused, true);
    assert.equal(f.state.reason, "user-paused");
    assert.equal(f.state.status, "paused");
});

test("changing reminder preferences during generation does not interrupt adoption", async () => {
    let f;
    f = await fixture({ generate: async () => {
        f.settings.reviewReminderEnabled = false;
        f.settings.fusionReminderThreshold = 1234;
        return structuredClone(f.draft);
    } });
    await service(f).run();
    assert.equal(f.state.paused, false);
    assert.equal(f.state.status, "completed");
    assert.equal(f.store.approvedRanges.length, 1);
});

test("cancelling during adoption leaves a recoverable transaction, never repeats adoption", async () => {
    const f = await fixture();
    f.state.hideAfterApprove = true;
    await f.actions.saveState(f.host.identity());
    const runtime = service(f);
    const save = f.host.save;
    f.host.save = async (...args) => {
        const result = await save(...args);
        if (f.state.journal?.phase === "committing") runtime.cancel();
        return result;
    };
    await runtime.run();
    assert.equal(f.state.paused, true);
    assert.equal(f.state.reason, "cancelled");
    assert.equal(f.store.approvedRanges.length, 1);
    assert.equal(f.chat.some(m => m.is_system), false);
    assert.equal(f.state.journal.phase, "saved");
    await runtime.run();
    assert.equal(f.store.approvedRanges.length, 1);
});
