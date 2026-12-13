import { t } from "../i18n.js";
import { notify } from "../utils.js";
import { getCurrentChatId, getChatMessages } from "../core/context.js";
import { getSettings, isIndependentApiConfigured } from "../state/settings-store.js";
import {
    getLatestActiveDraft,
    listApprovedRanges,
    listDrafts,
} from "../state/chat-segment-store.js";
import {
    getChangedRanges,
    getHiddenRanges,
    getPendingRanges,
    getSummarizedRanges,
} from "../services/range-state-service.js";
import { revalidateChangedRanges } from "../services/range-revalidate-service.js";
import { collectDuplicateGroups } from "../services/health-check-service.js";
import { openDuplicatePanel } from "./duplicate-panel.js";
import { onRefresh } from "./refresh-bus.js";

const CHIP_LIMIT = 6;
const expandedKeys = new Set();

function rangeKey(range) {
    return `${range.start}-${range.end}`;
}

function renderChips(ranges, { danger = false, duplicateKeys = new Set(), key = "" } = {}) {
    if (!ranges || ranges.length === 0) {
        return `<span class="cc-status-floor-value cc-status-floor-empty">(none)</span>`;
    }

    const expanded = expandedKeys.has(key);
    const shown = expanded ? ranges : ranges.slice(0, CHIP_LIMIT);
    const hidden = ranges.length - shown.length;

    const chips = shown
        .map((range) => {
            const label =
                range.start === range.end
                    ? `${range.start}`
                    : `${range.start}-${range.end}`;
            const classes = [
                "cc-status-floor-value",
                "cc-status-floor-range",
                danger ? "cc-status-floor-danger" : "",
                duplicateKeys.has(rangeKey(range)) ? "cc-status-floor-dup" : "",
            ]
                .filter(Boolean)
                .join(" ");
            return `<span class="${classes}">${label}</span>`;
        })
        .join("");

    const toggle = expanded
        ? `<button type="button" class="cc-status-floor-toggle" data-toggle="${key}">${t("status.collapse")}</button>`
        : hidden > 0
          ? `<button type="button" class="cc-status-floor-toggle" data-toggle="${key}">+${hidden} ${t("status.expand")}</button>`
          : "";

    return `<span class="cc-status-floor-values">${chips}${toggle}</span>`;
}

