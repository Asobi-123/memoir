import test from "node:test";
import assert from "node:assert/strict";
import { createEditHistory } from "../src/services/summary-history.js";

test("editing history isolates sessions, caps undo and invalidates obsolete redo", () => {
    const a = createEditHistory("a"), b = createEditHistory("b");
    for (let i = 1; i <= 15; i++) a.record(String(i));
    assert.equal(a.move(-1), "14");
    assert.equal(a.move(1), "15");
    assert.equal(a.move(-20), "5");
    assert.equal(a.canUndo, false);
    a.record("new");
    assert.equal(a.canRedo, false);
    assert.equal(b.move(-1), "b");
});
