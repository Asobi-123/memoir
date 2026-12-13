import { t } from "../i18n.js";
import { getCurrentDraft } from "../services/approval-service.js";
import { isAutomaticResultUsable } from "../services/automation-policy.js";
import { createReminderService } from "../services/reminder-service.js";
import {
    getApprovedSummaryTokenStats,
    getSummaryTokenizerKey,
} from "../services/summary-token-service.js";
import { sameSummary, summarySnapshot } from "../state/automation-store.js";
import { getSettings } from "../state/settings-store.js";
import { renderCurrentDraft } from "./draft-panel.js";
import { openPanelPage } from "./panel.js";
import { hasUnsavedSummaryEdits } from "./segments-panel.js";
import { getCurrentUserHandle } from "/scripts/user.js";

let check = () => {};
export function scheduleReminderCheck() {
    check();
}

export function mountReminders(runtime) {
    let storage;
    try {
        storage = globalThis.localStorage;
    } catch (_) {}
    const service = createReminderService({
        storage,
        storageKey: `memoir:reminders:${getCurrentUserHandle()}`,
    });
    let timer,
        active,
        checking = false,
        again = false,
        disposed = false,
        verifiedDraft = "",
        verifiedSummary = "";

    const workspaceVisible = () =>
        document.getElementById("cc-overlay")?.open &&
        document
            .querySelector('.cc-page[data-cc-page="workspace"]')
            ?.classList.contains("active");
    const busy = () =>
        document.hidden ||
        runtime.busy ||
        runtime.host.busy() ||
        runtime.host.saving?.() ||
        hasUnsavedSummaryEdits() ||
        !!document.querySelector(".cc-fs-overlay, .cc-help-overlay");
    const blocked = () => busy() || document.getElementById("cc-overlay")?.open;
    const clear = () => {
        active?.toast?.remove();
        active = null;
    };
    const store = () =>
        runtime.host.context().chatMetadata?.extensions?.chat_compactor || {};
    const fusionEpoch = () =>
        (store().approvedRanges || [])
            .filter(
                (r) =>
                    typeof r.id === "string" && r.id.startsWith("range_fused_"),
            )
            .map((r) => r.id)
            .join("|");

    function present(event, text, page) {
        if (
            active ||
            blocked() ||
            runtime.host.identity()?.key !== event.chatKey ||
            !globalThis.toastr?.info
        )
            return false;
        const message = document.createElement("div");
        const body = document.createElement("p");
        body.textContent = text;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "cc-reminder-view";
        button.textContent = t("reminder.view");
        message.append(body, button);
        const toast = globalThis.toastr.info(message, t("extensionName"), {
            timeOut: 0,
            extendedTimeOut: 0,
            positionClass: "toast-top-center",
            closeButton: true,
            tapToDismiss: false,
            preventDuplicates: false,
            escapeHtml: false,
            onclick: () => {
                if (
                    runtime.host.identity()?.key === event.chatKey &&
                    !blocked() &&
                    (event.type === "review"
                        ? getCurrentDraft()?.id === event.id
                        : getSettings().fusionReminderThreshold > 0)
                ) {
                    openPanelPage(page);
                    if (page === "workspace") renderCurrentDraft();
                }
                clear();
                schedule();
            },
            onHidden: () => {
                if (active?.toast === toast) active = null;
                schedule();
            },
        });
        if (!toast?.length) return false;
        toast.addClass("cc-reminder-toast");
        toast
            .find(".toast-close-button")
            .attr("aria-label", t("reminder.close"));
        active = { ...event, toast };
        return true;
    }

    async function evaluate() {
        if (disposed) return;
        if (checking) {
            again = true;
            return;
        }
        checking = true;
        try {
            const chatKey = runtime.host.identity()?.key;
            const draft = getCurrentDraft();
            const settings = getSettings();
            if (
                active &&
                (active.chatKey !== chatKey ||
                    blocked() ||
                    (active.type === "review" &&
                        (!settings.reviewReminderEnabled ||
                            active.id !== draft?.id ||
                            workspaceVisible())) ||
                    (active.type === "fusion" &&
                        ((settings.reviewReminderEnabled && draft) ||
                            active.threshold !==
                                settings.fusionReminderThreshold ||
                            active.text !== store().cumulativeSummary)))
            )
                clear();
            if (!chatKey || document.hidden) return;
            if (busy()) {
                schedule(500);
                return;
            }
            if (active) return;
            if (settings.reviewReminderEnabled && draft) {
                if (draft.origin === "automation") {
                    const key = `${chatKey}:${draft.id}:${draft.sourceHash}`;
                    if (verifiedDraft !== key) {
                        const saved = await runtime.host.read(
                            runtime.host.identity(),
                        );
                        if (
                            saved.store.automation?.pending?.id !== draft.id ||
                            saved.store.automation.pending.response
                                ?.archiveSummary !==
                                draft.response?.archiveSummary
                        )
                            return;
                        verifiedDraft = key;
                    }
                }
                if (
                    disposed ||
                    runtime.host.identity()?.key !== chatKey ||
                    getCurrentDraft()?.id !== draft.id ||
                    !getSettings().reviewReminderEnabled ||
                    busy()
                )
                    return;
                await service.review({
                    chatKey,
                    draftId: draft.id,
                    visible: workspaceVisible(),
                    show: () => {
                        if (
                            getCurrentDraft()?.id !== draft.id ||
                            !getSettings().reviewReminderEnabled
                        )
                            return false;
                        const needsCheck =
                            !isAutomaticResultUsable(draft) ||
                            (draft.origin === "automation" &&
                                store().automation?.reason);
                        const key = needsCheck
                            ? "reminder.review.check"
                            : "reminder.review.ready";
                        return present(
                            { chatKey, type: "review", id: draft.id },
                            t(key, {
                                start: draft.range.startMes,
                                end: draft.range.endMes,
                            }),
                            "workspace",
                        );
                    },
                });
            }
            if (!active) await evaluateFusion(chatKey);
        } catch (_) {
            /* Reminders must never fail a summary operation. */
        } finally {
            checking = false;
            if (again) {
                again = false;
                schedule();
            }
        }
    }

    async function evaluateFusion(chatKey) {
        const threshold = getSettings().fusionReminderThreshold;
        const text = store().cumulativeSummary || "";
        const epoch = fusionEpoch();
        const event = {
            chatKey,
            threshold,
            fusionEpoch: epoch,
            rangeCount: store().approvedRanges?.length || 0,
        };
        if (!threshold) {
            await service.fusion({ ...event, tokens: null });
            return;
        }
        const tokenizer = getSummaryTokenizerKey();
        const signature = JSON.stringify([chatKey, summarySnapshot(store())]);
        const current = () =>
            !disposed &&
            runtime.host.identity()?.key === chatKey &&
            !busy() &&
            getSettings().fusionReminderThreshold === threshold &&
            tokenizer === getSummaryTokenizerKey() &&
            signature === JSON.stringify([chatKey, summarySnapshot(store())]);
        const stats = await getApprovedSummaryTokenStats(text);
        if (!current() || !Number.isFinite(stats.summaryTokens)) return;
        if (verifiedSummary !== signature) {
            const saved = await runtime.host.read(runtime.host.identity());
            if (
                !current() ||
                !sameSummary(saved.store, summarySnapshot(store()))
            )
                return;
            verifiedSummary = signature;
        }
        await service.fusion({
            ...event,
            tokens: stats.summaryTokens,
            show: () =>
                current() &&
                present(
                    { ...event, type: "fusion", text },
                    t("reminder.fusion.ready", {
                        tokens: new Intl.NumberFormat().format(
                            stats.summaryTokens,
                        ),
                        threshold: new Intl.NumberFormat().format(threshold),
                    }),
                    "summary",
                ),
        });
    }

    function schedule(delay = 0) {
        if (disposed) return;
        clearTimeout(timer);
        timer = setTimeout(() => void evaluate(), delay);
    }
    const interaction = (event) => {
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
        disposed = true;
        clearTimeout(timer);
        clear();
        check = () => {};
        document.removeEventListener("click", interaction);
        document.removeEventListener("change", changed);
        document.removeEventListener("visibilitychange", changed);
        globalThis.removeEventListener("focus", changed);
        globalThis.removeEventListener("storage", changed);
    };
}
// 👈总结提示通知小熊猫改（最终完美版，关面板绝不消失）
export function notifySummaryStatus(status, payload = {}) {
    // 🚨 小熊猫：任何 stale-tab 报警，不管是啥情况，统统物理静音！
    if (payload.code === "stale-tab" || payload.reason?.includes("stale-tab")) {
        console.warn("【Memoir】拦截了 stale-tab 黄框");
        return;
    }

    // 🚨 1. 杀光所有的原生弹窗和旧弹窗
    document
        .querySelectorAll("#toast-container .toast")
        .forEach((el) => el.remove());
    document
        .querySelectorAll(".memoir-custom-toast")
        .forEach((el) => el.remove());

    const start = payload.range
        ? (payload.range.startMes ?? payload.range.startFloor)
        : null;
    const end = payload.range
        ? (payload.range.endMes ?? payload.range.endFloor)
        : null;
    const rangeText =
        start != null && end != null ? `${start} 楼 ~ ${end} 楼` : "当前批次";

    let title = "Memoir 自动化";
    let message = "";
    let bgColor = "#3b82f6"; // 蓝色

    if (status === "generating") {
        message = `正在总结 ${rangeText}...`;
    } else if (status === "failed") {
        const reasonText = payload.reason || "未知错误";
        const codeText = payload.code ? ` [错误代码: ${payload.code}]` : "";
        title = "Memoir 自动化失败";
        message = `总结 ${rangeText} 失败：${reasonText}${codeText}`;
        bgColor = "#ef4444"; // 红色
    } else if (status === "success") {
        if (payload.mode === "draft") {
            message = `总结 ${rangeText} 成功！草稿已生成，请点击面板进入审查。`;
        } else if (payload.mode === "auto-approve") {
            message = `总结 ${rangeText} 成功，已并入大总结！`;
        } else {
            message = `总结 ${rangeText} 成功。`;
        }
        bgColor = "#22c55e"; // 绿色
    }

    const toast = document.createElement("div");
    toast.className = "memoir-custom-toast";
    toast.style.cssText = `
        position: fixed;
        top: 20px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 2147483647 !important;
        background: ${bgColor};
        color: white;
        padding: 12px 24px;
        border-radius: 8px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.3);
        font-family: sans-serif;
        font-size: 15px;
        text-align: center;
        max-width: 400px;
        pointer-events: none;
        transition: opacity 0.5s;
    `;
    toast.innerHTML = `
        <strong style="display:block; margin-bottom: 4px; font-size: 16px;">${title}</strong>
        <span style="line-height: 1.4;">${message}</span>
    `;

    const dialog = document.getElementById("cc-overlay");
    if (dialog && dialog.open) {
        dialog.appendChild(toast);
        const onDialogClose = () => {
            dialog.removeEventListener("close", onDialogClose);
            if (toast.parentNode === dialog) document.body.appendChild(toast);
        };
        dialog.addEventListener("close", onDialogClose);
    } else {
        document.body.appendChild(toast);
    }

    let timeoutId;
    let remainingTime = 4000;
    let startTime = Date.now();

    const closeToast = () => {
        toast.style.opacity = "0";
        setTimeout(() => {
            toast.remove();
        }, 500);
    };

    const startTimer = () => {
        startTime = Date.now();
        timeoutId = setTimeout(closeToast, remainingTime);
    };

    const pauseTimer = () => {
        clearTimeout(timeoutId);
        remainingTime -= Date.now() - startTime;
    };

    toast.addEventListener("mouseenter", pauseTimer);
    toast.addEventListener("mouseleave", () => {
        if (remainingTime > 0) startTimer();
    });

    toast.style.pointerEvents = "auto";
    toast.style.cursor = "pointer";
    toast.addEventListener("click", () => {
        const copyText = `【${title}】\n${message}`;
        navigator.clipboard.writeText(copyText).then(() => {
            const originalBg = toast.style.background;
            toast.style.background = "#4b5563";
            toast.innerHTML = `<strong>✅ 已复制到剪贴板</strong><span>${message}</span>`;
            setTimeout(() => {
                toast.style.background = originalBg;
                toast.innerHTML = `<strong>${title}</strong><span>${message}</span>`;
            }, 1500);
        });
    });

    startTimer();
}
