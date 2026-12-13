import { summarySnapshot, sameSummary } from "../state/automation-store.js";
import { hashMessageRange } from "./segment-hash-service.js";
import { sourceSignature, automationError, persistedChatTasks } from "./automation-host-adapter.js";

// Only import complete leading blocks. Unknown text and intersecting blocks require manual review.
export async function commonMemory(parent, child) {
    const ranges = parent.store.approvedRanges;
    const source = parent.store.cumulativeSummary || "";
    if (!Array.isArray(ranges) || !ranges.length || !source) return null;
    const headers = [...source.matchAll(/^【第(\d+)次总结】\(楼 (\d+)-(\d+)\)$/gm)];
    if (headers.length !== ranges.length || headers[0].index !== 0) return null;
    let prefix = 0;
    while (prefix < child.length && prefix < parent.messages.length &&
        sourceSignature([child[prefix]]) === sourceSignature([parent.messages[prefix]])) prefix++;
    const approvedRanges = [];
    let last = -1;
    for (const [i, range] of ranges.entries()) {
        const { startMes, endMes, sourceHash, hashVersion = 1, changed } = range;
        const heading = headers[i];
        if (!Number.isSafeInteger(startMes) || !Number.isSafeInteger(endMes) ||
            startMes <= last || endMes < startMes || endMes >= prefix || changed ||
            ![1, 2].includes(hashVersion) || Number(heading[1]) !== i + 1 ||
            Number(heading[2]) !== startMes + 1 || Number(heading[3]) !== endMes + 1 ||
            !source.slice(heading.index + heading[0].length, headers[i + 1]?.index).trim() ||
            await hashMessageRange(child.slice(startMes, endMes + 1), hashVersion) !== sourceHash) break;
        approvedRanges.push({ id: "inherited-" + i, index: i + 1, title: heading[0],
            startMes, endMes, sourceHash, hashVersion, changed: false });
        last = endMes;
    }
    if (!approvedRanges.length) return null;
    const cumulativeSummary = source.slice(0, headers[approvedRanges.length]?.index).trimEnd();
    return { cumulativeSummary, approvedRanges, approvedBaselineSummary: cumulativeSummary,
        approvedBaselineRanges: structuredClone(approvedRanges) };
}

// Native SillyTavern branches can copy the entire parent store before our first event.
export function detectCopiedMemory(store, key, parent, file) {
    if (!key || !parent || parent === file || !store.cumulativeSummary) return false;
    const owner = store.automation?.ownerChatKey;
    return Boolean(store.branchReviewRequired || owner !== key);
}

export function branchParent(runtime) {
    const target = runtime.host.identity();
    const parent = runtime.host.context().chatMetadata?.main_chat;
    return target?.kind === "character" && typeof parent === "string" && parent !== target.file &&
        !/[/\\\0]/.test(parent) ? parent : "";
}

export async function importBranch(runtime, getStore, editing, confirm) {
    const { host } = runtime;
    const target = host.identity();
    const parent = branchParent(runtime);
    const copied = getStore().branchReviewRequired === true;
    const signature = sourceSignature(host.context().chat);
    const check = () => {
        host.assertCurrent(target);
        const store = getStore();
        const config = runtime.state();
        if (!parent || parent !== branchParent(runtime) || !host.capable() || host.busy() || host.saving() ||
            signature !== sourceSignature(host.context().chat) || editing() || config.mode !== "manual" || config.reason === "unsupported-state" ||
            config.pending || config.journal || (store.branchReviewRequired === true) !== copied ||
            (!copied && (store.cumulativeSummary || store.approvedRanges?.length ||
            store.approvedBaselineSummary || store.approvedBaselineRanges?.length))) throw automationError("stale-tab");
    };
    const preview = async () => {
        check();
        const data = await host.read({ ...target, file: parent });
        const result = await commonMemory(data, structuredClone(host.context().chat));
        check();
        if (copied && (!result || result.cumulativeSummary !== getStore().cumulativeSummary ||
            result.approvedRanges.length !== getStore().approvedRanges?.length)) throw automationError("source-changed");
        return result;
    };
    const proposal = await preview();
    if (!proposal) throw automationError("source-changed");
    if (!confirm(proposal)) return false;
    const store = getStore();
    const before = summarySnapshot(store);
    let applied = false;
    try {
        await runtime.manual(async () => {
            const current = await preview();
            const saved = await host.read(target);
            check();
            const tasks = persistedChatTasks(target, host.context(), saved.store);
            if (store !== getStore() || !sameSummary(store, before) || !sameSummary(saved.store, before) ||
                tasks?.pending || tasks?.journal ||
                sourceSignature(saved.messages) !== signature ||
                JSON.stringify(current) !== JSON.stringify(proposal)) throw automationError("source-changed");
            if (copied) {
                if (store.approvedRanges.some((range, i) => {
                    const verified = current.approvedRanges[i];
                    return range.startMes !== verified.startMes || range.endMes !== verified.endMes ||
                        range.sourceHash !== verified.sourceHash || (range.hashVersion || 1) !== verified.hashVersion;
                })) throw automationError("source-changed");
                delete store.branchReviewRequired;
            }
            Object.assign(store, current);
            applied = true;
        });
    } catch (error) {
        if (applied && sameSummary(store, proposal)) {
            Object.assign(store, before);
            if (copied) store.branchReviewRequired = true;
        }
        throw error;
    }
    return true;
}
