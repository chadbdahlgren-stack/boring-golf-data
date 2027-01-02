// Generated from the Boring Golf app (src/lib/courseIndex.ts) by scripts/export-course-check.mjs. Don't edit.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.indexMatches = indexMatches;
exports.searchIndex = searchIndex;
exports.indexNear = indexNear;
exports.courseIndex = courseIndex;
// Courses that OpenStreetMap only has as holes ("Pacific Dunes Hole 7"), with no course
// outline or pin, so a map search can't find them. The weekly course-data build makes each
// one a course from its holes' names and lists them in search.json; search and the nearby list
// read it beside OpenStreetMap's own results.
const geo_1 = require("./geo");
// Words that don't tell one course from another.
const FILLER = new Set(['golf', 'course', 'club', 'gc', 'cc', 'country', 'links', 'the', 'and', 'resort', 'at', 'of']);
const words = (s) => (s.toLowerCase().normalize('NFD').match(/[a-z0-9]+/g) ?? []).filter((w) => !FILLER.has(w));
/**
 * Whether what a golfer typed names the course: every word typed is (the start of) a word of
 * the name ("pacific du" finds "Pacific Dunes"), or every word of the name was typed ("pacific
 * dunes bandon oregon" does too).
 */
function indexMatches(name, text) {
    const typed = words(text);
    const named = words(name);
    if (!typed.length || !named.length)
        return false;
    const squashed = named.join('');
    const typedAll = typed.every((t) => named.some((w) => w.startsWith(t)) || (t.length >= 4 && squashed.includes(t)));
    const namedAll = named.every((w) => typed.includes(w));
    return typedAll || namedAll;
}
function toSummary(e) {
    const m = e.k.match(/^([wr])(\d+)$/);
    if (!m)
        return undefined;
    const osmType = m[1] === 'w' ? 'way' : 'relation';
    return {
        key: `osm:${osmType}:${m[2]}`,
        name: e.n,
        subtitle: e.s,
        location: { latitude: e.at[0], longitude: e.at[1] },
        source: 'osm',
        osmType,
        osmId: Number(m[2]),
    };
}
/** The index's courses that match what was typed, closest first when `near` is known. */
function searchIndex(list, text, near) {
    return withDistance(list.filter((e) => indexMatches(e.n, text)), near);
}
/** The index's courses within `radiusMeters` of a point, closest first. */
function indexNear(list, at, radiusMeters = 40000) {
    return withDistance(list.filter((e) => (0, geo_1.distanceMeters)(at, { latitude: e.at[0], longitude: e.at[1] }) <= radiusMeters), at);
}
function withDistance(list, near) {
    const out = list.map(toSummary).filter((s) => !!s);
    if (!near)
        return out;
    for (const s of out)
        s.distanceMiles = (0, geo_1.distanceMeters)(near, s.location) / 1609.344;
    return out.sort((a, b) => (a.distanceMiles ?? 0) - (b.distanceMiles ?? 0));
}
let loaded;
/**
 * search.json from the course-data site, fetched once per app launch. An empty list when the
 * site can't be reached or hasn't published one yet (search then works as before).
 */
function courseIndex(baseUrl) {
    if (!baseUrl)
        return Promise.resolve([]);
    loaded ??= (async () => {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 8000);
        try {
            const res = await fetch(`${baseUrl.replace(/\/$/, '')}/search.json`, { signal: ctl.signal });
            if (res.status === 404)
                return [];
            if (!res.ok)
                throw new Error(`search index ${res.status}`);
            const data = (await res.json());
            return (data.courses ?? []).filter((e) => e && typeof e.k === 'string' && typeof e.n === 'string' && Array.isArray(e.at));
        }
        catch {
            loaded = undefined; // try again next search
            return [];
        }
        finally {
            clearTimeout(timer);
        }
    })();
    return loaded;
}
