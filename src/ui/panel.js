import { getCurrentChatKey } from "../core/context.js";
import { t } from "../i18n.js";
import { getSettings, updateSettings } from "../state/settings-store.js";
import { notify } from "../utils.js";
import {
    getRequestLog,
    clearRequestLog,
    formatRequestLog,
    requestKindLabel,
} from "../services/request-log-service.js";

const ID = {
    trigger: "cc-trigger",
    overlay: "cc-overlay",
    modal: "cc-modal",
    close: "cc-modal-close",
    style: "cc-panel-injected-style",
};

const THEMES = {
    chestnut: {
        bg: "#f5efe6",
        surface: "#ede4d8",
        fieldBg: "#faf6f0",
        border: "#cdb9a4",
        text: "#3d2e22",
        dim: "#8a7663",
        accent: "#b8814a",
        accentSoft: "rgba(184,129,74,.16)",
    },
    auto: {
        bg: "var(--SmartThemeBlurTintColor, #182028)",
        surface: "var(--SmartThemeBlurTintColor, #232d39)",
        fieldBg: "var(--SmartThemeChatTintColor, #121920)",
        border: "var(--SmartThemeBorderColor, #435366)",
        text: "var(--SmartThemeBodyColor, #eef3f7)",
        dim: "var(--SmartThemeEmColor, #9eb0c3)",
        accent: "var(--SmartThemeQuoteColor, #e4b35d)",
        accentSoft:
            "color-mix(in srgb, var(--SmartThemeQuoteColor, #e4b35d) 16%, transparent)",
    },
    // ... 后面保留你的 slate、ocean 等不变,
    slate: {
        bg: "#182028",
        surface: "#232d39",
        fieldBg: "#121920",
        border: "#435366",
        text: "#eef3f7",
        dim: "#9eb0c3",
        accent: "#e4b35d",
        accentSoft: "rgba(228,179,93,.16)",
    },
    ocean: {
        bg: "#0d1721",
        surface: "#152534",
        fieldBg: "#0a1219",
        border: "#3f607f",
        text: "#edf6ff",
        dim: "#86a3c0",
        accent: "#69b8ff",
        accentSoft: "rgba(105,184,255,.16)",
    },
    mocha: {
        bg: "#1a1412",
        surface: "#2e231d",
        fieldBg: "#140f0c",
        border: "#5e4b3e",
        text: "#f2e8e0",
        dim: "#9e8878",
        accent: "#c09070",
        accentSoft: "rgba(192,144,112,.18)",
    },
    rose: {
        bg: "#1d1821",
        surface: "#3a2f3a",
        fieldBg: "#16111a",
        border: "#756277",
        text: "#f6edf3",
        dim: "#af95a3",
        accent: "#d28faf",
        accentSoft: "rgba(210,143,175,.18)",
    },
    snow: {
        bg: "#f4f2ea",
        surface: "#faf8f2",
        fieldBg: "#fffdf7",
        border: "#d4ccbd",
        text: "#2e2a24",
        dim: "#73695b",
        accent: "#786a56",
        accentSoft: "rgba(120,106,86,.14)",
    },
    frost: {
        bg: "#d8e6ef",
        surface: "#e5f0f6",
        fieldBg: "#f2faff",
        border: "#a8c0cf",
        text: "#1f3341",
        dim: "#617b8d",
        accent: "#5d9fd6",
        accentSoft: "rgba(93,159,214,.16)",
    },
};

let triggerVisible = true;
let currentThemeId = "auto";

/* ===== Public ===== */
export function buildAndMountPanel() {
    if (document.getElementById(ID.trigger)) return;
    currentThemeId = getSettings().themeId || "auto";
    injectStyles();
    const btn = document.createElement("div");
    btn.id = ID.trigger;
    btn.className = "cc-trigger";
    btn.innerHTML = `<div class="cc-trigger-core"><i class="fa-solid fa-box-archive"></i></div>`;
    document.body.appendChild(btn);
    positionTrigger(btn, { force: true });
    // 手机端进页面后布局/地址栏还在变，稍后再校准一次（拖动过就不动）
    setTimeout(() => positionTrigger(btn), 600);
    makeDraggable(btn, () => openPanel());
    const ov = document.createElement("dialog");
    ov.id = ID.overlay;
    ov.className = "cc-overlay";
    ov.innerHTML = modalHtml();
    document.body.appendChild(ov);
    const reposition = () => positionTrigger(btn);
    globalThis.addEventListener?.("resize", reposition);
    globalThis.addEventListener?.("orientationchange", reposition);
    // 手机浏览器地址栏收起/键盘弹出会改视口高度，这里跟着重新算
    globalThis.visualViewport?.addEventListener?.("resize", reposition);
    globalThis.visualViewport?.addEventListener?.("scroll", reposition);
    bindPanelChrome();
    applyTheme(currentThemeId);
    enhanceAllTextareas();
}
export function openPanel() {
    const o = document.getElementById(ID.overlay);
    if (!o) return;
    if (typeof o.showModal === "function") {
        if (o.open) return;
        try {
            o.showModal();
            o.classList.remove("cc-dialog-fallback");
            return;
        } catch (_) {
            // Fall through to non-modal open for older/hostile webviews.
        }
    }
    o.classList.add("cc-dialog-fallback");
    o.setAttribute("open", "");
}
export function closePanel() {
    const o = document.getElementById(ID.overlay);
    if (!o) return;
    o.classList.remove("cc-dialog-fallback");
    if (typeof o.close === "function" && o.open) {
        o.close();
        return;
    }
    o.removeAttribute("open");
}
export function togglePanel() {
    openPanel();
}
export function openPanelPage(page) {
    if (!["workspace", "summary", "settings"].includes(page)) return;
    openPanel();
    document.querySelector(`.cc-tab[data-cc-tab="${page}"]`)?.click();
}
export function setTriggerVisible(v) {
    triggerVisible = v;
    const e = document.getElementById(ID.trigger);
    if (e) e.style.display = v ? "flex" : "none";
}

/* ===== Theme ===== */
function applyTheme(id) {
    const modal = document.getElementById(ID.modal);
    if (!modal) return;
    const trigger = document.getElementById(ID.trigger);
    currentThemeId = id;
    const p = THEMES[id];
    if (!p) {
        modal.removeAttribute("style");
        if (trigger) {
            trigger.style.removeProperty("background");
            trigger.style.removeProperty("border-color");
            trigger.style.removeProperty("color");
            trigger.style.removeProperty("box-shadow");
        }
    } else {
        const vars = {
            "--cc-bg": p.bg,
            "--cc-surface": p.surface,
            "--cc-field": p.fieldBg,
            "--cc-border": p.border,
            "--cc-text": p.text,
            "--cc-dim": p.dim,
            "--cc-accent": p.accent,
            "--cc-accent-soft": p.accentSoft,
        };
        Object.entries(vars).forEach(([k, v]) => modal.style.setProperty(k, v));
        if (trigger) {
            trigger.style.background = p.bg;
            trigger.style.borderColor = p.border;
            trigger.style.color = p.text;
            trigger.style.boxShadow = `0 6px 20px rgba(0,0,0,.35)`;
        }
    }
    document
        .querySelectorAll(".cc-theme-btn")
        .forEach((b) => b.classList.toggle("active", b.dataset.theme === id));
}

