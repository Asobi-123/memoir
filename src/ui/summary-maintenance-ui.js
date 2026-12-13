import { IGNORE_SYMBOL } from "/scripts/constants.js";
import { t, translateOperationError } from "../i18n.js";
import { notify } from "../utils.js";
import { getCurrentChatKey, ensureChatStore, getChatMessages } from "../core/context.js";
import { summarySnapshot, sameSummary } from "../state/automation-store.js";
import { sourceSignature, automationError } from "../services/automation-host-adapter.js";
import { getAutomationRuntime } from "../services/automation-service.js";
import { commitMaintenance, verifyRanges, readBlocks, planChange } from "../services/summary-maintenance.js";
import { getCurrentDraft } from "../services/approval-service.js";

function button(parent, label, action) {
    const node = document.createElement("button");
    node.type = "button";
    node.textContent = label;
    node.className = "cc-btn cc-btn-sm";
    node.addEventListener("click", async () => {
        node.disabled = true;
        try { await action(); }
        catch (error) { notify("warning", translateOperationError(error)); }
        finally { node.disabled = false; }
    });
    parent.append(node);
}

export function bindMaintenance(root, textarea, refresh) {
    const panel = root.querySelector(".cc-maintenance");
    const results = document.createElement("div");
    results.className = "cc-hint";
    const key = getCurrentChatKey();
    textarea.addEventListener("input", () => results.replaceChildren());
    button(panel, t("maint.check"), async () => {
        results.replaceChildren();
        const runtime = getAutomationRuntime();
        if (key !== getCurrentChatKey() || !runtime) throw automationError("chat-changed");
        const target = runtime.host.identity();
        const store = ensureChatStore();
        const before = summarySnapshot(store);
        const signature = sourceSignature(getChatMessages());
        const unchanged = () => root.isConnected && textarea.isConnected && key === getCurrentChatKey() &&
            store === ensureChatStore() && sourceSignature(getChatMessages()) === signature;
        const checks = await verifyRanges(before.approvedRanges, getChatMessages(), () => {
            if (key !== getCurrentChatKey() || !textarea.isConnected) throw automationError("chat-changed");
        });
        if (!unchanged() || !sameSummary(store, before)) throw automationError("stale-tab");
        results.textContent = checks.map((result, i) => `#${i + 1} ${t("maint." + result)}`).join(" · ") || t("maint.none");
        const blocks = readBlocks(before.cumulativeSummary, before.approvedRanges);
        if (store.branchReviewRequired || !blocks || !target || checks.some(x => x !== "match") || before.approvedRanges.some(r => r.changed) ||
            textarea.value !== before.cumulativeSummary || getCurrentDraft() || store.automation?.mode !== "manual") {
            if (checks.length) results.append(" · " + t("maint.readonly"));
            return;
        }
        async function apply(remove) {
            const safe = () => unchanged() && !getCurrentDraft() && textarea.value === before.cumulativeSummary &&
                !document.querySelector(".cc-fs-overlay");
            if (!safe()) throw automationError("stale-tab");
            const after = planChange(before, getChatMessages(), checks, remove, IGNORE_SYMBOL);
            if (!after) return;
            const description = remove === null
                ? blocks.filter(b => b.original !== b.expected).map(b => b.original + " → " + b.expected).join("\n")
                : blocks[remove].original + "\n" + blocks[remove].body.slice(0, 500);
            if (!globalThis.confirm(t("maint.confirm") + "\n\n" + description)) return;
            const link = document.createElement("a");
            link.href = URL.createObjectURL(new Blob([JSON.stringify(before)], { type: "application/json" }));
            link.download = "memoir-backup-" + Date.now() + ".json";
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 30000);
            await commitMaintenance(runtime, store, target, before, after, safe);
            await refresh();
        }
        const actions = document.createElement("div");
        actions.className = "cc-actions";
        results.append(actions);
        if (blocks.some(b => b.original !== b.expected)) {
            button(actions, t("maint.repair"), () => apply(null));
        } else if (blocks.length > 1) {
            const choice = document.createElement("select");
            choice.className = "cc-input";
            choice.setAttribute("aria-label", t("maint.remove"));
            blocks.forEach((b, i) => choice.add(new Option(b.original, String(i))));
            actions.append(choice);
            button(actions, t("maint.remove"), () => apply(Number(choice.value)));
        }
    });
    panel.append(results);
}
