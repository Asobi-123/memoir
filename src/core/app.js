import { initializeI18n } from "../i18n.js";
import { getCurrentDraft } from "../services/approval-service.js";
import { createAutomationHost } from "../services/automation-host-adapter.js";
import {
    createAutomationActions,
    createAutomationService,
    setAutomationRuntime,
} from "../services/automation-service.js";
import {
    getInjectionReadiness,
    syncInjectionPrompt,
} from "../services/injection-service.js";
import { syncSegmentStaleState } from "../services/stale-detection-service.js";
import { generateDraftForRange } from "../services/summary-draft-service.js";
import {
    getSettings,
    loadSettings,
    updateSettings,
} from "../state/settings-store.js";
import { mountAutomationUi, refreshAutomationUi } from "../ui/automation-ui.js";
import { fillSuggestedDraftRange } from "../ui/draft-panel.js";
import { refreshInjectionDepthControl } from "../ui/injection-depth-control.js";
import { registerLauncher } from "../ui/launcher.js";
import { buildAndMountPanel } from "../ui/panel.js";
import { mountReminders, scheduleReminderCheck } from "../ui/reminder-ui.js";
import {
    hasUnsavedSummaryEdits,
    refreshSegmentsPanel,
} from "../ui/segments-panel.js";
import {
    mountSettingsUi,
    refreshInjectionCompatibility,
} from "../ui/settings-ui.js";
import { refreshStatusPanel } from "../ui/status-panel.js";
import { ensureChatStore, getChatMessages, getSafeContext } from "./context.js";
import * as hostCore from "/script.js";
import { eventSource, event_types } from "/script.js";
import * as hostChats from "/scripts/chats.js";

let initialized = false;
let hiddenMessageObserver = null;
let observedChatRoot = null;
let hiddenStateRefreshQueued = false;
let chatVisibilityMonitor = null;
let lastChatVisibilitySignature = "";
let automation = null;

export async function initializeApp() {
    if (initialized) {
        return;
    }

    await initializeI18n();
    loadSettings();
    buildAndMountPanel();
    await registerLauncher();
    await mountSettingsUi();

    const host = createAutomationHost({
        getContext: getSafeContext,
        isGenerating: hostCore.isGenerating,
        isSaving: () => hostCore.isChatSaving === true,
        hideRange: hostChats.hideChatMessageRange,
    });

    const actions = createAutomationActions({
        host,
        getStore: ensureChatStore,
        getSettings,
        generate: generateDraftForRange,
        syncInjection: syncInjectionPrompt,
        canInject: getInjectionReadiness,
        isEditing: hasUnsavedSummaryEdits,
    });

    automation = createAutomationService({
        host,
        getStore: ensureChatStore,
        getSettings,
        hasDraft: getCurrentDraft,
        isEditing: hasUnsavedSummaryEdits,
        onChange: () => {
            refreshAutomationUi();
            scheduleReminderCheck();
        },
        processRange: actions.processRange,
        actions,
        ignoreSymbol: Symbol.for("ignore"),
    });

    setAutomationRuntime(automation);
    mountAutomationUi(automation);

    const disposeReminders = mountReminders(automation);
    globalThis.addEventListener("pagehide", disposeReminders, { once: true });

    // 🚨 必须等上面全部初始化完毕，才能注册事件
    registerEventHandlers();

    await syncInjectionPrompt();
    refreshStatusPanel();
    refreshSegmentsPanel();
    fillSuggestedDraftRange();

    // 🚨 进窗口强行解封（延迟 1 秒，等底层数据全部加载稳定后执行）
            setTimeout(() => {
                const config = automation.state();
                if (config.mode !== "manual") {
                    // 🐼 核心大招：检查是否有记忆
                    const store = ensureChatStore();
                    // 如果当前有记忆，或者它是刚刚迁移过来的，直接开跑！
                    if (store && store.cumulativeSummary) {
                        config.paused = false;
                        config.reason = "";
                        config.status = "idle";
                        if (config.pending) config.pending = null;
                        // 强行抹掉未完成的脏事务，解决 500
                        if (
                            config.journal &&
                            !["completed", "undone", "invalidated"].includes(
                                config.journal.phase,
                            )
                        ) {

                        }
                        refreshAutomationUi();
                        automation.schedule("init-force-" + Date.now());
                    } else {
                        // 如果没记忆，也不弹黄条，静默等待
                        config.status = "waiting";
                        config.reason = "awaiting-migration";
                        refreshAutomationUi();
                    }
                }
            }, 1000);
    initialized = true;
}
function registerEventHandlers() {
    eventSource.on(event_types.CHAT_CHANGED, () => {
        automation.chatChanged();
        refreshAutomationUi(true);

        // 🚨 小熊猫：每次切聊天，默认不勾选跳过0楼
        // 这里直接在底层 UI 和设置里做一个假动作，覆盖掉上一次的勾选
        const skipCheckbox = document.getElementById("cc-skip-zero-floor");
        if (skipCheckbox) {
            skipCheckbox.checked = false;
        }
        updateSettings({ skipZeroFloor: false });
    });

    // 🚨 终极唤醒：只要楼层有任何增删改，立刻强制检查！
    const forceCheck = () => {
        automation.cancel();
        const config = automation.state();

        // 强行清灰（防幽灵状态）
        if (config.mode !== "manual") {
            config.paused = false;
            config.reason = "";
            config.status = "idle";
            if (config.pending) config.pending = null;
            if (
                config.journal &&
                !["completed", "undone", "invalidated"].includes(
                    config.journal.phase,
                )
            ) {
                config.journal = null;
            }
        }

        // 🚨 核心大招：3次黄金试探（每次间隔 0.5 秒）
        const tryRun = (retryCount = 0) => {
            // 如果酒馆还在重载风暴中
            if (automation.host.busy()) {
                // 如果试探了 3 次（1.5 秒）还在忙，直接放弃，等下次事件唤醒
                if (retryCount >= 3) {
                    console.log("【Memoir】试探3次，底层仍在重载，放弃本轮。");
                    return;
                }
                setTimeout(() => tryRun(retryCount + 1), 500);
                return;
            }

            // 只要酒馆不忙了，立刻一脚踹开门
            if (config.mode !== "manual") {
                automation.run();
            } else {
                automation.schedule("force-" + Date.now());
            }
        };

        // 延迟 100 毫秒启动第一次试探
        setTimeout(() => tryRun(0), 100);
    };

    // 把酒馆里所有能改变楼层的动作全绑上
    for (const type of [
        event_types.MESSAGE_SENT,
        event_types.MESSAGE_RECEIVED,
        event_types.MESSAGE_UPDATED,
        event_types.MESSAGE_DELETED,
        event_types.MESSAGE_SWIPED,
        event_types.GENERATION_STOPPED,
    ]) {
        eventSource.on(type, () => forceCheck());
    }

    eventSource.on(
        event_types.GENERATION_STARTED,
        (_type, _options, dryRun) => {
            if (!dryRun) forceCheck();
        },
    );

    // 保留原有的预设变更和显隐监听
    eventSource.on(
        event_types.OAI_PRESET_CHANGED_AFTER,
        handleOpenAiPresetChanged,
    );
    for (const type of [
        event_types.MAIN_API_CHANGED,
        event_types.CHATCOMPLETION_MODEL_CHANGED,
        event_types.PRESET_CHANGED,
        event_types.SETTINGS_UPDATED,
    ]) {
        if (type) eventSource.on(type, () => scheduleReminderCheck());
    }

    registerHiddenMessageObserver();
    registerChatVisibilityMonitor();
} // 👈 结束
function registerHiddenMessageObserver() {
    if (!globalThis.MutationObserver) {
        return;
    }

    const observeChat = () => {
        const chatRoot = document.getElementById("chat");
        if (!chatRoot || chatRoot === observedChatRoot) {
            return;
        }

        hiddenMessageObserver?.disconnect();
        observedChatRoot = chatRoot;
        hiddenMessageObserver = new globalThis.MutationObserver((records) => {
            const hiddenStateChanged = records.some(
                (record) =>
                    record.oldValue === "true" ||
                    record.target.getAttribute("is_system") === "true",
            );
            if (hiddenStateChanged) {
                scheduleHiddenStateRefresh();
            }
        });
        hiddenMessageObserver.observe(chatRoot, {
            attributes: true,
            attributeFilter: ["is_system"],
            attributeOldValue: true,
            subtree: true,
        });
    };

    observeChat();
    eventSource.on(event_types.CHAT_CHANGED, () => queueMicrotask(observeChat));
}

