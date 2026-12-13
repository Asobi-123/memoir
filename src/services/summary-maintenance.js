import { hashMessageRange } from "./segment-hash-service.js";
import { sameSummary } from "../state/automation-store.js";
import { automationError, sourceSignature } from "./automation-host-adapter.js";
import { isMessageExcludedFromContext } from "./chat-visibility.js";

function title(index, start, end) {
    return `【第${index}次总结】(楼 ${start}-${end})`;
}

// Accept only canonical headings whose position and both endpoints agree with a stored range.
export function readBlocks(source, ranges) {
    const headings = [...source.matchAll(/^【第(\d+)次总结】\(楼 (\d+)-(\d+)\)(?=\r?$)/gm)];
    if (headings.length !== ranges.length || headings[0]?.index !== 0) return null;
    const blocks = [];
    for (const [i, heading] of headings.entries()) {
        const { startMes, endMes, title: stored } = ranges[i] ?? {};
        const expected = title(i + 1, startMes + 1, endMes + 1);
        const original = heading[0];
        if (!Number.isSafeInteger(startMes) || !Number.isSafeInteger(endMes) || startMes < 0 || endMes < startMes ||
            (original !== expected && original !== title(i + 1, startMes, endMes)) ||
            (stored && stored !== original && stored !== expected)) return null;
        const body = source.slice(heading.index + original.length, headings[i + 1]?.index);
        if (!body.trim()) return null;
        blocks.push({ original, expected, body });
    }
    return blocks;
}

export async function verifyRanges(ranges, messages, assertCurrent = () => {}) {
    const results = [];
    for (const range of ranges) {
        assertCurrent();
        const { startMes: start, endMes: end, sourceHash, hashVersion = 1 } = range ?? {};
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || end >= messages.length) {
            results.push("invalid");
        } else if (!sourceHash || ![1, 2].includes(hashVersion)) {
            results.push("unknown");
        } else {
            const hash = await hashMessageRange(messages.slice(start, end + 1), hashVersion);
            assertCurrent();
            results.push(hash === sourceHash ? "match" : "changed");
        }
    }
    return results;
}

export function planChange(snapshot, messages, checks, remove = null, ignoreSymbol = Symbol.for("ignore")) {
    const { cumulativeSummary, approvedRanges } = snapshot;
    const blocks = readBlocks(cumulativeSummary, approvedRanges);
    if (!blocks || checks.length !== blocks.length || checks.some(result => result !== "match") ||
        approvedRanges.some(range => range.changed)) return null;
    if (remove !== null) {
        const range = approvedRanges[remove];
        if (!Number.isInteger(remove) || !range || blocks.length === 1 ||
            messages.slice(range.startMes, range.endMes + 1).some(m => isMessageExcludedFromContext(m, ignoreSymbol))) {
            throw automationError("hidden-history");
        }
        if (blocks.some(block => block.original !== block.expected)) return null;
    }
    const next = [];
    let text = "";
    for (const [i, block] of blocks.entries()) {
        if (i === remove) continue;
        const range = approvedRanges[i];
        const index = next.length + 1;
        const heading = title(index, range.startMes + 1, range.endMes + 1);
        next.push({ ...range, index, title: heading });
        text += heading + block.body;
    }
    if (text === cumulativeSummary) return null;
    return { cumulativeSummary: text, approvedRanges: next, approvedBaselineSummary: text,
        approvedBaselineRanges: structuredClone(next) };
}

// Only write while the preview still matches this chat, both in memory and on disk.
export async function commitMaintenance(runtime, store, target, before, after, unchanged) {
    const { host } = runtime;
    function check() {
        host.assertCurrent(target);
        const config = store.automation;
        if (store.branchReviewRequired || runtime.busy || host.busy() || host.saving() || !unchanged() || !sameSummary(store, before) ||
            config?.mode !== "manual" || config?.ownerChatKey !== target.key || config.schemaVersion !== 1 ||
            config.pending || config.journal && !["undone", "invalidated"].includes(config.journal.phase)) {
            throw automationError("stale-tab");
        }
    }
    if (!host.capable()) throw automationError("capability-unavailable");
    check();
    await host.lock(target, async () => {
        const remote = await host.read(target);
        check();
        if (!sameSummary(remote.store, before) || sourceSignature(remote.messages) !== sourceSignature(host.context().chat) ||
            (remote.store.automation && JSON.stringify(remote.store.automation) !== JSON.stringify(store.automation))) {
            throw automationError("stale-tab");
        }
        Object.assign(store, structuredClone(after));
        try {
            await host.save(target, saved => sameSummary(saved.store, after));
        } catch (error) {
            // A failed readback doesn't establish what reached disk. Do not issue a second blind save.
            if (sameSummary(store, after)) Object.assign(store, structuredClone(before));
            throw error;
        }
    });
}
