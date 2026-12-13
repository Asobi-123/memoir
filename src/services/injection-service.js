import {
    setExtensionPrompt,
    extension_prompt_roles,
    extension_prompt_types,
    main_api,
} from "/script.js";
import { promptManager } from "/scripts/openai.js";
import { EXTENSION_PROMPT_KEY } from "../constants.js";
import { getSettings } from "../state/settings-store.js";
import { getCumulativeSummary } from "../state/chat-segment-store.js";
import { hasCharacterLayerAnchor } from "./injection-compatibility.js";
import { getAutomaticInjectionDepth } from "./range-state-service.js";
import { getChatMessages, getSafeContext, ensureChatStore } from "../core/context.js";
import { listApprovedRanges } from "../state/chat-segment-store.js";
import { calculateAutomaticInjectionDepth } from "./injection-depth-calculator.js";
import { isMessageExcludedFromContext } from "./chat-visibility.js";
import { IGNORE_SYMBOL } from "/scripts/constants.js";

export function getInjectionReadiness({ messages = getChatMessages(), ranges = listApprovedRanges() } = {}) {
    const settings = getSettings();
    const context = getSafeContext();
    if (context.chatMetadata?.main_chat && (ensureChatStore().branchReviewRequired ||
        ranges.some(range => range.endMes >= messages.length))) return { ready: false, reason: "source-changed" };
    if (!settings.autoInjectApproved) return { ready: false, reason: "injection-disabled" };
    const position = settings.injectionPosition ?? extension_prompt_types.IN_PROMPT;
    if (position === extension_prompt_types.IN_PROMPT && !isCharacterLayerAvailable()) {
        return { ready: false, reason: "injection-unavailable" };
    }
    const text = buildApprovedSummaryInjectionText(getCumulativeSummary(), settings);
    if (!text) return { ready: false, reason: "injection-empty" };
    const depth = position === extension_prompt_types.IN_CHAT && settings.injectionDepthMode === "auto"
        ? calculateAutomaticInjectionDepth(messages.map(m => isMessageExcludedFromContext(m, IGNORE_SYMBOL)), ranges)
        : settings.injectionDepth ?? 1;
    return depth === null ? { ready: false, reason: "injection-boundary" } : { ready: true, text, position, depth };
}

export async function syncInjectionPrompt() {
    const settings = getSettings();
    const status = getInjectionReadiness();
    if (!status.ready) {
        clearInjectionPrompt();
        return status;
    }
    const { text, position, depth } = status;
    const role = settings.injectionRole ?? extension_prompt_roles.SYSTEM;

    setExtensionPrompt(
        EXTENSION_PROMPT_KEY,
        text,
        position,
        depth,
        false,
        role,
    );
    const registered = getSafeContext().extensionPrompts?.[EXTENSION_PROMPT_KEY];
    return registered?.value === text ? status : { ready: false, reason: "injection-unavailable" };
}

export function isCharacterLayerAvailable() {
    if (main_api !== "openai") {
        return true;
    }

    try {
        return hasCharacterLayerAnchor(main_api, promptManager?.getPromptCollection?.("normal"));
    } catch (_) {
        return false;
    }
}

export function getEffectiveInjectionDepth(settings, position) {
    if (position !== extension_prompt_types.IN_CHAT || settings.injectionDepthMode !== "auto") {
        return settings.injectionDepth ?? 1;
    }

    return getAutomaticInjectionDepth();
}

export function buildApprovedSummaryInjectionText(summaryText, settings = getSettings()) {
    let text = String(summaryText || "").trim();
    if (!text) {
        return "";
    }

    const tag = String(settings.injectionWrapTag || "").trim();
    if (tag) {
        text = `<${tag}>\n${text}\n</${tag}>`;
    }

    return text;
}

export function clearInjectionPrompt() {
    setExtensionPrompt(
        EXTENSION_PROMPT_KEY,
        "",
        extension_prompt_types.IN_PROMPT,
        1,
        false,
        extension_prompt_roles.SYSTEM,
    );
}