/* ===== HTML ===== */
function modalHtml() {
    return `<div id="${ID.modal}" class="cc-modal">
        <div class="cc-header"><div class="cc-title"><strong>${t("extensionName")}</strong><span>${t("workspace.desc")}</span></div><button id="${ID.close}" class="cc-close-btn">×</button></div>
        <nav class="cc-tabs"><button class="cc-tab active" data-cc-tab="workspace">${t("workspace.title")}</button><button class="cc-tab" data-cc-tab="summary">${t("segments.title")}</button><button class="cc-tab" data-cc-tab="settings">${t("settings.title")}</button></nav>
        <div class="cc-body">${workspacePage()}${summaryPage()}${settingsPage()}</div></div>`;
}
function workspacePage() {
    return `<section class="cc-page active" data-cc-page="workspace">
    <div class="cc-card" id="cc-automation-status" aria-live="polite">
        <div class="cc-card-head"><strong>${t("automation.title")}</strong><span id="cc-automation-state"></span></div>
        <div id="cc-automation-next" class="cc-hint"></div><div id="cc-automation-reason" class="cc-hint"></div>
        <div class="cc-actions"><button id="cc-automation-pause" class="cc-btn">${t("automation.pause")}</button><button id="cc-automation-resume" class="cc-btn">${t("automation.resume")}</button><button id="cc-automation-recover" class="cc-btn">${t("automation.recover")}</button><button id="cc-automation-undo" class="cc-btn">${t("automation.undo")}</button></div>
    </div>
    <div class="cc-card"><div class="cc-g3">
        <label class="cc-field"><span>${t("workspace.rangeStart")}</span><input id="cc-range-start" class="cc-input" type="number" min="1" step="1"></label>
        <label class="cc-field"><span>${t("workspace.rangeEnd")}</span><input id="cc-range-end" class="cc-input" type="number" min="1" step="1"></label>
        <label class="cc-field"><span>${t("workspace.defaultRangeSize")}</span><input id="cc-default-range-size" class="cc-input" type="number" min="1" max="200" step="1"></label>
    </div><div class="cc-hint">${t("workspace.rangeHint")}</div></div>
    <div class="cc-card"><label class="cc-field"><span>${t("workspace.filterFragments")}</span><textarea id="cc-summary-filter-fragments" class="cc-textarea" rows="3" placeholder="${t("workspace.filterFragmentsPlaceholder")}"></textarea></label><div class="cc-hint">${t("workspace.filterHint")}</div></div>
    <div class="cc-actions"><button id="cc-fill-next-range" class="cc-btn">${t("workspace.fillRange")}</button><button id="cc-generate-draft" class="cc-btn">${t("workspace.generateDraft")}</button><button id="cc-approve-draft" class="cc-btn">${t("workspace.approveDraft")}</button><button id="cc-reject-draft" class="cc-btn">${t("workspace.rejectDraft")}</button><button id="cc-save-settings" class="cc-btn">${t("workspace.saveSettings")}</button></div>
    <div class="cc-card cc-pre" id="cc-draft-preview">${t("workspace.noDraft")}</div>
</section>`;
}
function summaryPage() {
    return `<section class="cc-page" data-cc-page="summary">
    <div id="cc-status-box" class="cc-card"></div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("inject.title")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-hint">${t("inject.strategyDesc")}</div>
        <div class="cc-inject-row">
            <label class="cc-field-row"><input id="cc-auto-inject" type="checkbox"><span>${t("inject.enable")}</span></label>
            <div class="cc-hint" style="margin:0;padding-left:26px">${t("inject.enableDesc")}</div>
        </div>
        <div class="cc-g2" style="margin-top:12px">
            <label class="cc-field"><span>${t("inject.position")}</span>
                <select id="cc-inject-position" class="cc-input">
                    <option value="2">${t("inject.positionBefore")}</option>
                    <option value="0">${t("inject.positionAfter")}</option>
                    <option value="1">${t("inject.positionChat")}</option>
                </select>
                <div class="cc-hint" id="cc-inject-position-hint"></div>
                <div class="cc-hint cc-warning" id="cc-inject-position-unsupported" hidden></div>
            </label>
            <label class="cc-field"><span>${t("inject.role")}</span>
                <select id="cc-inject-role" class="cc-input">
                    <option value="0">${t("inject.roleSystem")}</option>
                    <option value="1">${t("inject.roleUser")}</option>
                    <option value="2">${t("inject.roleAssistant")}</option>
                </select>
            </label>
        </div>
        <div class="cc-g2" style="margin-top:10px">
            <label class="cc-field"><span>${t("inject.depth")}</span>
                <select id="cc-inject-depth-mode" class="cc-input">
                    <option value="manual">${t("inject.depthModeManual")}</option>
                    <option value="auto">${t("inject.depthModeAuto")}</option>
                </select>
                <input id="cc-inject-depth" class="cc-input" type="number" min="0" max="999" step="1">
                <div class="cc-hint">${t("inject.depthDesc")}</div>
                <div class="cc-hint cc-warning" id="cc-inject-depth-auto-note" hidden></div>
                <div class="cc-hint" id="cc-inject-depth-floor-hint" hidden></div>
            </label>
            <label class="cc-field"><span>${t("inject.wrapTag")}</span>
                <input id="cc-inject-wrap-tag" class="cc-input" type="text" placeholder="${t("inject.wrapTagPlaceholder")}">
                <div class="cc-hint">${t("inject.wrapTagDesc")}</div>
            </label>
        </div>
        <div class="cc-inject-note">${t("inject.attentionNote")}</div>
        </div>
    </div>
    <div id="cc-segment-list">${t("segments.empty")}</div>
</section>`;
}
function settingsPage() {
    const tb = Object.keys(THEMES)
        .map((id) => {
            const label =
                id === "auto" ? "Auto" : id[0].toUpperCase() + id.slice(1);
            const p = THEMES[id];
            const sw = p
                ? `background:linear-gradient(135deg,${p.surface},${p.bg});border:1px solid ${p.border};`
                : `background:transparent;border:1px dashed currentColor;`;
            return `<button class="cc-theme-btn${currentThemeId === id ? " active" : ""}" data-theme="${id}"><span class="cc-theme-swatch" style="${sw}"></span><span class="cc-theme-label">${label}</span></button>`;
        })
        .join("");
    return `<section class="cc-page" data-cc-page="settings">
    <div class="cc-card cc-collapsible" id="cc-automation-settings">
        <div class="cc-card-head cc-automation-heading">
            <div class="cc-automation-title"><strong>${t("automation.title")}</strong><button type="button" id="cc-automation-help" class="cc-btn cc-btn-sm" aria-haspopup="dialog">${t("automation.help.button")}</button></div>
            <button type="button" id="cc-automation-toggle" class="cc-collapse-toggle" aria-label="${t("automation.toggleLabel")}" aria-expanded="true" aria-controls="cc-automation-body"><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></button>
        </div>
        <div class="cc-collapse-body" id="cc-automation-body">
            <div class="cc-hint">${t("automation.scope")}</div>
            <label class="cc-field"><span>${t("automation.mode")}</span><select id="cc-automation-mode" class="cc-input"><option value="manual">${t("automation.mode.manual")}</option><option value="draft">${t("automation.mode.draft")}</option><option value="auto-approve">${t("automation.mode.auto-approve")}</option></select></label>
            <div id="cc-automation-options" class="cc-g2">
                <label class="cc-field"><span>${t("automation.batchSize")}</span><input id="cc-automation-batch" class="cc-input" type="number" min="1" step="1" required></label>
                <label class="cc-field"><span>${t("automation.keepRecent")}</span><input id="cc-automation-keep" class="cc-input" type="number" min="1" step="1" required></label>
            </div>
            <label class="cc-field-row" id="cc-automation-hide-row"><input id="cc-automation-hide" type="checkbox"><span>${t("automation.hide")}</span></label>
            <div id="cc-automation-profile" class="cc-hint"></div>
            <div class="cc-hint">${t("automation.hint")}</div>
                                <div class="cc-actions" style="display: flex; flex-direction: column; gap: 8px; margin-top: 10px;">
                    <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 4px 0;">
                        <input type="checkbox" id="cc-skip-zero-floor">
                        <span style="font-weight: 500;">跳过第 0 楼 (忽略开场白)</span>
                    </label>
                    <button id="cc-automation-save" class="cc-btn cc-btn-accent" style="width: 100%;">${t("automation.save")}</button>
                </div>
            </div>
        </div> <!-- 👈 这个 </div> 极其关键！它必须关掉外层自动化卡片！ -->
    <div class="cc-group cc-group-collapsed" data-cc-group="basic">
        <button type="button" class="cc-group-head" aria-expanded="false"><span class="cc-group-name">${t("settings.groupBasic")}</span><i class="fa-solid fa-chevron-down cc-group-chevron"></i></button>
        <div class="cc-group-body">
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>主题</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body"><div class="cc-theme-grid">${tb}</div></div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("reminder.settings.title")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <label class="cc-field-row"><input id="cc-review-reminder" type="checkbox"><span>${t("reminder.settings.review")}</span></label>
        <label class="cc-field"><span>${t("reminder.settings.fusion")}</span><input id="cc-fusion-reminder-threshold" class="cc-input" type="number" min="0" step="1"></label>
        <div class="cc-hint">${t("reminder.settings.hint")}</div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>API</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-g2"><label class="cc-field"><span>${t("settings.providerMode")}</span><select id="cc-provider-mode" class="cc-input"><option value="shared-api">${t("settings.providerModeShared")}</option><option value="independent-api">${t("settings.providerModeIndependent")}</option></select></label><label class="cc-field"><span>${t("settings.apiProfile")}</span><select id="cc-api-profile-select" class="cc-input"><option value="">${t("settings.apiProfileManual")}</option></select></label></div>
        <div class="cc-g2"><label class="cc-field"><span>${t("settings.apiUrl")}</span><input id="cc-provider-url" class="cc-input" type="text" placeholder="https://..."></label><label class="cc-field"><span>${t("settings.apiKey")}</span><input id="cc-provider-key" class="cc-input" type="password"></label></div>
        <div class="cc-g2"><label class="cc-field"><span>${t("settings.model")}</span><div class="cc-input-row"><input id="cc-provider-model" class="cc-input" type="text"><button id="cc-fetch-models" class="cc-btn cc-btn-sm" title="Fetch Models"><i class="fa-solid fa-rotate"></i></button></div></label><label class="cc-field"><span>&nbsp;</span><select id="cc-model-list" class="cc-input" style="display:none;"></select></label></div>
        <div class="cc-actions"><button id="cc-api-save" class="cc-btn">${t("settings.apiSave")}</button><button id="cc-api-profile-save" class="cc-btn">${t("settings.apiProfileSave")}</button><button id="cc-api-profile-delete" class="cc-btn">${t("settings.apiProfileDelete")}</button></div>
        </div>
    </div>
    </div>
    </div>
    <div class="cc-group cc-group-collapsed" data-cc-group="summary">
        <button type="button" class="cc-group-head" aria-expanded="false"><span class="cc-group-name">${t("settings.groupSummary")}</span><i class="fa-solid fa-chevron-down cc-group-chevron"></i></button>
        <div class="cc-group-body">
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.tokenControl")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-g2">
            <label class="cc-field"><span>${t("settings.summaryResponseLength")}</span><input id="cc-summary-response-length" class="cc-input" type="number" min="0" step="1"></label>
            <label class="cc-field"><span>${t("settings.fusionResponseLength")}</span><input id="cc-fusion-response-length" class="cc-input" type="number" min="0" step="1"></label>
        </div>
        <div class="cc-hint">${t("settings.responseLengthHint")}</div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.promptProfile")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-g2"><label class="cc-field"><span>${t("settings.promptProfile")}</span><select id="cc-prompt-profile" class="cc-input"></select></label></div>
        <div class="cc-actions"><button id="cc-prompt-profile-save" class="cc-btn">${t("settings.promptProfileSave")}</button><button id="cc-prompt-profile-save-as" class="cc-btn">${t("settings.promptProfileSaveAs")}</button><button id="cc-prompt-profile-delete" class="cc-btn">${t("settings.promptProfileDelete")}</button></div>
        <div id="cc-prompt-editor-note" class="cc-prompt-note"></div><div class="cc-hint">${t("settings.promptHintNewUser")}</div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.systemPrompt")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <label class="cc-field"><span>${t("settings.systemPrompt")}</span><textarea id="cc-prompt-system" class="cc-textarea" rows="10"></textarea></label>
        <label class="cc-field"><span>${t("settings.userTemplate")}</span><textarea id="cc-prompt-user-template" class="cc-textarea" rows="10"></textarea></label>
        <div class="cc-hint">${t("settings.promptVariableHint")}</div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.stylePatch")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-g2">
            <label class="cc-field"><span>当前补丁</span><select id="cc-style-patch" class="cc-input"></select></label>
        </div>
        <div class="cc-patch-desc" id="cc-style-patch-desc"></div>
        <label class="cc-field" style="margin-top:10px"><span>补丁提示词正文</span><textarea id="cc-style-patch-text" class="cc-textarea" rows="8" placeholder="留空 = 不使用风格补丁"></textarea></label>
        <div class="cc-actions">
            <button id="cc-style-patch-save" class="cc-btn">${t("settings.promptProfileSave")}</button>
            <button id="cc-style-patch-save-as" class="cc-btn">${t("settings.promptProfileSaveAs")}</button>
            <button id="cc-style-patch-delete" class="cc-btn">${t("settings.promptProfileDelete")}</button>
            <button id="cc-style-patch-reset" class="cc-btn">恢复默认</button>
        </div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.fanficPatch")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-inject-row">
            <label class="cc-field-row"><input id="cc-fanfic-patch" type="checkbox"><span>启用同人二创补丁</span></label>
            <div class="cc-hint" style="margin:0;padding-left:26px">当剧情与原作不同时以当前聊天为准，适用于 AU、私设、魔改世界观。</div>
        </div>
        <label class="cc-field" style="margin-top:10px"><span>补丁提示词正文</span><textarea id="cc-fanfic-patch-text" class="cc-textarea" rows="6"></textarea></label>
        <div class="cc-actions">
            <button id="cc-fanfic-patch-save" class="cc-btn">保存修改</button>
            <button id="cc-fanfic-patch-reset" class="cc-btn">恢复默认</button>
        </div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.contentCompatibilityPatch")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-inject-row">
            <label class="cc-field-row"><input id="cc-content-compatibility-patch" type="checkbox"><span>${t("settings.contentCompatibilityEnable")}</span></label>
            <div class="cc-hint" style="margin:0;padding-left:26px">${t("settings.contentCompatibilityHint")}</div>
        </div>
        <label class="cc-field" style="margin-top:10px"><span>${t("settings.contentCompatibilityText")}</span><textarea id="cc-content-compatibility-patch-text" class="cc-textarea" rows="10"></textarea></label>
        <div class="cc-actions">
            <button id="cc-content-compatibility-patch-save" class="cc-btn">${t("settings.contentCompatibilitySave")}</button>
            <button id="cc-content-compatibility-patch-reset" class="cc-btn">${t("settings.contentCompatibilityReset")}</button>
        </div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.fusionSystem")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-hint">${t("settings.fusionHint")}</div>
        <label class="cc-field"><span>${t("settings.fusionSystem")}</span><textarea id="cc-fusion-system" class="cc-textarea" rows="6"></textarea></label>
        <label class="cc-field"><span>${t("settings.fusionUserTemplate")}</span><textarea id="cc-fusion-user-template" class="cc-textarea" rows="6"></textarea></label>
        <div class="cc-actions">
            <button id="cc-fusion-save" class="cc-btn">${t("settings.fusionSave")}</button>
            <button id="cc-fusion-reset" class="cc-btn">${t("settings.fusionReset")}</button>
        </div>
        </div>
    </div>
    </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.requestLog")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-hint">${t("settings.requestLogHint")}</div>
        <div id="cc-request-log" class="cc-reqlog">${t("settings.requestLogEmpty")}</div>
        <div class="cc-actions">
            <button id="cc-request-log-copy" class="cc-btn">${t("settings.requestLogCopy")}</button>
            <button id="cc-request-log-clear" class="cc-btn">${t("settings.requestLogClear")}</button>
        </div>
        </div>
    </div>
</section>`;
}

