import { t } from "../i18n.js";
import { notify } from "../utils.js";
import { parseSummaryBlocks } from "../services/summary-blocks.js";
import { inspectSummary } from "../services/health-check-service.js";
import { diffText } from "./diff-util.js";
import { EXTENSION_ID } from "../constants.js";
import { getCurrentChatKey, getSafeContext } from "../core/context.js";

function element(parent, tag, text = "", className = "") {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = className;
    parent.append(node);
    return node;
}

export function bindSummaryInspector(root, textarea) {
    const chatKey = getCurrentChatKey();
    const panel = root.querySelector(".cc-inspector");
    const body = element(panel, "div");
    textarea.addEventListener("input", () => { panel.open = false; });
    panel.addEventListener("toggle", () => {
        body.replaceChildren();
        if (!panel.open || chatKey !== getCurrentChatKey()) return;
        const source = textarea.value;
        const blocks = parseSummaryBlocks(source);
        const context = getSafeContext();
        const ranges = context.chatMetadata?.extensions?.[EXTENSION_ID]?.approvedRanges;
        const report = inspectSummary(blocks, Array.isArray(ranges) ? ranges : [], context.chat.length);
        for (const issue of report.issues) element(body, "p", t("inspect." + issue), "cc-hint");
        for (const pair of report.duplicates) addComparison(body, ...pair);
        if (!blocks.length) element(body, "p", t("inspect.empty"), "cc-hint");
        for (const block of blocks) {
            const section = element(body, "details", "", "cc-inspect-block");
            element(section, "summary", block.title || t("inspect.free"));
            const copy = element(section, "button", t("inspect.copy"), "cc-btn cc-btn-sm");
            copy.type = "button";
            copy.addEventListener("click", async () => {
                if (chatKey !== getCurrentChatKey() || source !== textarea.value) {
                    panel.open = false;
                    return;
                }
                try {
                    await navigator.clipboard.writeText(block.text);
                    notify("success", t("inspect.copied"));
                } catch {
                    notify("warning", t("inspect.manual"));
                }
            });
            element(section, "div", block.text, "cc-inspect-text");
        }
    });
}

function addComparison(parent, a, b) {
    const details = element(parent, "details", "", "cc-inspect-block");
    element(details, "summary", t("inspect.compare", { a: a.index, b: b.index }));
    details.addEventListener("toggle", () => {
        if (!details.open || details.childElementCount > 1) return;
        const body = block => block.text.replace(/^[^\n]*\n?/, "").trim();
        const diff = diffText(body(a), body(b));
        if (diff.mode === "same" || diff.mode === "plain") element(details, "p", t("inspect." + diff.mode), "cc-hint");
        const columns = element(details, "div", "", "cc-g2");
        for (const side of [diff.left, diff.right]) {
            const column = element(columns, "div", "", "cc-inspect-text");
            for (const part of side) element(column, part.changed ? "mark" : "span", part.text);
        }
    });
}
