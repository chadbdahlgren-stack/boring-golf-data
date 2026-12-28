// Generated from the Boring Golf app (src/lib/holeRefs.ts) by scripts/export-course-check.mjs. Don't edit.
"use strict";
// Which hole an OpenStreetMap hole line is, and which lines a course keeps.
//
// Mappers number holes in several ways: "7", "7 - #2" (hole 7 of course No. 2), "Red 7" (the
// Red nine of a 27-hole club), or no ref at all and a name such as "Hole 7". Where one course
// outline holds the holes of two courses (a resort drawn as one area, or a neighbour with no
// outline of its own), taking the first line for each number mixes the two courses' holes into
// one nonsense card. This keeps the lines of one course instead. Used by the app's live map
// loading (osm.ts) and by the weekly course-data build (copied there by export-course-check).
Object.defineProperty(exports, "__esModule", { value: true });
exports.holeRef = holeRef;
exports.pickHoleLines = pickHoleLines;
// "- #2", "No. 2" and "(2)" all mark course 2; "Hole 7" says nothing about which course.
const tidy = (s) => s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .replace(/^(hole|number|no)/, '');
/** The hole number and course label of a hole line, from its ref (or its name when it has none). */
function holeRef(tags) {
    const ref = (tags.ref ?? '').trim();
    let m = ref.match(/^(\d{1,2})(?!\d|\.\d)(.*)$/); // "7", "7 - #2", "7a"
    if (m)
        return valid(+m[1], tidy(m[2]));
    m = ref.match(/^(.*?[a-z].*?)[\s\-#:/.]*(\d{1,2})$/i); // "Red 7", "A7", "North-7"
    if (m)
        return valid(+m[2], tidy(m[1]));
    if (ref)
        return undefined;
    // No ref: only a name that is plainly a number ("Hole 7", "No. 7", "#7", "7"), not a nickname.
    m = (tags.name ?? '').trim().match(/^(?:hole|no\.?|number|#)?\s*#?\s*(\d{1,2})$/i);
    return m ? valid(+m[1], '') : undefined;
}
function valid(n, label) {
    return n >= 1 && n <= 36 ? { n, label } : undefined;
}
/** Whether a course's name points at a label: "Pinehurst No. 2" at "2", "The Cradle" at "tc". */
function nameMatches(name, label) {
    if (!label)
        return false;
    const words = name.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    if (/^\d+$/.test(label))
        return words.includes(label);
    if (words.includes(label))
        return true;
    const initials = words.map((w) => w[0]).join('');
    return label.length >= 2 && initials === label;
}
/**
 * The hole lines a course keeps, one per number.
 *
 * - Lines with a number in two or more labels (two "1"s, one "#5" and one plain) are two
 *   courses' holes: only one label's lines are kept, the one the course's name points at, else
 *   the one with the most holes. Labels that don't share numbers (a course numbered "1 - #4" on
 *   some holes and "5" on others) are one course and all kept.
 * - Two lines for the same hole: the higher `score` wins (say, the one that ends on a green),
 *   then the first.
 *
 * `left` names the labels left out, for the build's report.
 */
function pickHoleLines(lines, tagsOf, courseName, score = () => 0) {
    const groups = new Map();
    for (const line of lines) {
        const ref = holeRef(tagsOf(line));
        if (!ref)
            continue;
        if (!groups.has(ref.label))
            groups.set(ref.label, []);
        groups.get(ref.label).push({ line, ref });
    }
    let keep = [...groups.keys()];
    const numbers = (label) => new Set(groups.get(label).map((x) => x.ref.n));
    const clash = keep.some((a, i) => keep.slice(i + 1).some((b) => {
        const nb = numbers(b);
        return [...numbers(a)].filter((n) => nb.has(n)).length >= 2;
    }));
    let left = [];
    if (clash) {
        const named = keep.filter((l) => nameMatches(courseName, l));
        const pool = named.length ? named : keep;
        const [best] = [...pool].sort((a, b) => numbers(b).size - numbers(a).size || groups.get(b).length - groups.get(a).length);
        left = keep.filter((l) => l !== best);
        keep = [best];
    }
    const byNumber = new Map();
    let at = 0;
    for (const line of lines) {
        const ref = holeRef(tagsOf(line));
        at++;
        if (!ref || !keep.includes(ref.label))
            continue;
        const s = score(line);
        const had = byNumber.get(ref.n);
        if (!had || s > had.s)
            byNumber.set(ref.n, { line, s, at: had?.at ?? at });
    }
    const picked = [...byNumber.entries()].sort((a, b) => a[1].at - b[1].at).map(([n, x]) => ({ line: x.line, n }));
    return { picked, left };
}