/* ===== Chrome binding ===== */
function bindPanelChrome() {
    document.getElementById(ID.close)?.addEventListener("click", closePanel);
    document
        .getElementById(ID.overlay)
        ?.addEventListener("cancel", (event) => event.preventDefault());
    // Sidebar events are bound by settings-ui.js after loading settings.html
    document.querySelectorAll(".cc-tab").forEach((tab) => {
        tab.addEventListener("click", () => {
            const tgt = tab.dataset.ccTab;
            if (!tgt) return;
            document
                .querySelectorAll(".cc-tab")
                .forEach((t) => t.classList.remove("active"));
            document
                .querySelectorAll(".cc-page")
                .forEach((p) => p.classList.remove("active"));
            tab.classList.add("active");
            document
                .querySelector(`.cc-page[data-cc-page="${tgt}"]`)
                ?.classList.add("active");
            if (tgt === "settings") renderRequestLog();
        });
    });
    document.querySelectorAll(".cc-theme-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            applyTheme(btn.dataset.theme);
            updateSettings({ themeId: btn.dataset.theme });
        });
    });
    // Collapsible cards
    document.querySelectorAll(".cc-collapse-toggle").forEach((toggle) => {
        toggle.addEventListener("click", () => {
            const card = toggle.closest(".cc-collapsible");
            if (card) card.classList.toggle("cc-collapsed");
        });
    });
    // 设置页的两大分组（默认收起）
    document.querySelectorAll(".cc-group-head").forEach((head) => {
        head.addEventListener("click", () => {
            const group = head.closest(".cc-group");
            if (!group) return;
            const collapsed = group.classList.toggle("cc-group-collapsed");
            head.setAttribute("aria-expanded", String(!collapsed));
        });
    });
    // Style patch visual description
    document
        .getElementById("cc-style-patch")
        ?.addEventListener("change", updateStylePatchDesc);
    setTimeout(updateStylePatchDesc, 100);
    bindRequestLog();
    document
        .getElementById("cc-fetch-models")
        ?.addEventListener("click", async () => {
            const { fetchAvailableModels, notify } =
                await import("../utils.js");
            const url = document.getElementById("cc-provider-url")?.value,
                key = document.getElementById("cc-provider-key")?.value;
            const mi = document.getElementById("cc-provider-model"),
                ml = document.getElementById("cc-model-list");
            try {
                const models = await fetchAvailableModels(url, key);
                if (!models.length) {
                    notify("warning", "未找到可用模型");
                    return;
                }
                if (ml) {
                    ml.innerHTML = models
                        .map((m) => `<option value="${m}">${m}</option>`)
                        .join("");
                    ml.style.display = "";
                    ml.value = mi?.value || models[0];
                    if (mi) {
                        mi.value = ml.value;
                        mi.dispatchEvent(
                            new Event("change", { bubbles: true }),
                        );
                    }
                    ml.onchange = () => {
                        if (mi) {
                            mi.value = ml.value;
                            mi.dispatchEvent(
                                new Event("change", { bubbles: true }),
                            );
                        }
                    };
                }
                notify("success", `获取到 ${models.length} 个模型`);
            } catch (err) {
                notify("error", `获取模型失败: ${err.message}`);
            }
        });
}

/* ===== 最近请求日志 ===== */
function formatLogTime(ms) {
    const d = new Date(ms);
    if (!Number.isFinite(d.getTime())) return "--:--:--";
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function formatLogSize(n) {
    const v = Number(n) || 0;
    if (!v) return "";
    return v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v);
}

function bindRequestLog() {
    document
        .getElementById("cc-request-log-copy")
        ?.addEventListener("click", async () => {
            const text = formatRequestLog();
            if (!text) {
                notify("warning", t("settings.requestLogEmpty"));
                return;
            }
            try {
                await navigator.clipboard.writeText(text);
                notify("success", t("settings.requestLogCopied"));
            } catch {
                notify("error", t("settings.requestLogCopyFailed"));
            }
        });
    document
        .getElementById("cc-request-log-clear")
        ?.addEventListener("click", () => {
            clearRequestLog();
            renderRequestLog();
        });
    renderRequestLog();
}

function renderRequestLog() {
    const box = document.getElementById("cc-request-log");
    if (!box) return;
    const list = getRequestLog();
    box.textContent = "";
    if (!list.length) {
        box.textContent = t("settings.requestLogEmpty");
        box.classList.add("cc-reqlog-empty");
        return;
    }
    box.classList.remove("cc-reqlog-empty");
    // 最新的排在最上面，一眼就能看到刚刚那次
    list.slice()
        .reverse()
        .forEach((item) => {
            const row = document.createElement("div");
            row.className = `cc-reqlog-row ${item.ok ? "cc-reqlog-ok" : "cc-reqlog-fail"}`;

            const head = document.createElement("div");
            head.className = "cc-reqlog-head";
            const meta = [
                formatLogTime(item.t),
                requestKindLabel(item.kind),
                `${((Number(item.ms) || 0) / 1000).toFixed(1)}s`,
            ];
            const inOut = [
                formatLogSize(item.promptChars)
                    ? `入 ${formatLogSize(item.promptChars)}`
                    : "",
                formatLogSize(item.replyChars)
                    ? `出 ${formatLogSize(item.replyChars)}`
                    : "",
            ].filter(Boolean);
            if (inOut.length) meta.push(inOut.join(" / "));
            if (item.model) meta.push(item.model);
            head.textContent = meta.join(" · ");
            row.appendChild(head);

            const state = document.createElement("div");
            state.className = "cc-reqlog-state";
            state.textContent = item.ok
                ? "成功"
                : `失败${item.code ? `（${item.code}）` : ""}`;
            row.appendChild(state);

            if (!item.ok && item.message) {
                const msg = document.createElement("div");
                msg.className = "cc-reqlog-msg";
                msg.textContent = item.message;
                row.appendChild(msg);
            }
            box.appendChild(row);
        });
}

