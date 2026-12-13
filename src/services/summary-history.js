// Deliberately scoped to one unsaved editing session. No ranges, metadata or visibility state.
export function createEditHistory(initial) {
    const entries = [initial];
    let index = 0;
    return {
        get canUndo() { return index > 0; },
        get canRedo() { return index < entries.length - 1; },
        record(text) {
            if (entries[index] === text) return;
            entries.splice(index + 1, Infinity, text);
            if (entries.length > 11) entries.shift();
            index = entries.length - 1;
        },
        move(step) {
            index = Math.min(entries.length - 1, Math.max(0, index + step));
            return entries[index];
        },
    };
}
