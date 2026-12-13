/**
 * 面板刷新总线：避免 status-panel / segments-panel / duplicate-panel 互相 import 成环。
 */

const listeners = new Set();

export function onRefresh(callback) {
    if (typeof callback === "function") listeners.add(callback);
}

export function requestRefresh() {
    for (const callback of listeners) {
        try {
            callback();
        } catch (error) {
            console.warn("【Memoir】刷新面板失败", error);
        }
    }
}