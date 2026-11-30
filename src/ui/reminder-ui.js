import { getCurrentUserHandle } from "/scripts/user.js";
import { t } from "../i18n.js";
import { getSettings } from "../state/settings-store.js";
import { getCurrentDraft } from "../services/approval-service.js";
import { isAutomaticResultUsable } from "../services/automation-policy.js";
import { createReminderService } from "../services/reminder-service.js";
import { getApprovedSummaryTokenStats, getSummaryTokenizerKey } from "../services/summary-token-service.js";
import { summarySnapshot, sameSummary } from "../state/automation-store.js";
import { hasUnsavedSummaryEdits } from "./segments-panel.js";
import { openPanelPage } from "./panel.js";
import { renderCurrentDraft } from "./draft-panel.js";

let check = () => {};
export function scheduleReminderCheck() { check(); }

export function mountReminders(runtime) {
    let storage;
    try { storage = globalThis.localStorage; } catch (_) {}
    const service = createReminderService({ storage, storageKey: `memoir:reminders:${getCurrentUserHandle()}` });
    let timer, active, checking = false, again = false, disposed = false, verifiedDraft = "", verifiedSummary = "";

    const workspaceVisible = () => document.getElementById("cc-overlay")?.open &&
        document.querySelector('.cc-page[data-cc-page="workspace"]')?.classList.contains("active");
    const busy = () => document.hidden || runtime.busy || runtime.host.busy() || runtime.host.saving?.() ||
        hasUnsavedSummaryEdits() || !!document.querySelector(".cc-fs-overlay, .cc-help-overlay");
    const blocked = () => busy() || document.getElementById("cc-overlay")?.open;
    const clear = () => { active?.toast?.remove(); active = null; };
    const store = () => runtime.host.context().chatMetadata?.extensions?.chat_compactor || {};
    const fusionEpoch = () => (store().approvedRanges || []).filter(r => typeof r.id === "string" && r.id.startsWith("range_fused_"))
        .map(r => r.id).join("|");

    function present(event, text, page) {
        if (active || blocked() || runtime.host.identity()?.key !== event.chatKey || !globalThis.toastr?.info) return false;
        const message = document.createElement("div");
        const body = document.createElement("p"); body.textContent = text;
        const button = document.createElement("button");
        button.type = "button"; button.className = "cc-reminder-view"; button.textContent = t("reminder.view");
        message.append(body, button);
        const toast = globalThis.toastr.info(message, t("extensionName"), {
            timeOut: 0, extendedTimeOut: 0, closeButton: true, tapToDismiss: false,
            preventDuplicates: false, escapeHtml: false,
            onclick: () => {
                if (runtime.host.identity()?.key === event.chatKey && !blocked() &&
                    (event.type === "review" ? getCurrentDraft()?.id === event.id : getSettings().fusionReminderThreshold > 0)) {
                    openPanelPage(page);
                    if (page === "workspace") renderCurrentDraft();
                }
                clear(); schedule();
            },
            onHidden: () => { if (active?.toast === toast) active = null; schedule(); },
        });
        if (!toast?.length) return false;
        toast.addClass("cc-reminder-toast");
        toast.find(".toast-close-button").attr("aria-label", t("reminder.close"));
        active = { ...event, toast };
        return true;
    }

    async function evaluate() {
        if (disposed) return;
        if (checking) { again = true; return; }
        checking = true;
        try {
            const chatKey = runtime.host.identity()?.key;
            const draft = getCurrentDraft();
            const settings = getSettings();
            if (active && (active.chatKey !== chatKey || blocked() ||
                (active.type === "review" && (!settings.reviewReminderEnabled || active.id !== draft?.id || workspaceVisible())) ||
                (active.type === "fusion" && ((settings.reviewReminderEnabled && draft) || active.threshold !== settings.fusionReminderThreshold ||
                    active.text !== store().cumulativeSummary)))) clear();
            if (!chatKey || document.hidden) return;
            if (busy()) { schedule(500); return; }
            if (active) return;
            if (settings.reviewReminderEnabled && draft) {
                if (draft.origin === "automation") {
                    const key = `${chatKey}:${draft.id}:${draft.sourceHash}`;
                    if (verifiedDraft !== key) {
                        const saved = await runtime.host.read(runtime.host.identity());
                        if (saved.store.automation?.pending?.id !== draft.id ||
                            saved.store.automation.pending.response?.archiveSummary !== draft.response?.archiveSummary) return;
                        verifiedDraft = key;
                    }
                }
                if (disposed || runtime.host.identity()?.key !== chatKey || getCurrentDraft()?.id !== draft.id ||
                    !getSettings().reviewReminderEnabled || busy()) return;
                await service.review({ chatKey, draftId: draft.id, visible: workspaceVisible(),
                    show: () => {
                        if (getCurrentDraft()?.id !== draft.id || !getSettings().reviewReminderEnabled) return false;
                        const needsCheck = !isAutomaticResultUsable(draft) ||
                            (draft.origin === "automation" && store().automation?.reason);
                        const key = needsCheck ? "reminder.review.check" : "reminder.review.ready";
                        return present({ chatKey, type: "review", id: draft.id }, t(key, {
                            start: draft.range.startMes + 1, end: draft.range.endMes + 1,
                        }), "workspace");
                    } });
            }
            if (!active) await evaluateFusion(chatKey);
        } catch (_) { /* Reminders must never fail a summary operation. */ }
        finally { checking = false; if (again) { again = false; schedule(); } }
    }

    async function evaluateFusion(chatKey) {
        const threshold = getSettings().fusionReminderThreshold;
        const text = store().cumulativeSummary || "";
        const epoch = fusionEpoch();
        const event = { chatKey, threshold, fusionEpoch: epoch, rangeCount: store().approvedRanges?.length || 0 };
        if (!threshold) { await service.fusion({ ...event, tokens: null }); return; }
        const tokenizer = getSummaryTokenizerKey();
        const signature = JSON.stringify([chatKey, summarySnapshot(store())]);
        const current = () => !disposed && runtime.host.identity()?.key === chatKey && !busy() &&
            getSettings().fusionReminderThreshold === threshold && tokenizer === getSummaryTokenizerKey() &&
            signature === JSON.stringify([chatKey, summarySnapshot(store())]);
        const stats = await getApprovedSummaryTokenStats(text);
        if (!current() || !Number.isFinite(stats.summaryTokens)) return;
        if (verifiedSummary !== signature) {
            const saved = await runtime.host.read(runtime.host.identity());
            if (!current() || !sameSummary(saved.store, summarySnapshot(store()))) return;
            verifiedSummary = signature;
        }
        await service.fusion({ ...event, tokens: stats.summaryTokens,
            show: () => current() && present({ ...event, type: "fusion", text }, t("reminder.fusion.ready", {
                tokens: new Intl.NumberFormat().format(stats.summaryTokens), threshold: new Intl.NumberFormat().format(threshold),
            }), "summary") });
    }

    function schedule(delay = 0) {
        if (disposed) return;
        clearTimeout(timer);
        timer = setTimeout(() => void evaluate(), delay);
    }
    const interaction = event => {
        if (event.target?.closest?.("#cc-overlay, #cc-trigger")) schedule();
    };
    const changed = () => schedule();
    document.addEventListener("click", interaction);
    document.addEventListener("change", changed);
    document.addEventListener("visibilitychange", changed);
    globalThis.addEventListener("focus", changed);
    globalThis.addEventListener("storage", changed);
    check = changed;
    schedule();
    return () => {
        disposed = true; clearTimeout(timer); clear(); check = () => {};
        document.removeEventListener("click", interaction);
        document.removeEventListener("change", changed);
        document.removeEventListener("visibilitychange", changed);
        globalThis.removeEventListener("focus", changed);
        globalThis.removeEventListener("storage", changed);
    };
}
