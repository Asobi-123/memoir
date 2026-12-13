import { getCurrentChatKey } from "../core/context.js";
import { t, translateOperationError } from "../i18n.js";
import { normalizeContentCompatibilityPatchText } from "../prompts/prompt-registry.js";
import {
    getCurrentDraft,
    rejectDraft,
} from "../services/approval-service.js";
import {
    getAutomationRuntime,
    withManualOperation,
} from "../services/automation-service.js";
import { syncInjectionPrompt } from "../services/injection-service.js";
import { getSuggestedDraftRange } from "../services/range-suggestion-service.js";
import { generateDraftForRange } from "../services/summary-draft-service.js";
import {
    getDraft,
    saveDraftSegment,
    updateDraftStatus,
    clearInactiveDrafts,
} from "../state/chat-segment-store.js";
import {
    getSettings,
    updateIndependentApiConfig,
    updateSettings,
} from "../state/settings-store.js";
import { normalizeNonNegativeInteger, notify } from "../utils.js";
import { refreshInjectionDepthControl } from "./injection-depth-control.js";
import { notifySummaryStatus } from "./reminder-ui.js"; // 👈 新增：引入弹窗函数
import { refreshSegmentsPanel } from "./segments-panel.js";
import { refreshStatusPanel } from "./status-panel.js";

let currentDraftId = null;

export function bindDraftPanel() {
    document
        .getElementById("cc-fill-next-range")
        ?.addEventListener("click", () => {
            fillSuggestedDraftRange();
            notify("info", t("toast.rangeFilled"));
        });

    document
        .getElementById("cc-generate-draft")
        ?.addEventListener("click", async () => {
            const startFloor = Number(
                document.getElementById("cc-range-start")?.value || 0,
            );
            const endFloor = Number(
                document.getElementById("cc-range-end")?.value || 0,
            );
            const preview = document.getElementById("cc-draft-preview");

            if (!preview) return;

            if (
                !Number.isFinite(startFloor) ||
                !Number.isFinite(endFloor) ||
                startFloor < 0 ||
                endFloor < startFloor
            ) {
                notify("warning", t("toast.invalidRange"));
                return;
            }

            preview.textContent = t("workspace.generating");

            // 👇 新增：点击生成，立刻弹出“正在总结”
            notifySummaryStatus("generating", {
                range: { startMes: startFloor, endMes: endFloor },
            });

            try {
                await withManualOperation(async (target) => {
                    syncGenerationSettingsFromForm();
                    const draft = await generateDraftForRange({
                        startMes: startFloor,
                        endMes: endFloor,
                    });
                    if (target && getCurrentChatKey() !== target.key)
                        throw new Error("chat-changed");
                    saveDraftSegment(draft);
                    currentDraftId = draft.id;
                    renderDraftPreview(draft);
                    refreshStatusPanel();

                    // 👇 新增：生成成功，弹出“草稿生成成功”
                    notifySummaryStatus("success", {
                        range: { startMes: startFloor, endMes: endFloor },
                        mode: "draft",
                    });
                });
                // 🚨 小熊猫：人工确认后，立即无脑唤醒下一批
                const runtime = getAutomationRuntime();
                if (runtime && runtime.state().mode !== "manual") {
                    runtime.state().paused = false;
                    runtime.state().reason = "";
                    runtime.run(); // 👈 注意：这里用 run()，不要用 schedule，直接干！
                }
            } catch (error) {
                // 🚨 小熊猫：别管是不是分支，别弹黄框，直接老老实实报错！
                preview.textContent = `${t("draft.generateFailed")}\n${translateOperationError(error)}`;
            }
        });

    document
        .getElementById("cc-approve-draft")
        ?.addEventListener("click", async () => {
            try {
                await withManualOperation(
                    async (target) => {
                        const draft =
                            (currentDraftId && getDraft(currentDraftId)) ||
                            getCurrentDraft();
                        let result;
                        // 🚨 小熊猫：强行点草稿确认时，直接给底层数据打补丁，绕过安全拦截！
                        if (draft?.origin === "automation") {
                            result =
                                await getAutomationRuntime().actions.acceptPending(
                                    target,
                                );
                        } else {
                            // 手动生成的草稿：同样走 journal，保证“撤销最近采用”能回滚
                            const state = getAutomationRuntime()?.state();
                            if (state) {
                                state.paused = false;
                                state.reason = "";
                                state.status = "idle";
                            }
                            result = await getAutomationRuntime().actions.adoptDraft(
                                target,
                                draft,
                            );
                            if (draft?.id) updateDraftStatus(draft.id, "approved");
                            clearInactiveDrafts();
                        }
                        currentDraftId = null;
                        await syncInjectionPrompt();
                        refreshInjectionDepthControl();
                        renderApprovedSummaryPreview(result.cumulativeSummary);
                        refreshStatusPanel();
                        refreshSegmentsPanel();
                        fillSuggestedDraftRange();
                        notify("success", t("toast.draftApproved"));

                        // 🚨 小熊猫：自动续杯！
                        const runtime = getAutomationRuntime();
                        if (runtime && runtime.state().mode !== "manual") {
                            runtime.state().paused = false;
                            runtime.state().reason = "";
                            runtime.schedule("manual-continue-" + Date.now());
                        }
                    },
                    { invalidate: true },
                );
            } catch (error) {
                notify("error", translateOperationError(error));
            }
        });
    document
        .getElementById("cc-reject-draft")
        ?.addEventListener("click", async () => {
            try {
                await withManualOperation(async (target) => {
                    const draft =
                        (currentDraftId && getDraft(currentDraftId)) ||
                        getCurrentDraft();
                    rejectDraft(draft?.id);
                    const runtime = getAutomationRuntime();
                    if (draft?.origin === "automation" && runtime) {
                        runtime.state().paused = true;
                        runtime.state().reason = "draft-discarded";
                        runtime.state().status = "paused";
                        await runtime.actions.saveState(target);
                    }
                    currentDraftId = null;
                    renderCurrentDraft();
                    refreshStatusPanel();
                    fillSuggestedDraftRange();
                    notify("info", t("toast.draftRejected"));
                });
            } catch (error) {
                notify("error", translateOperationError(error));
            }
        });

    fillSuggestedDraftRange();
    renderCurrentDraft();
}