function scheduleHiddenStateRefresh() {
    if (hiddenStateRefreshQueued) {
        return;
    }

    hiddenStateRefreshQueued = true;
    queueMicrotask(async () => {
        hiddenStateRefreshQueued = false;
        await handleChatChanged();
    });
}

function getChatVisibilitySignature() {
    // 滚动哈希，不产生临时数组/字符串：长聊天（几千楼）每秒跑一次也没有 GC 抖动
    const messages = getChatMessages();
    let hash = 0;
    for (let i = 0; i < messages.length; i += 1) {
        const bit = messages[i]?.is_system === true ? 1 : 0;
        hash = (hash * 131 + bit + 1) % 2147483647;
    }
    return hash;
}

function registerChatVisibilityMonitor() {
    lastChatVisibilitySignature = getChatVisibilitySignature();
    // 200ms → 1000ms：主路径已由 MutationObserver 覆盖，这里只做兜底
    chatVisibilityMonitor ??= setInterval(() => {
        const currentSignature = getChatVisibilitySignature();
        if (currentSignature === lastChatVisibilitySignature) {
            return;
        }

        lastChatVisibilitySignature = currentSignature;
        scheduleHiddenStateRefresh();
    }, 1000);
}

async function handleOpenAiPresetChanged() {
    refreshInjectionCompatibility();
    refreshInjectionDepthControl();
    await syncInjectionPrompt();
}

async function handleChatChanged() {
    lastChatVisibilitySignature = getChatVisibilitySignature();
    try {
        await syncSegmentStaleState();
    } catch (_) {}
    try {
        await syncInjectionPrompt();
    } catch (_) {}
    refreshInjectionDepthControl();
    refreshStatusPanel();
    refreshSegmentsPanel();
    fillSuggestedDraftRange();
    refreshAutomationUi();
    scheduleReminderCheck();
    // 🚨 小熊猫确保任何变动都能触发检查
    automation.schedule();
}
