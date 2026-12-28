// Fetches one real course's map from OpenStreetMap as a test file shaped like the weekly build's
// input (`osmium export -f geojsonseq -a type,id`), so it can be checked with sweep/check.mjs and,
// when it shows a problem, kept as a fixture in test/.
//
//   node sweep/fetch.mjs "<course name, town, state>" <out.geojsonseq>
//   node sweep/fetch.mjs w123456 <out.geojsonseq>        (an OpenStreetMap way or relation)
//
// Needs the internet (Nominatim, Overpass, the OpenStreetMap API): the course sweep runs it on
// GitHub Actions (.github/workflows/sweep.yml). Prints the course's key on the last line.
import fs from 'node:fs';

const [, , query, outFile] = process.argv;
if (!query || !outFile) {
  console.error('usage: node sweep/fetch.mjs "<course name, town, state>" | w<id> | r<id>  <out.geojsonseq>');
  process.exit(1);
}
const UA = { 'User-Agent': 'BoringGolf course-data sweep (github.com/chadbdahlgren-stack/boring-golf-data)' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, init = {}, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { ...init, headers: { ...UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(90_000) });
      if (res.ok) return await res.json();
      if (i >= tries || (res.status !== 429 && res.status < 500)) throw new Error(`${new URL(url).host} ${res.status}`);
    } catch (e) {
      if (i >= tries) throw e;
    }
    await sleep(5000 * i);
  }
}

/** The course: Nominatim's best golf-course match for the name, or the id given. */
async function findCourse(q) {
  const m = q.match(/^([wr])(\d+)$/);
  const url = m
    ? `https://nominatim.openstreetmap.org/lookup?format=jsonv2&osm_ids=${m[1].toUpperCase()}${m[2]}`
    : `https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=us&limit=10&q=${encodeURIComponent(q)}`;
  const list = await getJson(url);
  const golf = list.filter((r) => (r.osm_type === 'way' || r.osm_type === 'relation') && (r.type === 'golf_course' || m));
  const hit = golf[0];
  if (!hit) return undefined;
  const [s, n, w, e] = hit.boundingbox.map(Number);
  return { key: `${hit.osm_type[0]}${hit.osm_id}`, name: hit.name || hit.display_name, box: [s, w, n, e] };
}

const course = await findCourse(query);
if (!course) {
  console.log(`NOT FOUND: OpenStreetMap has no golf course called "${query}"`);
  process.exit(3);
}
// Around the course, with room for holes that stick out of its outline (Pebble Beach's 8th).
const pad = 0.004;
const [s, w, n, e] = [course.box[0] - pad, course.box[1] - pad, course.box[2] + pad, course.box[3] + pad];
const bb = `${s},${w},${n},${e}`;
const overpass = `[out:json][timeout:90];
(nwr["leisure"="golf_course"](${bb});
 way["golf"~"^(hole|green|tee|bunker|fairway|water_hazard|lateral_water_hazard)$"](${bb});
 nwr["natural"="water"](${bb}););
out geom;`;
const data = await getJson('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: overpass }) });

const xy = (g) => [g.lon, g.lat];
const same = (a, b) => a[0] === b[0] && a[1] === b[1];
const closed = (c) => c.length > 3 && same(c[0], c[c.length - 1]);
/** Joins a relation's outer ways end to end into closed rings. */
function stitch(parts) {
  const rings = [];
  const left = parts.map((p) => [...p]);
  while (left.length) {
    let ring = left.shift();
    for (let grew = true; grew && !closed(ring); ) {
      grew = false;
      for (let i = 0; i < left.length; i++) {
        const p = left[i];
        const end = ring[ring.length - 1];
        if (same(end, p[0])) ring = [...ring, ...p.slice(1)];
        else if (same(end, p[p.length - 1])) ring = [...ring, ...[...p].reverse().slice(1)];
        else continue;
        left.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (closed(ring)) rings.push(ring);
  }
  return rings;
}

const out = [];
const emit = (type, id, tags, geometry) =>
  out.push('\x1e' + JSON.stringify({ type: 'Feature', geometry, properties: { '@type': type, '@id': id, ...tags } }));
for (const el of data.elements) {
  const t = el.tags ?? {};
  if (el.type === 'way' && el.geometry) {
    const c = el.geometry.map(xy);
    // As osmium does: a closed way that's an area comes out as a Polygon, a line as a LineString.
    if (closed(c) && t.golf !== 'hole') emit('way', el.id, t, { type: 'Polygon', coordinates: [c] });
    else if (c.length >= 2) emit('way', el.id, t, { type: 'LineString', coordinates: c });
  } else if (el.type === 'relation' && el.members) {
    const outers = el.members.filter((m) => m.type === 'way' && m.role !== 'inner' && m.geometry).map((m) => m.geometry.map(xy));
    const rings = stitch(outers);
    if (rings.length) emit('relation', el.id, t, { type: 'MultiPolygon', coordinates: rings.map((r) => [r]) });
  }
}
fs.writeFileSync(outFile, out.join('\n') + '\n');
console.log(`${course.name}: ${out.length} map features around it`);
console.log(`KEY ${course.key}`);