export function refreshStatusPanel() {
    const box = document.getElementById("cc-status-box");
    if (!box) return;

    const settings = getSettings();
    const ranges = listApprovedRanges();
    const drafts = listDrafts();
    const activeDraft = getLatestActiveDraft();
    const approved = ranges.length;
    const changed = ranges.filter((r) => r.changed).length;
    const ready = isIndependentApiConfigured(settings);

    const chatId = getCurrentChatId() || t("status.chatIdNone");
    const msgCount = getChatMessages().length - 1;

    const summarized = getSummarizedRanges();
    const hidden = getHiddenRanges();
    const pending = getPendingRanges();
    const changedFloors = getChangedRanges();
    const duplicates = collectDuplicateGroups();
    const duplicateKeys = new Set(duplicates.map((group) => group.key));

    box.innerHTML = `
      <div class="cc-status-grid">
        <div class="cc-status-section">
          <div class="cc-status-heading">${t("status.chatId")}</div>
          <div class="cc-status-row"><span>${t("status.chatId")}</span><strong>${esc(chatId)}</strong></div>
          <div class="cc-status-row"><span>${t("status.messageCount")}</span><strong>${msgCount}</strong></div>
          <div class="cc-status-row"><span>${t("status.draftCount")}</span><strong>${drafts.length}</strong></div>
          <div class="cc-status-row"><span>${t("status.activeDraft")}</span><strong>${esc(activeDraft ? activeDraft.id.slice(-8) : t("status.activeDraftNone"))}</strong></div>
        </div>
        <div class="cc-status-section">
          <div class="cc-status-heading">${t("status.approvedCount")}</div>
          <div class="cc-status-row"><span>${t("status.approvedCount")}</span><strong>${approved}</strong></div>
          <div class="cc-status-row"><span>${t("status.changedCount")}</span><strong>${changed}</strong></div>
          <div class="cc-status-row"><span>${t("status.autoInject")}</span><strong class="${settings.autoInjectApproved ? "cc-status-on" : ""}">${settings.autoInjectApproved ? t("status.on") : t("status.off")}</strong></div>
        </div>
        <div class="cc-status-section">
          <div class="cc-status-heading">${t("status.providerMode")}</div>
          <div class="cc-status-row"><span>${t("status.providerMode")}</span><strong>${settings.summaryGenerationMode}</strong></div>
          <div class="cc-status-row"><span>${t("status.independentReady")}</span><strong class="${ready ? "cc-status-on" : ""}">${ready ? t("status.yes") : t("status.no")}</strong></div>
          <div class="cc-status-row"><span>${t("status.promptProfile")}</span><strong>${esc(settings.promptProfileId)}</strong></div>
          <div class="cc-status-row"><span>${t("status.stylePatch")}</span><strong>${esc(settings.stylePatchId)}</strong></div>
          <div class="cc-status-row"><span>${t("status.contentCompatibilityPatch")}</span><strong class="${settings.contentCompatibilityPatchEnabled ? "cc-status-on" : ""}">${settings.contentCompatibilityPatchEnabled ? t("status.on") : t("status.off")}</strong></div>
        </div>
      </div>
      <div class="cc-status-floors">
        ${floorStatusItem(t("status.summarizedFloors"), summarized, {
            key: "summarized",
            duplicateKeys,
            action:
                duplicates.length > 0
                    ? `<button type="button" id="cc-status-duplicate" class="cc-status-floor-btn">${esc(t("status.handleDuplicate", { count: duplicates.length }))}</button>`
                    : "",
        })}
        ${floorStatusItem(t("status.hiddenFloors"), hidden, { key: "hidden" })}
        ${floorStatusItem(t("status.pendingFloors"), pending, { key: "pending" })}
        ${floorStatusItem(t("status.changedFloors"), changedFloors, {
            key: "changed",
            danger: changedFloors.length > 0,
            action:
                changedFloors.length > 0
                    ? `<button type="button" id="cc-status-revalidate" class="cc-status-floor-btn" title="${esc(t("status.revalidateHint"))}">${esc(t("status.revalidate"))}</button>`
                    : "",
        })}
      </div>`;

    box.querySelectorAll("[data-toggle]").forEach((button) => {
        button.addEventListener("click", () => {
            const key = button.dataset.toggle;
            if (expandedKeys.has(key)) expandedKeys.delete(key);
            else expandedKeys.add(key);
            refreshStatusPanel();
        });
    });

    bindRevalidateButton(box);
    box.querySelector("#cc-status-duplicate")?.addEventListener("click", () => {
        openDuplicatePanel();
    });
}

function bindRevalidateButton(box) {
    const button = box.querySelector("#cc-status-revalidate");
    if (!button) return;

    button.addEventListener("click", async () => {
        if (button.dataset.busy === "1") return;
        button.dataset.busy = "1";
        button.disabled = true;
        const label = button.textContent;
        button.textContent = t("status.revalidateRunning");

        try {
            const result = await revalidateChangedRanges();
            if (result.aborted || result.failed > 0) {
                notify("warning", t("status.revalidatePartial", {
                    count: result.updated,
                    failed: result.failed,
                }));
            } else if (result.total === 0) {
                notify("success", t("status.revalidateNone"));
            } else {
                notify("success", t("status.revalidateDone", {
                    count: result.updated,
                }));
            }
        } catch (error) {
            notify("error", String(error?.message || error));
        } finally {
            button.dataset.busy = "";
            button.disabled = false;
            button.textContent = label;
            refreshStatusPanel();
        }
    });
}

function floorStatusItem(label, ranges, options = {}) {
    const { action = "" } = options;
    return `<div class="cc-status-floor-item"><span class="cc-status-floor-label">${esc(label)}</span>${renderChips(ranges, options)}${action}</div>`;
}

function esc(s) {
    return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

onRefresh(refreshStatusPanel);