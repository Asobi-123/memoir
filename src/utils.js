/**
 * Normalize an API base URL to a full chat/completions endpoint.
 * Handles trailing slashes, partial paths, and v1 prefix.
 */
export function normalizeChatCompletionsUrl(apiUrl) {
    let value = String(apiUrl || "").trim();
    if (!value) {
        return value;
    }

    if (!value.endsWith("/")) {
        value += "/";
    }

    if (value.endsWith("/chat/completions/")) {
        return value.replace(/\/$/, "");
    }

    if (value.includes("/chat/completions")) {
        return value;
    }

    if (value.endsWith("/v1/")) {
        return `${value}chat/completions`;
    }

    return `${value}v1/chat/completions`;
}

/**
 * 去掉模型正文开头重复的总结标题行。
 * 融合压缩或部分模型会把「【累计总结】(楼 x-y)」这类标题一起吐出来，
 * 而调用方已经按记录补了「【第N次总结】(楼 x-y)」，不去掉就会多出一行。
 */
export function stripSummaryHeaderLines(body) {
    const lines = String(body || "")
        .replace(/\r\n/g, "\n")
        .split("\n");
    let index = 0;
    while (index < lines.length && !lines[index].trim()) {
        index++;
    }
    while (
        index < lines.length &&
        /^【\s*(?:累计总结|融合总结|第\s*-?\d+\s*次总结)\s*】/.test(
            lines[index].trim(),
        )
    ) {
        index++;
    }
    while (index < lines.length && !lines[index].trim()) {
        index++;
    }
    return lines.slice(index).join("\n").trim();
}

/**
 * Show a toast notification via SillyTavern's toastr.
 */
export function notify(type, message) {
    // 兼容原有的调用，但用我们自己的高定 DOM
    const toast = document.createElement("div");
    toast.className = "memoir-custom-toast";

    // 根据类型设置颜色
    let bgColor = "#3b82f6"; // 默认蓝
    if (type === "warning") bgColor = "#f59e0b"; // 黄
    if (type === "error") bgColor = "#ef4444"; // 红
    if (type === "success") bgColor = "#22c55e"; // 绿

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
        max-width: 90%;
        pointer-events: none;
        transition: opacity 0.5s;
        line-height: 1.5;
    `;
    toast.innerHTML = `<span>${message}</span>`;

    // 挂载并强行置顶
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

    // 自动消失逻辑
    setTimeout(() => {
        toast.style.opacity = "0";
        setTimeout(() => toast.remove(), 500);
    }, 4000);
}

/**
 * Simple debounce helper.
 */
export function debounce(fn, ms) {
    let timer = null;
    return function (...args) {
        clearTimeout(timer);
        timer = setTimeout(() => fn.apply(this, args), ms);
    };
}

/**
 * Normalize a numeric setting to a non-negative integer.
 */
export function normalizeNonNegativeInteger(value, fallback = 0) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric < 0) {
        return fallback;
    }
    return Math.floor(numeric);
}

/**
 * Clamp a numeric setting into a fixed range.
 */
export function clampNumber(value, min, max, fallback = min) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, numeric));
}

/**
 * Fetch available models from an OpenAI-compatible /v1/models endpoint.
 */
export async function fetchAvailableModels(apiUrl, apiKey) {
    let url = String(apiUrl || "").trim();
    if (!url) {
        throw new Error("API URL is required.");
    }
    if (!url.endsWith("/")) {
        url += "/";
    }
    if (url.endsWith("/v1/")) {
        url += "models";
    } else {
        url += "v1/models";
    }

    const headers = { "Content-Type": "application/json" };
    if (apiKey) {
        headers["Authorization"] = `Bearer ${apiKey}`;
    }

    const response = await fetch(url, { method: "GET", headers });
    if (!response.ok) {
        throw new Error(`${response.status}: ${await response.text()}`);
    }

    const data = await response.json();
    const models = [];

    if (data?.data && Array.isArray(data.data)) {
        for (const m of data.data) {
            if (m.id) {
                models.push(m.id);
            }
        }
    } else if (Array.isArray(data)) {
        for (const m of data) {
            if (typeof m === "string") {
                models.push(m);
            } else if (m.id) {
                models.push(m.id);
            }
        }
    }

    models.sort((a, b) => a.localeCompare(b));
    return models;
}
