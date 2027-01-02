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
exports.holeRefs = holeRefs;
exports.tagPart = tagPart;
exports.nameMatches = nameMatches;
exports.pickHoleLines = pickHoleLines;
// "- #2", "No. 2" and "(2)" all mark course 2; "Hole 7" says nothing about which course. The
// "no" only comes off before a number: "North" stays "north" (Firestone's North holes).
const tidy = (s) => s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .replace(/^(hole|number|no)(?=\d*$)/, '');
/** The hole number and course label of a hole line, from its ref (or its name when it has none). */
function holeRef(tags) {
    const ref = (tags.ref ?? '').trim();
    let m = ref.match(/^(\d{1,2})(?!\d|\.\d)(.*)$/); // "7", "7 - #2", "7a"
    if (m)
        return valid(+m[1], tidy(m[2]) || nameLabel(tags.name, +m[1]));
    m = ref.match(/^(.*?[a-z].*?)[\s\-#:/.]*(\d{1,2})$/i); // "Red 7", "A7", "North-7"
    if (m)
        return valid(+m[2], tidy(m[1]));
    if (ref)
        return undefined;
    // No ref: only a name that is plainly a number ("Hole 7", "No. 7", "#7", "7"), not a nickname.
    m = (tags.name ?? '').trim().match(/^(?:hole|no\.?|number|#)?\s*#?\s*(\d{1,2})$/i);
    return m ? valid(+m[1], '') : undefined;
}
/**
 * The course a hole's name gives, when its ref is a plain number: "Bandon Dunes Hole 7" and
 * "Fleming 7" are hole 7 of Bandon Dunes and of the Fleming nine. A name that isn't the course
 * and the number ("Cape Hole", "The Road Hole 17") says nothing.
 */
function nameLabel(name, n) {
    const m = (name ?? '').trim().match(/^(.*?[a-z].*?)[\s\-#:/.,]*(?:hole|no\.?|#)?[\s#]*(\d{1,2})$/i);
    if (!m || +m[2] !== n)
        return '';
    const label = tidy(m[1].replace(/\b(hole|the)\b/gi, ''));
    return label.length >= 3 ? label : '';
}
/**
 * Every hole a line is: one, or two on a nine played twice ("1; 10", "2/11", "3 & 12": one line
 * for holes 1 and 10, as Mink Meadows is mapped). Otherwise just what holeRef says.
 */
function holeRefs(tags) {
    const m = (tags.ref ?? '').trim().match(/^(\d{1,2})\s*(?:[;,/&+]|and)\s*(\d{1,2})$/i);
    if (m && +m[2] > +m[1]) {
        const label = nameLabel(tags.name, +m[1]);
        return [valid(+m[1], label), valid(+m[2], label)].filter((r) => !!r);
    }
    const one = holeRef(tags);
    return one ? [one] : [];
}
/**
 * A tag's value for the `of`th hole of a line that's two holes ("4; 5" handicaps): its part,
 * or for a single value, the same for both when `same` (a par, a length), else only the first's.
 */
function tagPart(value, of, same) {
    const parts = (value ?? '').split(/\s*[;,/]\s*/).filter(Boolean);
    if (parts.length > 1)
        return parts[of];
    return of === 0 || same ? parts[0] : undefined;
}
function valid(n, label) {
    return n >= 1 && n <= 36 ? { n, label } : undefined;
}
/**
 * Whether a course's name points at a label: "Pinehurst No. 2" at "2", "The Cradle" at "tc",
 * "Bethpage Black" at "black", "Bandon Dunes Golf Resort" at "bandondunes".
 */
function nameMatches(name, label) {
    if (!label)
        return false;
    const words = name.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    if (/^\d+$/.test(label))
        return words.includes(label);
    if (words.includes(label))
        return true;
    const initials = words.map((w) => w[0]).join('');
    if (label.length >= 2 && initials === label)
        return true;
    // A run of the name's words, written together ("bandondunes", "pacificdunes golf").
    for (let i = 0; i < words.length; i++) {
        let run = '';
        for (let j = i; j < words.length && run.length < label.length; j++) {
            run += words[j];
            if (run === label && j > i)
                return true;
        }
    }
    return false;
}
/** Meters between two points (near enough over a golf course). */
function meters(a, b) {
    const k = Math.cos((a[0] * Math.PI) / 180);
    return 111_195 * Math.hypot(b[0] - a[0], (b[1] - a[1]) * k);
}
/**
 * The hole lines a course keeps, one per number.
 *
 * - Lines with a number in two or more labels (two "1"s, one "#5" and one plain) are two
 *   courses' holes: only one label's lines are kept, the one the course's name points at, else
 *   the one with the most holes. Labels that don't share numbers (a course numbered "1 - #4" on
 *   some holes and "5" on others) are one course and all kept.
 * - Two lines for the same hole: the higher `score` wins (say, the one that ends on a green);
 *   then, given `ends` (a line's tee and green), the ones that make the shortest walk from each
 *   green to the next tee over the whole round; then the first.
 *
 * `left` names the labels left out, for the build's report.
 */
function pickHoleLines(lines, tagsOf, courseName, score = () => 0, ends, anchor) {
    const groups = new Map();
    for (const line of lines) {
        for (const ref of holeRefs(tagsOf(line))) {
            if (!groups.has(ref.label))
                groups.set(ref.label, []);
            groups.get(ref.label).push({ line, ref });
        }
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
    // Each number's lines, best score first, in the order they came.
    const cands = new Map();
    lines.forEach((line, at) => {
        const refs = holeRefs(tagsOf(line));
        refs.forEach((ref, of) => {
            if (!keep.includes(ref.label))
                return;
            const s = score(line);
            if (!cands.has(ref.n))
                cands.set(ref.n, []);
            cands.get(ref.n).push({ line, s, at, of, shared: refs.length > 1 });
        });
    });
    const chosen = new Map();
    for (const [n, list] of cands) {
        const top = Math.max(...list.map((x) => x.s));
        let best = list.filter((x) => x.s === top);
        // A line of its own for the hole (the back nine's tees) beats one shared with the front's.
        if (best.some((x) => !x.shared))
            best = best.filter((x) => !x.shared);
        cands.set(n, best);
        if (best.length === 1 || !ends)
            chosen.set(n, best[0]);
    }
    // Two lines left for a hole (Augusta's Par 3 course numbered 1-9 inside the big course's
    // outline): first hole by hole, the one a golfer walks to, from the last hole's green to its
    // tee, or from its green to the next hole's tee. Holes beside one already chosen go first.
    const byHole = new Map(chosen);
    if (ends) {
        const last = Math.max(...cands.keys());
        const prev = (n) => byHole.get(n === 1 ? last : n - 1);
        const next = (n) => byHole.get(n === last ? 1 : n + 1);
        const walk = (n, line) => {
            const [tee, green] = ends(line);
            const p = prev(n);
            const q = next(n);
            return (p ? meters(ends(p.line)[1], tee) : 0) + (q ? meters(green, ends(q.line)[0]) : 0);
        };
        for (;;) {
            const open = [...cands.keys()].filter((n) => !byHole.has(n));
            if (!open.length)
                break;
            const n = open.find((k) => prev(k) || next(k));
            if (n === undefined) {
                // Nothing chosen yet: the hole whose line is nearest the anchor (a course's pin), else the first.
                const k = Math.min(...open);
                const list = cands.get(k);
                const near = anchor ? [...list].sort((x, y) => meters(ends(x.line)[0], anchor) - meters(ends(y.line)[0], anchor))[0] : list[0];
                byHole.set(k, near);
                continue;
            }
            const [best] = [...cands.get(n)].sort((x, y) => walk(n, x.line) - walk(n, y.line) || x.at - y.at);
            byHole.set(n, best);
        }
    }
    // Then for the whole round at once (Medinah's three courses all numbered 1-18), the fewest long
    // walks from a green to the next tee. Hole by hole can start on one course and finish on
    // another (Pelham Bay's 16-18 came from Split Rock). With an anchor (a course's pin), the first
    // hole's tee is measured from it too.
    // A walk up to 150 m is a normal one; past that it's a jump, counted in full. The total walk
    // only breaks ties, so a compact par-3 course doesn't win over a big course's front nine.
    const walkCost = (d) => Math.max(0, d - 150) + d * 0.01;
    if (ends && cands.size) {
        // What a round of these lines costs, as below: its long walks, the walk back from the last
        // green to the first tee, and from the anchor to the first tee.
        const roundCost = (pick) => {
            const ns = [...pick.keys()].sort((a, b) => a - b);
            let c = anchor ? walkCost(meters(ends(pick.get(ns[0]).line)[0], anchor)) : 0;
            ns.forEach((n, i) => {
                if (i > 0 && ns[i - 1] === n - 1)
                    c += walkCost(meters(ends(pick.get(ns[i - 1]).line)[1], ends(pick.get(n).line)[0]));
            });
            if (ns.length > 1 && ns[0] === 1)
                c += walkCost(meters(ends(pick.get(ns[ns.length - 1]).line)[1], ends(pick.get(ns[0]).line)[0]));
            return c;
        };
        const nums = [...cands.keys()].sort((a, b) => a - b);
        // One solve per line the round could start on, so the walk from the last green back to that
        // first tee (rounds end by the clubhouse) counts too: a round that switched courses partway
        // ends far from where it began.
        let best;
        cands.get(nums[0]).forEach((start, s0) => {
            const rows = [];
            nums.forEach((n, i) => {
                if (i === 0) {
                    rows.push([{ cost: anchor ? walkCost(meters(ends(start.line)[0], anchor)) : 0, from: -1 }]);
                    return;
                }
                const before = i === 1 ? [start] : cands.get(nums[i - 1]);
                rows.push(cands.get(n).map((x) => {
                    const [tee] = ends(x.line);
                    let cost = Infinity;
                    let from = 0;
                    before.forEach((p, j) => {
                        // A number missing between them (no line for hole 6): no walk to count.
                        const c = rows[i - 1][j].cost + (nums[i - 1] === n - 1 ? walkCost(meters(ends(p.line)[1], tee)) : 0);
                        if (c < cost - 1e-6) {
                            cost = c;
                            from = j;
                        }
                    });
                    return { cost, from };
                }));
            });
            const lastRow = rows[rows.length - 1];
            const lastLines = nums.length === 1 ? [start] : cands.get(nums[nums.length - 1]);
            const home = (j) => (nums.length > 1 && nums[0] === 1 ? walkCost(meters(ends(lastLines[j].line)[1], ends(start.line)[0])) : 0);
            // The cheapest round from this start; of equals, the lines that came first.
            let at = 0;
            lastRow.forEach((r, j) => {
                if (r.cost + home(j) < lastRow[at].cost + home(at) - 1e-6)
                    at = j;
            });
            const cost = lastRow[at].cost + home(at);
            if (best && cost >= best.cost - 1e-6)
                return;
            const pick = [];
            for (let i = nums.length - 1; i >= 0; i--) {
                pick[i] = i === 0 ? s0 : at;
                at = rows[i][at].from;
            }
            best = { cost, pick };
        });
        const whole = new Map(chosen);
        nums.forEach((n, i) => {
            if (!whole.has(n))
                whole.set(n, cands.get(n)[best.pick[i]]);
        });
        // The hole-by-hole choice stands unless the whole-round one saves a real jump, so courses
        // that already came out right stay as they were.
        if (roundCost(whole) < roundCost(byHole) - 50)
            for (const [n, x] of whole)
                chosen.set(n, x);
        else
            for (const [n, x] of byHole)
                chosen.set(n, x);
    }
    const picked = [...chosen.entries()].sort((a, b) => a[1].at - b[1].at || a[1].of - b[1].of).map(([n, x]) => ({ line: x.line, n, of: x.of }));
    return { picked, left };
}
