// Page-local diagnostic counters. No request, provider error or model text enters the log.
export function createRequestLog() {
    let rows = [];
    let session = null;
    let render = () => {};
    function clear() {
        rows = [];
        if (session) session = {};
        render([]);
    }
    return {
        configure(enabled, update) {
            session = enabled ? {} : null;
            render = update;
            clear();
        },
        clear,
        async track(operation, automatic) {
            const token = session;
            if (!token) return operation();
            const start = performance.now();
            let ok = false;
            try {
                const result = await operation();
                ok = true;
                return result;
            } finally {
                if (session === token) {
                    rows.unshift({ automatic: automatic === true, ok, ms: Math.round(performance.now() - start) });
                    rows.length = Math.min(rows.length, 8);
                    render(rows.slice());
                }
            }
        },
    };
}

export const requestLog = createRequestLog();