const STYLE_PATCH_DESCS = {
    none: "不额外修改总结风格，使用主预设的默认输出。",
    "light-natural":
        "轻松自然 — 日常、玩笑、温馨场景保持轻松语气，不强行写得沉重冷硬。",
    "dense-archive":
        "细节存档 — 高保真详细记录，尽量多保留动作细节、对话核心和条件内容。",
    "plot-skeleton":
        "剧情骨架 — 突出推进链：情报、线索、任务、权力变化，跳过氛围和闲聊。",
    "rp-friendly":
        "续演友好 — 低存在感记录，只保留续写真正需要记住的信息，不压住角色表演。",
};

function updateStylePatchDesc() {
    const desc = document.getElementById("cc-style-patch-desc");
    if (!desc) return;
    const val = document.getElementById("cc-style-patch")?.value || "none";
    desc.textContent = STYLE_PATCH_DESCS[val] || "";
}

/* ===== Fullscreen editor (shared) ===== */

export function openFullscreenEditor(
    text,
    onApply,
    title = "全屏编辑",
    { search = false } = {},
) {
    const modal = document.getElementById(ID.modal);
    if (!modal) return;
    let overlay = modal.querySelector(".cc-fs-overlay");
    if (overlay) overlay.remove();

    const searchHtml = search
        ? `
        <div class="cc-fs-search">
            <input class="cc-input" data-cc-fs="search-input" type="text" placeholder="搜索…">
            <button class="cc-btn cc-btn-sm" data-cc-fs="search-prev" title="上一个"><i class="fa-solid fa-chevron-up"></i></button>
            <button class="cc-btn cc-btn-sm" data-cc-fs="search-next" title="下一个"><i class="fa-solid fa-chevron-down"></i></button>
            <span class="cc-search-count" data-cc-fs="search-count"></span>
        </div>`
        : "";

    overlay = document.createElement("div");
    overlay.className = "cc-fs-overlay";
    overlay.innerHTML = `
        <div class="cc-fs-header">
            <strong>${title}</strong>
            <div class="cc-fs-actions">
                <button class="cc-btn" data-cc-fs="cancel">取消</button>
                <button class="cc-btn cc-btn-accent" data-cc-fs="apply">应用</button>
            </div>
        </div>
        ${searchHtml}
        <textarea class="cc-textarea cc-fs-textarea"></textarea>
    `;
    modal.appendChild(overlay);
    const fsTA = overlay.querySelector(".cc-fs-textarea");
    fsTA.value = text;
    requestAnimationFrame(() => fsTA.focus());
    overlay
        .querySelector("[data-cc-fs=cancel]")
        .addEventListener("click", () => overlay.remove());
    overlay
        .querySelector("[data-cc-fs=apply]")
        .addEventListener("click", () => {
            if (onApply(fsTA.value) !== false) overlay.remove();
        });

    if (search) {
        bindFsSearch(overlay, fsTA);
    }
}

function bindFsSearch(overlay, ta) {
    const input = overlay.querySelector("[data-cc-fs=search-input]");
    const countEl = overlay.querySelector("[data-cc-fs=search-count]");
    if (!input) return;
    let lastText = "",
        lastPos = -1;

    const doSearch = (dir) => {
        const q = input.value.trim();
        if (!q) {
            lastPos = -1;
            lastText = "";
            if (countEl) countEl.textContent = "";
            return;
        }
        const tLow = ta.value.toLowerCase(),
            qLow = q.toLowerCase();
        const matches = [];
        let p = -1;
        while ((p = tLow.indexOf(qLow, p + 1)) !== -1) matches.push(p);
        if (!matches.length) {
            if (countEl) countEl.textContent = "无匹配";
            lastPos = -1;
            return;
        }
        if (q !== lastText) {
            lastPos = -1;
            lastText = q;
        }
        let idx;
        if (dir === "next") {
            idx = matches.findIndex((m) => m > lastPos);
            if (idx === -1) idx = 0;
        } else {
            idx = -1;
            for (let i = matches.length - 1; i >= 0; i--) {
                if (matches[i] < lastPos) {
                    idx = i;
                    break;
                }
            }
            if (idx === -1) idx = matches.length - 1;
        }
        lastPos = matches[idx];
        ta.focus();
        ta.setSelectionRange(lastPos, lastPos + q.length);
        // Scroll
        const mirror = document.createElement("div");
        const st = getComputedStyle(ta);
        mirror.style.cssText =
            "position:absolute;top:-9999px;left:-9999px;visibility:hidden;white-space:pre-wrap;word-wrap:break-word;overflow-wrap:break-word;";
        mirror.style.width = st.width;
        mirror.style.font = st.font;
        mirror.style.padding = st.padding;
        mirror.style.lineHeight = st.lineHeight;
        mirror.style.boxSizing = st.boxSizing;
        mirror.textContent = ta.value.substring(0, lastPos);
        const marker = document.createElement("span");
        marker.textContent = "|";
        mirror.appendChild(marker);
        document.body.appendChild(mirror);
        const markerTop = marker.offsetTop;
        document.body.removeChild(mirror);
        ta.scrollTop = Math.max(0, markerTop - ta.clientHeight / 3);
        if (countEl) countEl.textContent = `${idx + 1}/${matches.length}`;
    };

    input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            doSearch(e.shiftKey ? "prev" : "next");
        }
    });
    overlay
        .querySelector("[data-cc-fs=search-prev]")
        ?.addEventListener("click", () => doSearch("prev"));
    overlay
        .querySelector("[data-cc-fs=search-next]")
        ?.addEventListener("click", () => doSearch("next"));
}

function enhanceAllTextareas() {
    const modal = document.getElementById(ID.modal);
    if (!modal) return;
    // Only long-text textareas get the expand button
    const longTextIds = [
        "cc-cumulative-summary",
        "cc-prompt-system",
        "cc-prompt-user-template",
        "cc-style-patch-text",
        "cc-fanfic-patch-text",
        "cc-content-compatibility-patch-text",
        "cc-fusion-system",
        "cc-fusion-user-template",
    ];
    const searchIds = new Set(["cc-cumulative-summary"]);
    for (const id of longTextIds) {
        const ta = modal.querySelector(`#${id}`);
        if (!ta || ta.dataset.ccExpand === "bound") continue;
        ta.dataset.ccExpand = "bound";
        const btn = document.createElement("button");
        btn.className = "cc-fullscreen-btn";
        btn.title = "全屏编辑";
        btn.type = "button";
        btn.innerHTML = `<i class="fa-solid fa-expand"></i>`;
        btn.addEventListener("click", (e) => {
            e.preventDefault();
            const label =
                ta.closest(".cc-field")?.querySelector("span")?.textContent ||
                "全屏编辑";
            const useSearch = searchIds.has(id);
            const ownerChatKey = getCurrentChatKey();
            openFullscreenEditor(
                ta.value,
                (newText) => {
                    if (
                        !ta.isConnected ||
                        (useSearch && ownerChatKey !== getCurrentChatKey())
                    ) {
                        notify(
                            "error",
                            t("automation.reason.editor-target-changed"),
                        );
                        return false;
                    }
                    ta.value = newText;
                    ta.dispatchEvent(new Event("input", { bubbles: true }));
                    ta.dispatchEvent(new Event("change", { bubbles: true }));
                },
                label,
                { search: useSearch },
            );
        });
        ta.insertAdjacentElement("afterend", btn);
    }
}

// Re-export for segments-panel to call after dynamic render
export { enhanceAllTextareas };

/* ===== Drag ===== */
function makeDraggable(el, onClick) {
    let d = false,
        sx,
        sy,
        sl,
        st;
    el.addEventListener("pointerdown", (e) => {
        d = false;
        sx = e.clientX;
        sy = e.clientY;
        const r = el.getBoundingClientRect();
        sl = r.left;
        st = r.top;
        el.setPointerCapture(e.pointerId);
        e.preventDefault();
    });
    el.addEventListener("pointermove", (e) => {
        if (!el.hasPointerCapture(e.pointerId)) return;
        const dx = e.clientX - sx,
            dy = e.clientY - sy;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) d = true;
        if (d) {
            el.dataset.ccDragged = "1";
            el.style.transform = "none";
            el.style.left = `${sl + dx}px`;
            el.style.top = `${st + dy}px`;
            el.style.right = "auto";
            el.style.bottom = "auto";
        }
    });
    el.addEventListener("pointerup", (e) => {
        el.releasePointerCapture(e.pointerId);
        if (!d && onClick) onClick();
    });
}


function mobileViewportHeight() {
    const vv = globalThis.visualViewport;
    const h =
        vv?.height ||
        globalThis.innerHeight ||
        document.documentElement?.clientHeight ||
        0;
    return Math.max(0, Math.round(Number(h) || 0));
}

function positionTrigger(trigger, { force = false } = {}) {
    if (!trigger) {
        return;
    }

    if (!force && trigger.dataset.ccDragged === "1") {
        return;
    }

    const isMobile =
        globalThis.matchMedia?.("(max-width: 720px)")?.matches ||
        globalThis.innerWidth <= 720;
    trigger.style.left = "auto";
    trigger.style.transform = "none";

    if (isMobile) {
        // 手机端：右侧偏下（约视口 82% 高度）。
        // 这里用像素而不是百分比/calc：F12 设备模拟、缩放、横竖屏切换时
        // 百分比在个别环境下会解析成 0，按钮就跑到屏幕顶上了。
        const vh = mobileViewportHeight();
        const top = Math.max(96, Math.round(vh * 0.82) - 22);
        const set = (k, v) => trigger.style.setProperty(k, v, "important");
        set("position", "fixed");
        set("top", `${top}px`);
        set("bottom", "auto");
        set("right", "max(10px, env(safe-area-inset-right, 0px))");
        return;
    }

    trigger.style.top = "auto";
    trigger.style.right = "18px";
    trigger.style.bottom = "84px";
}

