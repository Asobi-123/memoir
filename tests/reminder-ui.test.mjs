import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createReminderService } from "../src/services/reminder-service.js";
import { summarySnapshot, sameSummary } from "../src/state/automation-store.js";

const source = (await readFile(new URL("../src/ui/reminder-ui.js", import.meta.url), "utf8"))
    .replace(/import[^\n]*\n/g, "");
let sequence = 0;
const tick = () => new Promise(resolve => setTimeout(resolve, 25));

async function fixture({ saved = true, manual = false } = {}) {
    const f = { key: "a", toasts: [], pages: [], busy: false, visible: false, tokens: 100, tokenizer: "one",
        store: { cumulativeSummary: "", approvedRanges: [] },
        settings: { reviewReminderEnabled: true, fusionReminderThreshold: 0 },
        draft: { id: "d1", origin: manual ? "manual" : "automation", sourceHash: "hash",
            range: { startMes: 0, endMes: 19 }, response: { archiveSummary: "safe text" } } };
    const storage = new Map();
    globalThis.localStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
    globalThis.document = {
        hidden: false,
        getElementById: () => ({ open: f.visible }),
        querySelector: selector => selector.includes("workspace") ? { classList: { contains: () => f.visible } } : null,
        createElement: tag => ({ tag, textContent: "", append(...children) { this.children = children; } }),
        addEventListener() {}, removeEventListener() {},
    };
    globalThis.addEventListener = () => {};
    globalThis.removeEventListener = () => {};
    globalThis.toastr = { info: (message, title, options) => {
        const toast = { message, title, options, length: 1, addClass() {},
            find: () => ({ attr() {} }), remove() { this.removed = true; } };
        f.toasts.push(toast); return toast;
    } };
    const runtime = { get busy() { return f.busy; }, host: {
        identity: () => ({ key: f.key }), busy: () => false, saving: () => false,
        context: () => ({ chatMetadata: { extensions: { chat_compactor: f.store } } }),
        read: async () => f.read ? f.read() : ({ store: { ...structuredClone(f.store), automation: { pending: saved ? f.draft : null } } }),
    } };
    globalThis.__reminderFixture = { f, createReminderService, summarySnapshot, sameSummary };
    const prelude = `const {f,createReminderService,summarySnapshot,sameSummary}=globalThis.__reminderFixture;const seq=${++sequence};
const getCurrentUserHandle=()=>"tester";const getSettings=()=>f.settings;
const getCurrentDraft=()=>f.draft;const hasUnsavedSummaryEdits=()=>false;
const openPanelPage=p=>f.pages.push(p);const renderCurrentDraft=()=>{};
const getApprovedSummaryTokenStats=async()=>f.count?f.count():({summaryTokens:f.tokens});
const getSummaryTokenizerKey=()=>f.tokenizer;
const isAutomaticResultUsable=()=>true;const t=(key,values)=>key+JSON.stringify(values||{});\n`;
    f.module = await import(`data:text/javascript;base64,${Buffer.from(prelude + source).toString("base64")}`);
    f.dispose = f.module.mountReminders(runtime);
    return f;
}

test("review reminder waits for durable pending output and navigation never adopts", async () => {
    const f = await fixture({ saved: false });
    try {
        await tick(); assert.equal(f.toasts.length, 0);
        f.read = () => ({ store: { automation: { pending: structuredClone(f.draft) } } });
        f.module.scheduleReminderCheck(); await tick();
        assert.equal(f.toasts.length, 1);
        assert.equal(f.toasts[0].message.children[0].textContent.includes("reminder.review.ready"), true);
        f.toasts[0].options.onclick();
        assert.deepEqual(f.pages, ["workspace"]);
        assert.equal(f.draft.id, "d1");
        await tick(); assert.equal(f.toasts.length, 1);
    } finally { f.dispose(); }
});

test("a pending read completed after switching chats cannot show the old result", async () => {
    const f = await fixture();
    let release;
    f.read = () => new Promise(resolve => { release = resolve; });
    try {
        await tick();
        f.key = "b";
        release({ store: { automation: { pending: f.draft } } });
        await tick();
        assert.equal(f.toasts.length, 0);
    } finally { f.dispose(); }
});

test("visible manual review is acknowledged and does not reappear after closing the panel", async () => {
    const f = await fixture({ manual: true }); f.visible = true;
    try {
        await tick(); assert.equal(f.toasts.length, 0);
        f.visible = false; f.module.scheduleReminderCheck(); await tick();
        assert.equal(f.toasts.length, 0);
    } finally { f.dispose(); }
});

test("a stale reminder click cannot navigate into a different chat", async () => {
    const f = await fixture();
    try {
        await tick(); assert.equal(f.toasts.length, 1);
        f.key = "b"; f.toasts[0].options.onclick();
        assert.deepEqual(f.pages, []);
    } finally { f.dispose(); }
});

test("fusion reminder verifies saved summary and only navigates to the summary page", async () => {
    const f = await fixture(); f.draft = null;
    f.settings.fusionReminderThreshold = 100;
    f.store = { cumulativeSummary: "saved summary", approvedRanges: [{ id: "a" }, { id: "b" }] };
    try {
        await tick(); assert.equal(f.toasts.length, 1);
        f.toasts[0].options.onclick(); await tick();
        assert.deepEqual(f.pages, ["summary"]);
        assert.equal(f.toasts.length, 1);
        assert.equal(f.store.cumulativeSummary, "saved summary");
    } finally { f.dispose(); }
});

test("unsaved summaries and obsolete asynchronous counts cannot cause fusion prompts", async () => {
    const f = await fixture(); f.draft = null;
    f.settings.fusionReminderThreshold = 100;
    f.store = { cumulativeSummary: "not saved", approvedRanges: [{ id: "a" }, { id: "b" }] };
    f.read = () => ({ store: {} });
    try {
        await tick(); assert.equal(f.toasts.length, 0);
        let release;
        f.count = () => new Promise(resolve => { release = resolve; });
        f.module.scheduleReminderCheck(); await tick();
        f.store.cumulativeSummary = "changed during count";
        release({ summaryTokens: 100 }); await tick();
        assert.equal(f.toasts.length, 0);
    } finally { f.dispose(); }
});

test("busy and background pages defer reminders until an idle foreground check", async () => {
    const f = await fixture(); f.busy = true;
    try {
        await tick(); assert.equal(f.toasts.length, 0);
        f.busy = false; document.hidden = true; f.module.scheduleReminderCheck();
        await tick(); assert.equal(f.toasts.length, 0);
        document.hidden = false; f.module.scheduleReminderCheck();
        await tick(); assert.equal(f.toasts.length, 1);
    } finally { f.dispose(); }
});

test("a persisted draft with an automation warning is presented as needing checks", async () => {
    const f = await fixture(); f.store.automation = { reason: "source-changed" };
    try {
        await tick(); assert.equal(f.toasts.length, 1);
        assert.equal(f.toasts[0].message.children[0].textContent.includes("reminder.review.check"), true);
    } finally { f.dispose(); }
});