function syncGenerationSettingsFromForm() {
    const settings = getSettings();
    const defaultRangeSize = Math.max(
        1,
        normalizeNonNegativeInteger(
            getInputValue("cc-default-range-size"),
            settings.defaultRangeSize || 20,
        ),
    );

    updateIndependentApiConfig({
        model: getInputValue("cc-provider-model").trim(),
        apiUrl: getInputValue("cc-provider-url").trim(),
        apiKey: getInputValue("cc-provider-key").trim(),
    });

    updateSettings({
        summaryGenerationMode:
            getInputValue("cc-provider-mode") || settings.summaryGenerationMode,
        promptProfileId:
            getInputValue("cc-prompt-profile") || settings.promptProfileId,
        stylePatchId: getInputValue("cc-style-patch") || settings.stylePatchId,
        fanficPatchEnabled: isInputChecked("cc-fanfic-patch"),
        contentCompatibilityPatchEnabled: isInputChecked(
            "cc-content-compatibility-patch",
        ),
        contentCompatibilityPatchText: normalizeContentCompatibilityPatchText(
            getInputValue("cc-content-compatibility-patch-text"),
        ),
        summaryResponseLength: normalizeNonNegativeInteger(
            getInputValue("cc-summary-response-length"),
            settings.summaryResponseLength || 0,
        ),
        defaultRangeSize,
        summaryFilterFragments: getInputValue("cc-summary-filter-fragments")
            .split("\n")
            .map((item) => item.trim())
            .filter(Boolean),
    });
}

export function fillSuggestedDraftRange() {
    const settings = getSettings();
    const range = getSuggestedDraftRange(settings.defaultRangeSize);
    const startInput = document.getElementById("cc-range-start");
    const endInput = document.getElementById("cc-range-end");
    if (startInput) {
        startInput.value = String(range.startFloor);
    }
    if (endInput) {
        endInput.value = String(range.endFloor);
    }
}

export function renderCurrentDraft() {
    const draft = currentDraftId ? getDraft(currentDraftId) : getCurrentDraft();
    const preview = document.getElementById("cc-draft-preview");
    if (!preview) {
        return;
    }

    if (!draft && currentDraftId) {
        currentDraftId = null;
        return renderCurrentDraft();
    }
    if (!draft) {
        preview.textContent = t("workspace.noDraft");
        return;
    }
    currentDraftId = draft.id;
    renderDraftPreview(draft);
}

function renderDraftPreview(draft) {
    const preview = document.getElementById("cc-draft-preview");
    if (!preview) return;

    const parseErrorText = draft.response.parseError
        ? `\n\n[Parse warning]\n${draft.response.parseError}`
        : "";

    preview.textContent = [
        `${t("draft.id")}：${draft.id}`,
        `${t("draft.floorRange")}：#${draft.range.startFloor}-${draft.range.endFloor}`,
        `${t("draft.requestedMode")}：${draft.providerInfo.requestedMode}`,
        `${t("draft.resolvedMode")}：${draft.providerInfo.resolvedMode}${draft.providerInfo.model ? ` / ${draft.providerInfo.model}` : ""}`,
        draft.providerInfo.fallbackUsed
            ? `${t("draft.fallbackNote")}：${draft.providerInfo.fallbackReason}`
            : "",
        draft.providerInfo.emptyRetryUsed
            ? `${t("draft.emptyRetry")}：${draft.providerInfo.emptyRetryReason || t("draft.emptyRetryUsed")}`
            : "",
        draft.providerInfo.localFallbackUsed
            ? `${t("draft.localFallback")}：${draft.providerInfo.localFallbackReason || ""}`
            : "",
        "",
        `【${t("draft.archiveBody")}】`,
        draft.response.archiveSummary || t("draft.empty"),
        parseErrorText,
    ].join("\n");
}

function renderApprovedSummaryPreview(cumulativeSummary) {
    const preview = document.getElementById("cc-draft-preview");
    if (!preview) return;

    preview.textContent = [
        `【${t("draft.archiveBody")}】`,
        cumulativeSummary || t("draft.empty"),
    ].join("\n");
}

function getInputValue(id) {
    return document.getElementById(id)?.value ?? "";
}

function isInputChecked(id) {
    return !!document.getElementById(id)?.checked;
}