/* ===== CSS ===== */
function injectStyles() {
    if (document.getElementById(ID.style)) return;
    const s = document.createElement("style");
    s.id = ID.style;
    s.textContent = CSS;
    document.head.appendChild(s);
}

const CSS = `
/* Standalone reminder action; toastr provides the notice background. */
#toast-container .cc-reminder-toast{--cc-field:#121920;--cc-border:#435366;--cc-text:#eef3f7;--cc-accent:#e4b35d}
#toast-container .cc-reminder-toast .cc-reminder-view{min-height:34px;padding:6px 12px;margin-top:4px;border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-field);color:var(--cc-text);font:inherit;writing-mode:horizontal-tb;cursor:pointer}
#toast-container .cc-reminder-toast .cc-reminder-view:focus-visible{outline:2px solid var(--cc-accent);outline-offset:2px}
/* Trigger */
.cc-trigger{position:fixed;right:18px;bottom:84px;z-index:9000;width:44px;height:44px;border-radius:999px;border:1px solid #435366;background:#182028;color:#eef3f7;cursor:grab;box-shadow:0 6px 20px rgba(0,0,0,.35);touch-action:none;user-select:none;display:flex;align-items:center;justify-content:center;transition:box-shadow .2s}
.cc-trigger:hover{box-shadow:0 8px 28px rgba(0,0,0,.45)}.cc-trigger:active{cursor:grabbing}
.cc-trigger-core{width:100%;height:100%;display:inline-flex;align-items:center;justify-content:center;border-radius:inherit;font-size:15px}

/* Overlay */
.cc-overlay{position:fixed;inset:0;width:100vw;max-width:none;height:100dvh;max-height:none;margin:0;border:none;padding:14px;background:transparent;color:inherit;display:none;align-items:center;justify-content:center;box-sizing:border-box;overflow:visible}
.cc-overlay[open]{display:flex}
.cc-overlay::backdrop{background:rgba(0,0,0,.45);backdrop-filter:blur(6px)}
.cc-overlay.cc-dialog-fallback{z-index:2147483647;background:rgba(0,0,0,.45);backdrop-filter:blur(6px)}

/* Modal — plugin-owned default vars, overridden by theme inline styles */
.cc-modal{
    --cc-bg:#182028;--cc-surface:#232d39;--cc-field:#121920;
    --cc-border:#435366;--cc-text:#eef3f7;--cc-dim:#9eb0c3;
    --cc-accent:#e4b35d;--cc-accent-soft:rgba(228,179,93,.16);
    width:min(700px,calc(100vw - 28px));max-height:min(84dvh,calc(100dvh - 28px),880px);display:flex;flex-direction:column;overflow:hidden;position:relative;box-sizing:border-box;
    border:1px solid var(--cc-border);border-radius:18px;background:linear-gradient(180deg,var(--cc-surface) 0%,var(--cc-bg) 100%);
    color:var(--cc-text);box-shadow:0 20px 56px rgba(0,0,0,.5);font-family:inherit}

/* Header */
.cc-header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:16px 16px 12px;border-bottom:1px solid color-mix(in srgb,var(--cc-border) 60%,transparent);flex-shrink:0}
.cc-title{display:flex;flex-direction:column;gap:3px}.cc-title strong{font-size:17px;font-weight:700;letter-spacing:.02em}.cc-title span{font-size:12px;color:var(--cc-dim);line-height:1.4}
.cc-close-btn{width:34px;height:34px;border:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent);border-radius:12px;background:rgba(255,255,255,.04);color:var(--cc-text);font-size:18px;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0}.cc-close-btn:hover{opacity:.7}

/* Tabs */
.cc-tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding:10px 14px;border-bottom:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent);flex-shrink:0}
.cc-tab{border:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent);border-radius:12px;background:color-mix(in srgb,var(--cc-bg) 70%,transparent);color:var(--cc-text);min-height:38px;font-size:13px;font-weight:700;cursor:pointer;opacity:.6;transition:opacity .15s,background .15s}
.cc-tab:hover{opacity:.85}.cc-tab.active{border-color:color-mix(in srgb,var(--cc-accent) 45%,transparent);background:var(--cc-accent-soft);opacity:1}

/* Body */
.cc-body{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:14px;overscroll-behavior:contain}
.cc-page{display:none}.cc-page.active{display:block}

/* Card */
.cc-card{border:1px solid color-mix(in srgb,var(--cc-border) 45%,transparent);border-radius:14px;background:color-mix(in srgb,var(--cc-surface) 50%,transparent);padding:14px}
/* 设置分组：一张整卡，组头一行，展开后是行式条目（手机上一屏能看全） */
.cc-group{margin-top:12px;border:1px solid color-mix(in srgb,var(--cc-border) 45%,transparent);border-radius:14px;background:color-mix(in srgb,var(--cc-surface) 42%,transparent);overflow:hidden}
.cc-group-head{width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 14px;border:0;background:transparent;color:var(--cc-text);font:inherit;font-size:13.5px;font-weight:600;letter-spacing:.02em;cursor:pointer;text-align:left;-webkit-tap-highlight-color:transparent}
.cc-group-head:hover{background:color-mix(in srgb,var(--cc-accent) 8%,transparent)}
.cc-group-head:focus-visible{outline:2px solid var(--cc-accent);outline-offset:-2px}
.cc-group-name{display:inline-flex;align-items:center;gap:8px}
.cc-group-name::before{content:"";width:3px;height:13px;border-radius:2px;background:var(--cc-accent);opacity:.85}
.cc-group-chevron{font-size:11px;color:var(--cc-dim);transition:transform .2s ease}
.cc-group:not(.cc-group-collapsed) .cc-group-chevron{transform:rotate(180deg)}
.cc-group-body{display:flex;flex-direction:column;padding:0 8px 8px;border-top:1px solid color-mix(in srgb,var(--cc-border) 30%,transparent)}
.cc-group.cc-group-collapsed .cc-group-body{display:none}
.cc-group .cc-card{border:0;border-radius:10px;background:transparent;padding:4px 6px}
.cc-group .cc-card+.cc-card{border-top:1px solid color-mix(in srgb,var(--cc-border) 20%,transparent);margin-top:0}
.cc-group .cc-card-head{margin-bottom:0;padding:10px 8px;border-radius:9px}
.cc-group .cc-card-head.cc-collapse-toggle:hover{background:color-mix(in srgb,var(--cc-accent) 7%,transparent)}
.cc-group .cc-collapsible:not(.cc-collapsed) .cc-card-head{margin-bottom:8px}
.cc-group .cc-card-head strong{font-size:13px;font-weight:550}
.cc-group .cc-collapse-body{padding:0 2px}
.cc-card+.cc-card{margin-top:10px}
/* 设置页四个大块（自动化 / 基本 / 总结 / 最近请求）间距统一 */
.cc-page[data-cc-page="settings"]>.cc-card+.cc-card,
.cc-page[data-cc-page="settings"]>.cc-card+.cc-group,
.cc-page[data-cc-page="settings"]>.cc-group+.cc-group,
.cc-page[data-cc-page="settings"]>.cc-group+.cc-card{margin-top:12px}.cc-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}.cc-card-head strong{font-size:14px}
#cc-automation-options{margin-top:10px}#cc-automation-hide-row{margin-top:10px}#cc-automation-profile{overflow-wrap:anywhere;margin-top:10px}#cc-automation-status{margin-bottom:10px}#cc-automation-reason:empty{display:none}.cc-modal [hidden]{display:none!important}
#cc-automation-toggle{width:36px;min-height:36px;color:var(--cc-text);background:none;border:0;padding:0;flex-shrink:0}
.cc-automation-title{display:flex;align-items:center;gap:10px;min-width:0}.cc-automation-title .cc-btn{flex-shrink:0}
.cc-help-overlay{position:absolute;inset:0;z-index:12;display:flex;flex-direction:column;min-height:0;background:var(--cc-bg);color:var(--cc-text);border-radius:inherit;overflow:hidden}
.cc-help-header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 16px;border-bottom:1px solid var(--cc-border);flex-shrink:0}
.cc-help-header h2{font-size:16px;line-height:1.4;margin:0;color:var(--cc-text)}.cc-help-header .cc-btn{flex-shrink:0}
.cc-help-body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:16px;font-size:.9em;line-height:1.65;overflow-wrap:anywhere}
.cc-help-body section+section{margin-top:20px}.cc-help-body h3{font-size:1em;line-height:1.5;margin:0 0 6px;color:var(--cc-accent)}.cc-help-body p{margin:0;white-space:pre-line;color:var(--cc-text)}

/* Collapsible cards */
.cc-collapse-toggle{cursor:pointer;user-select:none}
.cc-collapse-icon{font-size:11px;color:var(--cc-dim);transition:transform .2s}
.cc-collapsible.cc-collapsed .cc-collapse-icon{transform:rotate(-90deg)}
.cc-collapsible.cc-collapsed .cc-collapse-body{display:none}

/* Patch description */
.cc-patch-desc{font-size:.84em;color:var(--cc-accent);line-height:1.5;margin-top:8px;min-height:1.3em}
.cc-patch-card{margin-top:10px;padding:10px 12px;border:1px solid color-mix(in srgb,var(--cc-border) 35%,transparent);border-radius:10px;background:color-mix(in srgb,var(--cc-field) 50%,transparent)}
.cc-pre{white-space:pre-wrap;font-size:.88em;line-height:1.6;min-height:50px}

/* Grid */
.cc-g2{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}.cc-g2+.cc-g2,.cc-g2+.cc-actions,.cc-g2+.cc-row{margin-top:10px}
.cc-g3{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.cc-grid-2col{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}

/* Fields */
.cc-field{display:flex;flex-direction:column;gap:5px}.cc-field>span{font-size:.88em;font-weight:600;color:var(--cc-dim)}
.cc-field+.cc-field{margin-top:10px}.cc-card>.cc-g2:first-child .cc-field,.cc-card>.cc-g3:first-child .cc-field,.cc-g2 .cc-field,.cc-g3 .cc-field{margin-top:0}
.cc-field-row{display:flex;align-items:center;gap:8px;cursor:pointer}.cc-field-row>span{font-size:.9em;font-weight:500;color:var(--cc-text)}
.cc-row{display:flex;flex-wrap:wrap;gap:14px;margin-top:10px}
.cc-input-row{display:flex;gap:6px;align-items:stretch}.cc-input-row .cc-input{flex:1;min-width:0}

/* ===== Inputs — use theme vars, !important to override ST globals ===== */
.cc-modal .cc-input{border:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent)!important;border-radius:12px!important;background:var(--cc-field)!important;color:var(--cc-text)!important;padding:9px 11px!important;min-height:38px;font-size:13px!important;font-family:inherit!important;width:100%;box-sizing:border-box}
.cc-modal .cc-textarea{border:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent)!important;border-radius:12px!important;background:var(--cc-field)!important;color:var(--cc-text)!important;padding:10px 12px!important;min-height:90px;resize:vertical;font-family:"SFMono-Regular","Menlo","Consolas",monospace!important;font-size:.85em!important;line-height:1.55;width:100%;box-sizing:border-box}
.cc-modal .cc-input::placeholder,.cc-modal .cc-textarea::placeholder{color:var(--cc-dim)!important;opacity:.82!important}
.cc-modal .cc-input:focus,.cc-modal .cc-textarea:focus{outline:none!important;border-color:color-mix(in srgb,var(--cc-accent) 70%,var(--cc-border))!important;box-shadow:0 0 0 2px var(--cc-accent-soft)!important}
.cc-modal .cc-input:disabled,.cc-modal .cc-input[readonly],.cc-modal .cc-textarea:disabled,.cc-modal .cc-textarea[readonly]{opacity:.72!important;cursor:not-allowed!important}
.cc-modal select.cc-input option{background:var(--cc-field)!important;color:var(--cc-text)!important}
.cc-modal input[type="checkbox"]{width:17px;height:17px;cursor:pointer;flex-shrink:0}

/* Buttons — force horizontal text */
.cc-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.cc-action-row{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.cc-btn{writing-mode:horizontal-tb!important;text-orientation:mixed!important;white-space:nowrap!important;word-break:keep-all!important;border:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent);border-radius:12px;background:color-mix(in srgb,var(--cc-field) 90%,transparent);color:var(--cc-text);min-height:36px;padding:8px 16px;font-size:13px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;transition:filter .12s}
.cc-btn:hover{filter:brightness(1.15)}.cc-btn:active{filter:brightness(.9)}.cc-btn:disabled{opacity:.4;cursor:default}
.cc-btn-accent{background:var(--cc-accent-soft);border-color:color-mix(in srgb,var(--cc-accent) 40%,transparent)}
.cc-btn-sm{min-height:36px;padding:6px 10px;min-width:auto}

/* Hints */
.cc-hint{font-size:.84em;color:var(--cc-dim);line-height:1.5;margin-top:6px}.cc-warning{color:#f0b35a}
.cc-reqlog{margin-top:8px;max-height:220px;overflow-y:auto;display:flex;flex-direction:column;gap:6px;font-size:.8em;-webkit-overflow-scrolling:touch}
.cc-reqlog-empty{color:var(--cc-dim);padding:6px 2px}
.cc-reqlog-row{padding:7px 9px;border-radius:10px;border:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent);background:color-mix(in srgb,var(--cc-field) 60%,transparent)}
.cc-reqlog-row.cc-reqlog-fail{border-color:color-mix(in srgb,#e06c6c 55%,transparent)}
.cc-reqlog-head{color:var(--cc-dim);word-break:break-all}
.cc-reqlog-state{margin-top:2px;font-weight:600}
.cc-reqlog-ok .cc-reqlog-state{color:var(--cc-accent)}
.cc-reqlog-fail .cc-reqlog-state{color:#e06c6c}
.cc-reqlog-msg{margin-top:2px;color:var(--cc-text);opacity:.85;word-break:break-all}
.cc-prompt-note{font-size:.84em;line-height:1.5;margin-top:8px}.cc-note-warning{color:#f0b35a}.cc-note-dirty{color:#ffdf80;font-weight:600}
.cc-segment-meta{font-size:.84em;color:var(--cc-dim);line-height:1.5;margin-bottom:10px}.cc-segment-summary{min-height:160px}
.cc-inject-row{display:flex;flex-direction:column;gap:4px}
.cc-inject-note{margin-top:12px;padding:10px 12px;border-radius:10px;background:var(--cc-accent-soft);border:1px solid color-mix(in srgb,var(--cc-accent) 25%,transparent);font-size:.82em;line-height:1.55;color:var(--cc-text)}

/* Search bar */
.cc-search-bar{display:flex;align-items:center;gap:6px;margin-top:10px;margin-bottom:6px}
.cc-search-bar .cc-input{flex:1;min-width:0;min-height:34px;font-size:12.5px}
.cc-search-bar .cc-btn-sm{min-height:34px;padding:4px 8px}
.cc-search-count{font-size:.82em;color:var(--cc-dim);white-space:nowrap;min-width:50px;text-align:center}
.cc-token-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px}
.cc-token-item{padding:10px 12px;border:1px solid color-mix(in srgb,var(--cc-border) 30%,transparent);border-radius:10px;background:color-mix(in srgb,var(--cc-field) 45%,transparent)}
.cc-token-item span{display:block;font-size:.82em;color:var(--cc-dim);margin-bottom:4px}
.cc-token-item strong{display:block;font-size:1em;font-weight:700;color:var(--cc-text)}
.cc-token-note{margin-top:10px;padding:10px 12px;border-radius:10px;background:color-mix(in srgb,var(--cc-field) 55%,transparent);border:1px solid color-mix(in srgb,var(--cc-border) 25%,transparent);font-size:.84em;line-height:1.55;color:var(--cc-text)}

/* Fullscreen expand button */
.cc-fullscreen-btn{position:absolute;top:8px;right:8px;width:30px;height:30px;border-radius:8px;border:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent);background:color-mix(in srgb,var(--cc-surface) 80%,transparent);color:var(--cc-dim);cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:12px;opacity:.5;transition:opacity .15s;z-index:1}
.cc-fullscreen-btn:hover{opacity:1}
.cc-ta-wrap{padding:0;position:relative}
.cc-field{position:relative}

/* Fullscreen overlay (inside modal) */
.cc-fs-overlay{position:absolute;inset:0;z-index:10;display:flex;flex-direction:column;background:var(--cc-bg);border-radius:18px;overflow:hidden}
.cc-fs-header{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 16px;border-bottom:1px solid color-mix(in srgb,var(--cc-border) 60%,transparent);flex-shrink:0}
.cc-fs-header strong{font-size:15px}
.cc-fs-actions{display:flex;gap:8px}
.cc-fs-search{display:flex;align-items:center;gap:6px;padding:8px 16px;border-bottom:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent);flex-shrink:0}
.cc-fs-search .cc-input{flex:1;min-width:0;min-height:32px;font-size:12.5px}
.cc-fs-search .cc-btn-sm{min-height:32px;padding:4px 8px}
.cc-fs-search .cc-search-count{font-size:.82em;color:var(--cc-dim);white-space:nowrap;min-width:50px;text-align:center}
.cc-fs-textarea{flex:1!important;min-height:0!important;border:none!important;border-radius:0!important;resize:none!important;padding:14px 16px!important;font-size:.9em!important;line-height:1.6!important}

/* Status panel */
.cc-status-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin-bottom:12px}
.cc-status-section{border:1px solid color-mix(in srgb,var(--cc-border) 35%,transparent);border-radius:12px;padding:10px 12px;background:color-mix(in srgb,var(--cc-field) 60%,transparent)}
.cc-status-heading{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--cc-accent);margin-bottom:8px}
.cc-status-row{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:3px 0;font-size:.88em}
.cc-status-row span{color:var(--cc-dim)}.cc-status-row strong{font-weight:600;font-size:.92em}
.cc-status-on{color:var(--cc-accent)}
.cc-status-floors{display:grid;grid-template-columns:repeat(2,1fr);gap:8px}
.cc-status-floor-item{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;padding:6px 10px;border:1px solid color-mix(in srgb,var(--cc-border) 30%,transparent);border-radius:10px;background:color-mix(in srgb,var(--cc-field) 40%,transparent);font-size:.84em}
.cc-status-floor-item span{color:var(--cc-dim);white-space:nowrap}
.cc-status-floor-value{font-family:inherit;font-weight:700;word-break:break-all;text-align:right;margin-left:auto;min-width:0}
.cc-status-floor-empty{color:color-mix(in srgb,var(--cc-dim) 70%,transparent);font-weight:600}
.cc-status-floor-range{color:var(--cc-text);padding:1px 7px;border:1px solid color-mix(in srgb,var(--cc-border) 42%,transparent);border-radius:999px;background:color-mix(in srgb,var(--cc-surface) 38%,transparent)}
.cc-status-floor-danger{color:var(--cc-accent);border-color:color-mix(in srgb,var(--cc-accent) 58%,var(--cc-border));background:var(--cc-accent-soft)}
.cc-status-floor-btn{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;padding:2px 9px;min-height:24px;border-radius:999px;border:1px solid color-mix(in srgb,var(--cc-accent) 42%,var(--cc-border));background:color-mix(in srgb,var(--cc-accent-soft) 80%,transparent);color:var(--cc-accent);font:inherit;font-size:.78em;font-weight:700;line-height:1.4;white-space:nowrap;cursor:pointer;transition:filter .15s ease,opacity .15s ease}
.cc-status-floor-btn:hover{filter:brightness(1.08)}
.cc-status-floor-btn:active{filter:brightness(.94)}
.cc-status-floor-btn:disabled{opacity:.6;cursor:default;filter:none}

/* 区间胶囊列表：多了自动换行，不再挤压右侧区块 */
.cc-status-floor-label{flex:0 0 auto;color:var(--cc-dim);white-space:nowrap}
.cc-status-floor-values{display:flex;flex-wrap:wrap;align-items:center;gap:4px;justify-content:flex-end;min-width:0;flex:1 1 auto}
.cc-status-floor-values .cc-status-floor-range{max-width:9em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-left:0;text-align:center}
.cc-status-floor-dup{border-style:dashed;border-color:color-mix(in srgb,var(--cc-accent) 70%,var(--cc-border));color:var(--cc-accent)}
.cc-status-floor-toggle{flex:0 0 auto;border:none;background:transparent;color:var(--cc-accent);font:inherit;font-size:.78em;font-weight:700;padding:1px 4px;border-radius:6px;cursor:pointer;line-height:1.5}
.cc-status-floor-toggle:hover{background:color-mix(in srgb,var(--cc-accent-soft) 70%,transparent)}

/* ===== 搜索行工具组（撤回 / 重做 / 扳手） ===== */
.cc-search-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.cc-search-input{flex:1 1 180px;min-width:120px;position:relative;display:flex;align-items:center}
.cc-search-input .cc-input{flex:1 1 auto;min-width:0;width:100%}
.cc-search-nav{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto}
.cc-undo-group{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;margin-left:auto}
.cc-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;border-radius:9px;border:1px solid color-mix(in srgb,var(--cc-border) 55%,transparent);background:color-mix(in srgb,var(--cc-field) 70%,transparent);color:var(--cc-text);font-size:14px;line-height:1;cursor:pointer;transition:background .15s ease,border-color .15s ease,opacity .15s ease}
.cc-icon-btn:hover:not(:disabled){border-color:color-mix(in srgb,var(--cc-accent) 55%,var(--cc-border));background:color-mix(in srgb,var(--cc-accent-soft) 60%,transparent)}
.cc-icon-btn:disabled{opacity:.38;cursor:default}
.cc-icon-btn.active{border-color:var(--cc-accent);color:var(--cc-accent);background:var(--cc-accent-soft)}

/* ===== 段落工具（扳手展开） ===== */
.cc-seg-tools{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:8px 10px;margin:6px 0 2px;border:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent);border-radius:10px;background:color-mix(in srgb,var(--cc-field) 45%,transparent)}
.cc-seg-tools[hidden]{display:none!important}
.cc-seg-tools-hint{font-size:.78em;color:var(--cc-dim)}
.cc-seg-tools-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;font-size:.82em;font-weight:700;flex:1 1 100%}
.cc-seg-tools-actions{display:flex;gap:6px;flex:1 1 100%;justify-content:flex-end}
.cc-seg-chips{display:flex;flex-wrap:wrap;gap:4px;flex:1 1 100%}
.cc-seg-chip{max-width:12em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 8px;border-radius:999px;border:1px solid color-mix(in srgb,var(--cc-border) 45%,transparent);background:color-mix(in srgb,var(--cc-surface) 40%,transparent);color:var(--cc-text);font:inherit;font-size:.78em;cursor:pointer}
.cc-seg-chip.selected{border-color:var(--cc-accent);color:var(--cc-accent);background:var(--cc-accent-soft)}
.cc-seg-chip-no{opacity:.6;margin-right:4px}
.cc-seg-chip-range{font-weight:600}

/* ===== 顶部提示条 ===== */
.cc-notice{display:flex;align-items:center;gap:8px;padding:8px 10px;margin:0 0 8px;border-radius:10px;font-size:.82em;line-height:1.5;border:1px solid color-mix(in srgb,var(--cc-border) 45%,transparent);background:color-mix(in srgb,var(--cc-field) 60%,transparent);color:var(--cc-text)}
.cc-notice-warn{border-color:color-mix(in srgb,var(--cc-accent) 50%,var(--cc-border));background:color-mix(in srgb,var(--cc-accent-soft) 55%,transparent)}
.cc-notice-danger{border-color:color-mix(in srgb,#d9534f 55%,var(--cc-border));background:color-mix(in srgb,#d9534f 14%,transparent)}
.cc-notice-text{flex:1 1 auto;min-width:0}
.cc-notice-action{flex:0 0 auto}

/* ===== 重复区间对比弹窗 ===== */
.cc-dup-overlay{position:absolute;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;padding:16px;background:color-mix(in srgb,var(--cc-bg) 72%,transparent);backdrop-filter:blur(3px);border-radius:inherit;overscroll-behavior:contain}
.cc-dup-overlay--fixed{position:fixed;z-index:2147483647;background:rgba(0,0,0,.45)}
.cc-dup-overlay--fixed .cc-dup-modal{background:#26221c;color:#f2ece0;border-color:#4a4436}
.cc-dup-overlay--fixed .cc-dup-modal .cc-btn,.cc-dup-overlay--fixed .cc-dup-modal .cc-dup-btn{color:#f2ece0;border-color:#4a4436}
.cc-modal.cc-dup-lock .cc-body{overflow:hidden}
.cc-dup-modal{display:flex;flex-direction:column;width:min(100%,880px);max-height:calc(100% - 32px);border-radius:16px;border:1px solid color-mix(in srgb,var(--cc-border) 60%,transparent);background:var(--cc-bg,var(--cc-surface));color:var(--cc-text);box-shadow:0 18px 48px rgba(0,0,0,.28);overflow:hidden}
.cc-dup-head{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent);font-size:.92em}
.cc-dup-progress{margin-left:auto;font-size:.82em;font-weight:600;color:var(--cc-dim)}
.cc-dup-close{flex:0 0 auto;width:28px;height:28px;border:none;border-radius:8px;background:transparent;color:var(--cc-dim);font-size:18px;line-height:1;cursor:pointer}
.cc-dup-close:hover{background:color-mix(in srgb,var(--cc-field) 80%,transparent);color:var(--cc-text)}
.cc-dup-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:8px 14px;border-bottom:1px solid color-mix(in srgb,var(--cc-border) 30%,transparent);font-size:.8em;color:var(--cc-dim)}
.cc-dup-perpage{display:inline-flex;align-items:center;gap:6px}
.cc-dup-perpage input{width:56px;padding:3px 6px;border-radius:7px;border:1px solid color-mix(in srgb,var(--cc-border) 55%,transparent);background:var(--cc-field);color:var(--cc-text);font:inherit}
.cc-dup-legend{display:inline-flex;gap:8px;margin-left:auto}
.cc-dup-mark{padding:1px 7px;border-radius:5px;font-size:.94em;background:color-mix(in srgb,#3fa45b 24%,transparent)}
.cc-dup-mark-b{background:color-mix(in srgb,#d9534f 22%,transparent)}
.cc-dup-body{flex:1 1 auto;min-height:0;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.cc-dup-foot{display:flex;justify-content:flex-end;gap:8px;padding:10px 14px;border-top:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent)}
.cc-dup-pager{display:flex;align-items:center;justify-content:center;gap:8px;font-size:.8em;color:var(--cc-dim)}
.cc-dup-card{border:1px solid color-mix(in srgb,var(--cc-border) 45%,transparent);border-radius:12px;padding:10px;background:color-mix(in srgb,var(--cc-field) 40%,transparent)}
.cc-dup-card.is-resolved{border-color:color-mix(in srgb,var(--cc-accent) 45%,var(--cc-border));background:color-mix(in srgb,var(--cc-accent-soft) 28%,transparent)}
.cc-dup-card-head{display:flex;align-items:center;gap:8px;font-size:.82em;margin-bottom:8px;color:var(--cc-dim)}
.cc-dup-badge{padding:1px 8px;border-radius:999px;font-size:.9em;font-weight:700;border:1px solid color-mix(in srgb,var(--cc-accent) 50%,var(--cc-border));color:var(--cc-accent);background:var(--cc-accent-soft)}
.cc-dup-range{font-weight:600;color:var(--cc-text)}
.cc-dup-count{opacity:.7}
.cc-dup-done{margin-left:auto;font-weight:700;color:var(--cc-accent)}
.cc-dup-cols{display:grid;grid-template-columns:1fr 1fr;gap:10px;align-items:start}
.cc-dup-col{display:flex;flex-direction:column;gap:6px;min-width:0;border:1px solid color-mix(in srgb,var(--cc-border) 30%,transparent);border-radius:10px;padding:8px;background:color-mix(in srgb,var(--cc-surface) 30%,transparent)}
.cc-dup-col-head{display:flex;align-items:center;gap:6px;font-size:.76em;color:var(--cc-dim)}
.cc-dup-text{margin:0;max-height:200px;overflow:auto;font-size:.8em;line-height:1.6;white-space:pre-wrap;word-break:break-word;color:var(--cc-text);cursor:text;border:1px dashed transparent;border-radius:8px;padding:4px 6px;transition:border-color .15s ease,background .15s ease}
.cc-dup-text:hover{border-color:color-mix(in srgb,var(--cc-accent) 40%,transparent);background:color-mix(in srgb,var(--cc-accent-soft) 18%,transparent)}
.cc-dup-text ins{background:color-mix(in srgb,#3fa45b 26%,transparent);text-decoration:none;border-radius:3px}
.cc-dup-text del{background:color-mix(in srgb,#d9534f 24%,transparent);text-decoration:none;border-radius:3px;opacity:.85}
.cc-dup-editor{width:100%;min-height:170px;padding:8px;border-radius:8px;border:1px solid color-mix(in srgb,var(--cc-border) 55%,transparent);background:var(--cc-field);color:var(--cc-text);font:inherit;font-size:.8em;line-height:1.6;resize:vertical}
.cc-dup-edit-actions,.cc-dup-card-actions,.cc-dup-col-foot,.cc-dup-merge-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.cc-dup-card-actions{margin-top:8px}
.cc-dup-btn{padding:4px 11px;min-height:28px;border-radius:8px;border:1px solid color-mix(in srgb,var(--cc-border) 60%,transparent);background:color-mix(in srgb,var(--cc-field) 75%,transparent);color:var(--cc-text);font:inherit;font-size:.78em;font-weight:600;cursor:pointer;transition:filter .15s ease}
.cc-dup-btn:hover{filter:brightness(1.07)}
.cc-dup-btn-primary{border-color:color-mix(in srgb,var(--cc-accent) 55%,var(--cc-border));color:var(--cc-accent);background:var(--cc-accent-soft)}
.cc-dup-link{border:none;background:transparent;color:var(--cc-accent);font:inherit;font-size:.94em;font-weight:600;cursor:pointer;padding:0 2px;margin-left:auto}
.cc-dup-kept{margin-top:6px;padding:8px;border-radius:8px;font-size:.8em;line-height:1.6;white-space:pre-wrap;word-break:break-word;max-height:120px;overflow:auto;background:color-mix(in srgb,var(--cc-surface) 45%,transparent);border:1px solid color-mix(in srgb,var(--cc-border) 25%,transparent)}
.cc-dup-merge{margin-top:8px;padding:8px;border-radius:10px;border:1px dashed color-mix(in srgb,var(--cc-accent) 45%,var(--cc-border));background:color-mix(in srgb,var(--cc-accent-soft) 30%,transparent);display:flex;flex-direction:column;gap:6px}
.cc-dup-merge-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;font-size:.8em;font-weight:700}
.cc-dup-merge-view{min-height:120px;background:var(--cc-field);border-color:color-mix(in srgb,var(--cc-border) 40%,transparent);border-style:solid}

/* ===== 体检面板 ===== */
.cc-health{margin-bottom:12px;padding:10px 12px;border-radius:12px;border:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent);background:color-mix(in srgb,var(--cc-field) 55%,transparent)}
.cc-health-head{display:flex;align-items:center;gap:8px;font-size:.84em;font-weight:600;color:var(--cc-text)}
.cc-health-dot{flex:0 0 auto;width:8px;height:8px;border-radius:999px;background:currentColor;box-shadow:0 0 0 3px color-mix(in srgb,currentColor 18%,transparent)}
.cc-health-dot.ok{color:#4f9d6b}
.cc-health-dot.warn{color:#c9973f}
.cc-health-dot.danger{color:#c0503f}
.cc-health-title{flex:1 1 auto;min-width:0;line-height:1.5}
.cc-health-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;padding-top:8px;border-top:1px dashed color-mix(in srgb,var(--cc-border) 35%,transparent)}
.cc-health-icon{flex:0 0 auto;width:3px;align-self:stretch;min-height:16px;border-radius:999px;background:color-mix(in srgb,var(--cc-dim) 45%,transparent)}
.cc-health-row[data-sev="danger"] .cc-health-icon{background:#c0503f}
.cc-health-row[data-sev="warning"] .cc-health-icon{background:#c9973f}
.cc-health-text{flex:1 1 150px;min-width:0;font-size:.8em;line-height:1.55;color:var(--cc-dim)}
.cc-health-row .cc-status-floor-btn{margin-left:auto}
.cc-health-fold{margin-top:8px;padding:2px 0;border:none;background:transparent;color:var(--cc-dim);font:inherit;font-size:.78em;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.cc-health-fold:hover{color:var(--cc-accent)}
/* 顺序软锁：第一项实心主按钮，排队项描边弱化，但都点得动 */
.cc-health-row[data-next="1"] .cc-health-icon{background:var(--cc-accent)}
.cc-health-row .cc-status-floor-btn.is-next{border-color:var(--cc-accent);background:var(--cc-accent);color:color-mix(in srgb,var(--cc-bg) 88%,#000);box-shadow:0 2px 8px color-mix(in srgb,var(--cc-accent) 26%,transparent)}
.cc-health-row[data-next="0"] .cc-status-floor-btn{background:transparent;opacity:.76}
.cc-health-row[data-next="0"] .cc-status-floor-btn:hover{opacity:1}
.cc-health-info[hidden]{display:none!important}

/* 选中色改用主题黄，替换浏览器默认蓝 */
#cc-cumulative-summary::selection,.cc-textarea::selection{background:color-mix(in srgb,#e2b256 40%,transparent);color:inherit}
#cc-cumulative-summary::-moz-selection,.cc-textarea::-moz-selection{background:color-mix(in srgb,#e2b256 40%,transparent);color:inherit}

/* Theme grid */
.cc-theme-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(100px,1fr));gap:8px}
.cc-theme-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;border:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent);border-radius:12px;padding:8px 10px;background:color-mix(in srgb,var(--cc-field) 90%,transparent);color:var(--cc-text);cursor:pointer;min-height:36px;transition:border-color .15s}
.cc-theme-btn.active{border-color:var(--cc-accent);background:var(--cc-accent-soft)}.cc-theme-btn:hover{filter:brightness(1.1)}
.cc-theme-swatch{width:16px;height:16px;border-radius:999px;flex-shrink:0}.cc-theme-label{font-size:12px;font-weight:600}

/* Sidebar */
.cc-sb-row{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px}
.cc-sb-check{display:flex;flex-direction:column;gap:4px;padding:6px 0}
.cc-sb-check-label{display:flex;align-items:center;gap:8px;font-weight:600;font-size:.92em;cursor:pointer}
.cc-sb-check-desc{font-size:.82em;opacity:.55;line-height:1.45;padding-left:26px}

/* ===== Tablet / constrained viewport ===== */
@media(max-width:1180px),(max-height:820px),(pointer:coarse){
    .cc-overlay{align-items:flex-start;justify-content:center;overflow-y:auto;padding:calc(env(safe-area-inset-top,0px) + 12px) max(12px, env(safe-area-inset-right,0px)) calc(env(safe-area-inset-bottom,0px) + 12px) max(12px, env(safe-area-inset-left,0px))}
    .cc-modal{max-height:calc(100dvh - env(safe-area-inset-top,0px) - env(safe-area-inset-bottom,0px) - 24px)}
}

/* ===== Mobile ===== */
@media(max-width:720px){
    .cc-trigger{right:max(10px, env(safe-area-inset-right, 0px));top:calc(82vh - 22px);top:calc(82dvh - 22px);bottom:auto}
    .cc-overlay{align-items:flex-start;justify-content:center;padding:calc(env(safe-area-inset-top,0px) + 8px) 10px 12px}
    /* 手机端整块垂直居中：内容超高时自动贴顶可滚，不会顶出屏幕 */
    .cc-modal{width:min(92vw,390px);max-height:min(84dvh,760px);border-radius:16px;margin-block:auto}
    .cc-header{position:sticky;top:0;z-index:2;padding:12px 12px 8px}
    .cc-body{padding:10px 10px calc(env(safe-area-inset-bottom,0px) + 12px)}
    .cc-tabs{gap:6px;padding:8px 10px}
    .cc-tab{min-height:34px;font-size:12px}
    .cc-g2,.cc-g3,.cc-grid-2col,.cc-status-floors,.cc-token-grid{grid-template-columns:1fr}
    .cc-status-grid{grid-template-columns:1fr}
    .cc-theme-grid{grid-template-columns:repeat(2,1fr)}
    .cc-card{padding:10px}
    .cc-actions,.cc-action-row{gap:6px}
    .cc-btn{padding:6px 12px;font-size:12px;min-height:32px}
    .cc-fs-overlay{border-radius:16px}
    .cc-fs-header{padding:10px 12px}
    .cc-fs-textarea{padding:10px 12px!important;font-size:.85em!important}
    .cc-fullscreen-btn{top:6px;right:6px;width:26px;height:26px;font-size:10px}
    .cc-search-bar{flex-wrap:wrap}
    .cc-search-bar .cc-input{min-width:100%;margin-bottom:4px}
    .cc-status-floor-item{font-size:.9em;padding:8px 10px}
    .cc-status-floor-btn{min-height:30px;padding:3px 11px;font-size:.82em}
    /* 移动端：搜索独占一行，工具组落到第二行右侧 */
    .cc-search-row{row-gap:6px}
    .cc-search-input{flex:1 1 100%;min-width:0}
    .cc-search-nav{margin-right:auto}
    .cc-undo-group{margin-left:auto}
    .cc-icon-btn{width:34px;height:34px}
    .cc-status-floor-values{justify-content:flex-start}
    .cc-status-floor-item{flex-wrap:wrap}
    .cc-status-floor-label{flex:1 1 100%}
    .cc-dup-pair{grid-template-columns:1fr}
    .cc-dup-cols{grid-template-columns:1fr}
    .cc-dup-modal{width:100%;max-height:92%;border-radius:16px 16px 0 0;border-bottom:none}
    .cc-dup-overlay{align-items:flex-end;padding:0}
    .cc-dup-foot{padding-bottom:calc(env(safe-area-inset-bottom,0px) + 10px)}
    .cc-dup-text{max-height:150px}
    .cc-dup-head{font-size:.88em}
    .cc-dup-body{padding:10px}
    .cc-dup-legend{display:none}
    /* 体检行：手机上按钮换到下一行，避免挤压文字 */
    .cc-health-row{gap:6px}
    .cc-health-text{flex:1 1 100%}
    .cc-health-row .cc-status-floor-btn{margin-left:0;min-height:30px}
    .cc-health{padding:10px}
}
`;
