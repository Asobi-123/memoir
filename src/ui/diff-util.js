/**
 * 极简差异计算，只服务于「重复区间对比」。
 *
 * - 短文本：字符级 LCS，能精确标出"哪几个字不同"；
 * - 长文本：退化成行级，避免卡顿；
 * - 只标注「仅左侧有 / 仅右侧有」，不染色相同部分，也不加删除线。
 */

const CHAR_LIMIT = 1200; // 单边字符上限，超过就走行级
const LINE_LIMIT = 400; // 单边行数上限

function lcsOps(aTokens, bTokens) {
    const n = aTokens.length;
    const m = bTokens.length;
    const width = m + 1;
    const table = new Uint32Array((n + 1) * (m + 1));

    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            table[i * width + j] =
                aTokens[i] === bTokens[j]
                    ? table[(i + 1) * width + j + 1] + 1
                    : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
        }
    }

    const ops = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (aTokens[i] === bTokens[j]) {
            ops.push({ kind: "same", text: aTokens[i] });
            i++;
            j++;
        } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
            ops.push({ kind: "del", text: aTokens[i] });
            i++;
        } else {
            ops.push({ kind: "ins", text: bTokens[j] });
            j++;
        }
    }
    while (i < n) ops.push({ kind: "del", text: aTokens[i++] });
    while (j < m) ops.push({ kind: "ins", text: bTokens[j++] });
    return ops;
}

function splitChar(text) {
    return Array.from(text);
}

function splitLine(text) {
    return text.split("\n").map((line, i, all) => (i < all.length - 1 ? `${line}\n` : line));
}

function pushSegment(list, text, changed) {
    if (!text) return;
    const last = list[list.length - 1];
    if (last && last.changed === changed) last.text += text;
    else list.push({ text, changed });
}

function toSides(ops) {
    const left = [];
    const right = [];
    for (const op of ops) {
        if (op.kind === "same") {
            pushSegment(left, op.text, false);
            pushSegment(right, op.text, false);
        } else if (op.kind === "del") {
            pushSegment(left, op.text, true);
        } else {
            pushSegment(right, op.text, true);
        }
    }
    return { left, right };
}

export function diffText(aText, bText) {
    const a = String(aText ?? "");
    const b = String(bText ?? "");

    if (a === b) {
        return { mode: "same", left: [{ text: a, changed: false }], right: [{ text: b, changed: false }] };
    }

    const aChars = splitChar(a);
    const bChars = splitChar(b);
    if (aChars.length <= CHAR_LIMIT && bChars.length <= CHAR_LIMIT) {
        const { left, right } = toSides(lcsOps(aChars, bChars));
        return { mode: "char", left, right };
    }

    const aLines = splitLine(a);
    const bLines = splitLine(b);
    if (aLines.length <= LINE_LIMIT && bLines.length <= LINE_LIMIT) {
        const { left, right } = toSides(lcsOps(aLines, bLines));
        return { mode: "line", left, right };
    }

    // 太长：不做对比，两边整体展示，交给用户自己看
    return { mode: "plain", left: [{ text: a, changed: false }], right: [{ text: b, changed: false }] };
}

export function countChanged(segments) {
    return (segments || []).reduce(
        (total, segment) => total + (segment.changed ? segment.text.length : 0),
        0,
    );
}