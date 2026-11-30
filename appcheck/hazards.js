// Generated from the Boring Golf app (src/lib/hazards.ts) by scripts/export-course-check.mjs. Don't edit.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ringSamples = ringSamples;
exports.assignHazards = assignHazards;
exports.lieAt = lieAt;
exports.hazardsAhead = hazardsAhead;
// Bunkers, water and fairways from the course map (OpenStreetMap golf=bunker, natural=water,
// golf=fairway). Each hole gets the ones near its line; they're drawn on the hole, give "reach"
// and "carry" yardages to what's ahead, and tell a ball's lie from where it lies. Pure.
const geo_1 = require("./geo");
/** How far from a hole's line (yards) a bunker, pond or fairway can be and still be on that hole. */
const NEAR_LINE = 45;
/** How far either side of the hole's line (yards) a hazard counts as in play for yardages. */
const IN_PLAY = 40;
/** Hazards nearer than this (yards) aren't labeled: you can see them. */
const MIN_REACH = 30;
/** Closest two hazard labels can be (yards), so they don't overlap. */
const LABEL_GAP = 22;
/** The hole's line, tee to green, or undefined when it isn't mapped. */
function lineOf(g) {
    const start = g.path?.length ? g.path : g.tee ? [g.tee] : [];
    const pts = [...start, ...(g.green ? [g.green] : [])];
    return pts.length >= 2 ? pts : undefined;
}
/** Points around a ring's outline no more than `step` yards apart (outlines are simplified). */
function ringSamples(ring, step = 4) {
    const out = [];
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const n = Math.max(1, Math.ceil((0, geo_1.distanceYards)(a, b) / step));
        for (let k = 0; k < n; k++) {
            out.push({
                latitude: a.latitude + ((b.latitude - a.latitude) * k) / n,
                longitude: a.longitude + ((b.longitude - a.longitude) * k) / n,
            });
        }
    }
    return out;
}
/** Whether a ring is near the hole's line (or the line runs across it, as through a fairway). */
function nearLine(line, ring) {
    if (ringSamples(ring, 10).some((p) => (0, geo_1.projectOnPath)(line, p).off <= NEAR_LINE))
        return true;
    return ringSamples(line, 15).some((p) => (0, geo_1.insideRing)(p, ring));
}
/** Shares a course's bunkers, water and fairways out to the holes they're near. */
function assignHazards(holes, hz) {
    if (!hz.bunkers.length && !hz.water.length && !hz.fairways.length)
        return holes;
    return holes.map((h) => {
        const line = h.geo && lineOf(h.geo);
        if (!line)
            return h;
        const hazards = [
            ...hz.bunkers.filter((r) => nearLine(line, r)).map((ring) => ({ kind: 'bunker', ring })),
            ...hz.water.filter((r) => nearLine(line, r)).map((ring) => ({ kind: 'water', ring })),
        ];
        const fairways = hz.fairways.filter((r) => nearLine(line, r));
        if (!hazards.length && !fairways.length)
            return h;
        return { ...h, geo: { ...h.geo, ...(hazards.length ? { hazards } : {}), ...(fairways.length ? { fairways } : {}) } };
    });
}
/**
 * The lie the map says a spot is: sand in a bunker, fairway on a fairway, else rough when the
 * hole has a fairway mapped. Undefined when the map can't tell. (The green is decided elsewhere.)
 */
function lieAt(p, g) {
    if (!g)
        return undefined;
    if (g.hazards?.some((h) => h.kind === 'bunker' && (0, geo_1.insideRing)(p, h.ring)))
        return 'sand';
    if (!g.fairways?.length)
        return undefined;
    return g.fairways.some((r) => (0, geo_1.insideRing)(p, r)) ? 'fairway' : 'rough';
}
/**
 * Reach and carry yardages from `from` to the bunkers and water ahead on the hole, nearest
 * first. Only the part of each hazard within 40 yards of the hole's line and ahead of `from`
 * counts, and nothing past the green.
 */
function hazardsAhead(from, g, max = 5) {
    const line = g && lineOf(g);
    if (!line || !g?.hazards?.length)
        return [];
    const here = (0, geo_1.projectOnPath)(line, from).along;
    const toGreen = g.green ? (0, geo_1.distanceYards)(from, g.green) : Infinity;
    const out = [];
    for (const h of g.hazards) {
        const pts = ringSamples(h.ring).filter((p) => {
            const q = (0, geo_1.projectOnPath)(line, p);
            return q.off <= IN_PLAY && q.along > here + 10;
        });
        if (!pts.length)
            continue;
        const ds = pts.map((p) => (0, geo_1.distanceYards)(from, p));
        const reach = Math.min(...ds);
        const carry = Math.max(...ds);
        // Right in front of you (sand beside the tee), behind the green, or too far to matter.
        if (reach < MIN_REACH || reach > toGreen + 5 || reach > 420)
            continue;
        out.push({ kind: h.kind, at: (0, geo_1.centroid)(pts), reach, carry: carry - reach <= 100 ? carry : undefined });
    }
    // Nearest first; a label that would sit on top of a nearer one's is left out.
    const kept = [];
    for (const h of out.sort((a, b) => a.reach - b.reach)) {
        if (kept.length >= max)
            break;
        if (kept.some((k) => (0, geo_1.distanceYards)(k.at, h.at) < LABEL_GAP))
            continue;
        kept.push(h);
    }
    return kept;
}
