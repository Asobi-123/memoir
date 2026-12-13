import test from "node:test";
import assert from "node:assert/strict";
import { readBlocks, planChange, verifyRanges } from "../src/services/summary-maintenance.js";
import { hashMessageRange } from "../src/services/segment-hash-service.js";

const messages = Array.from({length:10}, (_, i) => ({mes: String(i)}));
const range = {startMes:5,endMes:7,hashVersion:2,sourceHash:await hashMessageRange(messages.slice(5,8))};
const snapshot = { cumulativeSummary:"【第1次总结】(楼 5-7)\n引用(楼 6-8)\n\n【第2次总结】(楼 6-8)\nB",
    approvedRanges:[range, {...range}] };

test("repair changes only proven headings, leaves indices, body and hashes intact and is idempotent", () => {
    const result = planChange(snapshot,messages,["match","match"]);
    assert.equal(result.cumulativeSummary,snapshot.cumulativeSummary.replace("5-7","6-8"));
    assert.equal(result.approvedRanges[0].startMes,5);
    assert.equal(result.approvedRanges[0].sourceHash,range.sourceHash);
    assert.equal(planChange(result,messages,["match","match"]),null);
    assert.equal(readBlocks(snapshot.cumulativeSummary.replace("5-7","4-7"),snapshot.approvedRanges),null);
    assert.equal(planChange(snapshot,messages,["changed","match"]),null);
});

test("read-only verification distinguishes changes, unknown hashes and bounds, and stops on switch", async () => {
    const ranges = [range, {...range,sourceHash:"different",changed:true}, {...range,sourceHash:""}, {...range,endMes:15}];
    const before=structuredClone(ranges);
    assert.deepEqual(await verifyRanges(ranges,messages),["match","changed","unknown","invalid"]);
    assert.deepEqual(before,ranges);
    let calls=0;
    await assert.rejects(verifyRanges(ranges,messages,()=>{if (++calls===2) throw Error("switch");}),/switch/);
});

test("removing a duplicate renumbers the survivor and refuses hidden and ignored history", () => {
    const result = planChange(snapshot,messages,["match","match"]);
    const next = planChange(result,messages,["match","match"],0);
    assert.equal(next.cumulativeSummary,"【第1次总结】(楼 6-8)\nB");
    assert.equal(next.approvedRanges.length,1);
    for (const flag of [{is_system:true},{extra:{[Symbol.for("ignore")]:true}}]) {
        const chat=structuredClone(messages);
        Object.assign(chat[6],flag);
        assert.throws(()=>planChange(result,chat,["match","match"],0),/hidden-history/);
    }
});

import { commitMaintenance } from "../src/services/summary-maintenance.js";
import { summarySnapshot } from "../src/state/automation-store.js";

test("commit checks identity, disk and visibility and restores local snapshot on ambiguous saving", async () => {
    const store = { ...structuredClone(snapshot), automation:{mode:"manual",ownerChatKey:"a",schemaVersion:1} };
    const before=summarySnapshot(store);
    const after=planChange(before,messages,["match","match"]);
    let writes=0, current="a", remote=structuredClone(store);
    const host={assertCurrent:target=>{if(target.key!==current) throw Error("switch");},
        busy:()=>false,saving:()=>false,capable:()=>true,context:()=>({chat:messages}),
        lock:(_,fn)=>fn(),read:async()=>({store:remote,messages}),
        save:async()=>{writes++;throw Error("readback");}};
    const run=()=>commitMaintenance({host},store,{key:"a"},before,after,()=>true);
    current="b"; await assert.rejects(run(),/switch/);
    current="a";remote.cumulativeSummary="edit"; await assert.rejects(run(),/stale-tab/);
    assert.equal(writes,0);
    remote=structuredClone(store);
    await assert.rejects(run(),/readback/);
    assert.deepEqual(summarySnapshot(store),before);
    assert.equal(writes,1);
    host.save=async(_,verify)=>assert.ok(verify({store}));
    await run();
    assert.deepEqual(summarySnapshot(store),after);
});
