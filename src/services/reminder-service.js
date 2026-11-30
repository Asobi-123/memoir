// Browser-local metadata only. No chat state, summary text or provider settings.
export function createReminderService({ storage, storageKey, locks = globalThis.navigator?.locks } = {}) {
    let memory = {};
    let durable = Boolean(storage?.getItem && storage?.setItem);

    function load() {
        try {
            if (!durable) return memory;
            const parsed = JSON.parse(storage.getItem(storageKey) || "{}");
            if (parsed && !Array.isArray(parsed) && typeof parsed === "object") memory = parsed;
        } catch (_) { durable = false; }
        return memory;
    }

    async function update(chatKey, action) {
        if (!chatKey) return false;
        const invoke = () => {
            const records = load();
            const record = Object.hasOwn(records, chatKey) ? records[chatKey] : {};
            const safe = record && typeof record === "object" && !Array.isArray(record) ? record : {};
            const before = JSON.stringify(safe);
            const result = action(safe);
            if (JSON.stringify(safe) !== before) {
                safe.touched = Date.now();
                const entries = Object.entries(records).filter(([key]) => key !== chatKey);
                entries.sort((a, b) => (b[1]?.touched || 0) - (a[1]?.touched || 0));
                memory = Object.fromEntries([[chatKey, safe], ...entries].slice(0, 100));
                try { if (durable) storage.setItem(storageKey, JSON.stringify(memory)); } catch (_) { durable = false; }
            }
            return result;
        };
        try {
            return locks?.request
                ? await locks.request(`${storageKey}:reminders`, { ifAvailable: true }, lock => lock ? invoke() : false)
                : invoke();
        } catch (_) { return false; }
    }

    return {
        review({ chatKey, draftId, visible = false, show = () => false }) {
            return update(chatKey, record => {
                const seen = Array.isArray(record.reviewIds) ? record.reviewIds : [];
                if (!draftId || seen.includes(draftId) || (!visible && !show())) return false;
                record.reviewIds = [...seen, draftId].slice(-32);
                return true;
            });
        },
        fusion({ chatKey, threshold, tokens, rangeCount, fusionEpoch = "", show = () => false }) {
            return update(chatKey, record => {
                if (!Number.isSafeInteger(threshold) || threshold < 0) return false;
                let state = record.fusion;
                if (!state || state.threshold !== threshold || state.epoch !== fusionEpoch) {
                    state = record.fusion = { threshold, epoch: fusionEpoch, notified: false };
                }
                if (threshold === 0) { state.notified = false; return false; }
                if (!Number.isFinite(tokens) || tokens < 0) return false;
                if (tokens < threshold) { state.notified = false; return false; }
                if (rangeCount < 2 || state.notified || !show()) return false;
                state.notified = true;
                return true;
            });
        },
    };
}
