import { getSafeContext } from "../core/context.js";
import { getCumulativeSummary } from "../state/chat-segment-store.js";

let cached;

export function getSummaryTokenizerKey(context = getSafeContext()) {
    return JSON.stringify([context.mainApi, context.powerUserSettings?.tokenizer,
        context.getTokenizerModel?.(), context.textCompletionSettings]);
}

export async function getApprovedSummaryTokenStats(summaryText = getCumulativeSummary()) {
    const context = getSafeContext();
    const counter = typeof context?.getTokenCountAsync === "function"
        ? context.getTokenCountAsync.bind(context)
        : null;
    const rawText = String(summaryText || "").trim();
    const key = getSummaryTokenizerKey(context);
    if (!cached || cached.text !== rawText || cached.key !== key || cached.counter !== context.getTokenCountAsync) {
        cached = { text: rawText, key, counter: context.getTokenCountAsync, result: countTokens(counter, rawText) };
    }
    const entry = cached;
    const summaryTokens = await entry.result;
    if (summaryTokens === null && cached === entry) cached = null;

    return {
        available: !!counter,
        rawText,
        summaryTokens,
    };
}

async function countTokens(counter, text) {
    if (!counter) {
        return null;
    }

    if (!String(text || "").trim()) {
        return 0;
    }

    try {
        const value = await counter(text);
        if (value === null || value === undefined || value === "") return null;
        const numeric = Number(value);
        return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
    } catch {
        return null;
    }
}
