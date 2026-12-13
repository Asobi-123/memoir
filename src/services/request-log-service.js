/**
 * 最近请求日志：只记"哪一次、什么时候、用了多久、成没成、为什么失败"，
 * 不保存任何提示词或总结正文（避免占用空间和泄露聊天内容）。
 *
 * 容量固定 8 条，存在 localStorage（约 1~2KB），手机上也几乎无感；
 * localStorage 不可用（隐私模式/沙箱）时自动退化成纯内存，不报错。
 */

const STORAGE_KEY = "memoir:requestLog:v1";
const MAX_ENTRIES = 8;

const KIND_LABELS = {
    manual: "手动总结",
    auto: "自动总结",
    fusion: "融合",
    summary: "总结",
};

export function requestKindLabel(kind) {
    const key = String(kind || "").trim();
    return KIND_LABELS[key] || key || "总结";
}

let entries = null;

function getStorage() {
    try {
        return globalThis.localStorage || null;
    } catch {
        return null;
    }
}

function load() {
    if (entries) return entries;
    entries = [];
    try {
        const raw = getStorage()?.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (Array.isArray(parsed)) {
            entries = parsed
                .filter((item) => item && typeof item === "object")
                .slice(-MAX_ENTRIES);
        }
    } catch {
        entries = [];
    }
    return entries;
}

function persist() {
    try {
        getStorage()?.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch {
        /* 存不下就只留内存，绝不让日志拖垮请求 */
    }
}

function short(text, max = 160) {
    const value = String(text ?? "").replace(/\s+/g, " ").trim();
    return value.length > max ? `${value.slice(0, max)}…` : value;
}

/**
 * 记一次请求。第一次调用是在请求结束后，参数都由调用方算好。
 * @param {{kind?: string, ok: boolean, ms?: number, model?: string,
 *          provider?: string, code?: string, message?: string,
 *          promptChars?: number, replyChars?: number}} input
 */
export function recordRequest(input = {}) {
    const list = load();
    list.push({
        t: Date.now(),
        kind: short(input.kind || "summary", 20),
        ok: input.ok === true,
        ms: Math.max(0, Math.round(Number(input.ms) || 0)),
        model: short(input.model || "", 48),
        provider: short(input.provider || "", 20),
        code: short(input.code || "", 40),
        message: short(input.message || "", 160),
        promptChars: Math.max(0, Math.round(Number(input.promptChars) || 0)),
        replyChars: Math.max(0, Math.round(Number(input.replyChars) || 0)),
    });
    while (list.length > MAX_ENTRIES) list.shift();
    persist();
}

export function getRequestLog() {
    return load().map((item) => ({ ...item }));
}

export function clearRequestLog() {
    entries = [];
    persist();
}

/** 给"复制"按钮用的纯文本，行数 ≤ 8，粘给谁都好读 */
export function formatRequestLog() {
    const list = load();
    if (!list.length) return "";
    return list
        .map((item) => {
            const time = new Date(item.t);
            const hh = String(time.getHours()).padStart(2, "0");
            const mm = String(time.getMinutes()).padStart(2, "0");
            const ss = String(time.getSeconds()).padStart(2, "0");
            const state = item.ok
                ? "ok"
                : `失败${item.code ? ` ${item.code}` : ""}`;
            const parts = [
                `${hh}:${mm}:${ss}`,
                requestKindLabel(item.kind),
                `${(item.ms / 1000).toFixed(1)}s`,
            ];
            if (item.model) parts.push(item.model);
            if (item.promptChars) parts.push(`入 ${item.promptChars} 字`);
            if (item.replyChars) parts.push(`出 ${item.replyChars} 字`);
            parts.push(state);
            if (!item.ok && item.message) parts.push(item.message);
            return parts.join(" · ");
        })
        .join("\n");
}