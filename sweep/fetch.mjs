// Fetches one real course's map from OpenStreetMap as a test file shaped like the weekly build's
// input (`osmium export -f geojsonseq -a type,id`), so it can be checked with sweep/check.mjs and,
// when it shows a problem, kept as a fixture in test/.
//
//   node sweep/fetch.mjs "<what a golfer types> | <town, state>" <out.geojsonseq>
//   node sweep/fetch.mjs w123456 <out.geojsonseq>        (an OpenStreetMap way or relation)
//
// Needs the internet (Nominatim, Overpass, the OpenStreetMap API): the course sweep runs it on
// GitHub Actions (.github/workflows/sweep.yml). Prints the course's key on the last line.
import fs from 'node:fs';

const [, , query, outFile] = process.argv;
if (!query || !outFile) {
  console.error('usage: node sweep/fetch.mjs "<what a golfer types> | <town, state>" | w<id> | r<id>  <out.geojsonseq>');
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

/**
 * The course, found the way the app's search finds it (osmSearch in the app's src/lib/osm.ts):
 * "golf course <what you typed>", then what you typed, then without spaces. Of the golf
 * courses that come back, the one in the town or state given after "|", else the first.
 */
async function findCourse(q) {
  const m = q.match(/^([wr])(\d+)$/);
  if (m) {
    const [hit] = await getJson(`https://nominatim.openstreetmap.org/lookup?format=jsonv2&osm_ids=${m[1].toUpperCase()}${m[2]}`);
    return hit && summary(hit, []);
  }
  const [typed, where = ''] = q.split('|').map((x) => x.trim());
  const search = (text) => getJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=us&limit=30&q=${encodeURIComponent(text)}`);
  const golf = (list) => list.filter((r) => r.name && r.type === 'golf_course' && (r.osm_type === 'way' || r.osm_type === 'relation' || r.osm_type === 'node'));
  // As the app's searchCore (src/lib/osm.ts): "and" and "&" go too, as the map spells them either way.
  const core = typed.replace(/&|\b(golf|course|club|country|and)\b/gi, ' ').replace(/\s+/g, ' ').trim() || typed;
  let results = await search(`golf course ${core}`);
  if (golf(results).length < 3) {
    await sleep(1100);
    results = [...results, ...(await search(typed))];
  }
  const squashed = core.replace(/\s+/g, '');
  if (golf(results).length < 3 && squashed !== core) {
    await sleep(1100);
    results = [...results, ...(await search(squashed))];
  }
  // As the app's shorterSearches (src/lib/osm.ts): nothing found, so try again with the first
  // words left off ("Big Cedar Lodge Top of the Rock" is "Top of the Rock" on the map), then the
  // last ("Innisbrook Copperhead" is inside "Innisbrook Golf Resort"); never starting or ending
  // "of"/"the", a single word only from the front (or after a first "The") and a long, uncommon
  // one; at most three.
  const w = core.split(' ').filter(Boolean);
  const joiner = (x) => /^(of|the|at|on|in|by|a)$/i.test(x);
  const common = /^(resort|national|links|park|lakes?|hills|creek|ridge|valley|river|pines|oaks|dunes|springs|municipal|county|city|island|ocean|meadows|woods)$/i;
  const shorter = [];
  const add = (ws) => {
    const text = ws.join(' ');
    if (shorter.length < 3 && ws.length && !joiner(ws[0]) && !joiner(ws[ws.length - 1]) && !shorter.includes(text)) shorter.push(text);
  };
  // A name that starts "The" ("The Sandbox" is "Sandbox at Sand Valley" on the map): without it.
  if (w.length >= 2 && /^(the|a)$/i.test(w[0]) && (w.length > 2 || (w[1].length >= 5 && !common.test(w[1])))) add(w.slice(1));
  for (let i = 1; i <= w.length - 2; i++) add(w.slice(i));
  for (let n = w.length - 1; n >= 1; n--) if (n > 1 || (w[0].length >= 5 && !common.test(w[0]))) add(w.slice(0, n));
  for (const text of shorter) {
    if (golf(results).length) break;
    await sleep(1100);
    results = [...results, ...(await search(`golf course ${text}`))];
  }
  const seen = new Set();
  const found = golf(results).filter((r) => !seen.has(`${r.osm_type}${r.osm_id}`) && seen.add(`${r.osm_type}${r.osm_id}`));
  const places = where.toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  // "Phoenix, AZ": a place's name in the address, a state's two letters as the state.
  const at = (r, p) => (p.length === 2 ? STATES[p] === (r.address?.state ?? '').toLowerCase() : r.display_name.toLowerCase().includes(p));
  const pick = (list) => list.find((r) => places.length && places.every((p) => at(r, p))) ?? list.find((r) => places.some((p) => p.length === 2 && at(r, p))) ?? (places.length ? undefined : list[0]);
  let hit = pick(found);
  // As the app's osmSearch: nothing near, so the course may go by the park or neighbourhood it's
  // in ("Franklin Park" in Boston is William J. Devine Golf Course on the map). Find the place
  // of that name around the town (the app looks around the golfer) and the courses inside it.
  if (!hit && where) {
    await sleep(1100);
    const [town] = await getJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=us&limit=1&q=${encodeURIComponent(where)}`);
    if (town) {
      const [la, lo] = [Number(town.lat), Number(town.lon)];
      await sleep(1100);
      const named = await getJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=us&limit=10&bounded=1&viewbox=${[lo - 0.75, la + 0.75, lo + 0.75, la - 0.75].join(',')}&q=${encodeURIComponent(core)}`);
      const inside = [];
      for (const box of placeBoxes(named, core)) {
        await sleep(1100);
        inside.push(...golf(await getJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=us&limit=10&bounded=1&viewbox=${box.join(',')}&q=golf%20course`)));
      }
      console.log(`PLACES ${named.map((r) => `${r.name} (${r.category}/${r.type})`).join('; ') || 'none'}; courses inside: ${inside.map((r) => r.name).join('; ') || 'none'}`);
      hit = pick(inside);
      if (hit) return { ...summary(hit, inside), inPlace: true };
      // As the app's initialsMatch: initials the map spells out ("UNM Championship" is
      // "University of New Mexico Championship Golf Course"), among the courses around the town.
      if (initialsIn(core).length) {
        const dLat = 40000 / 111320;
        const dLon = dLat / Math.cos((la * Math.PI) / 180);
        await sleep(1100);
        const around = golf(await getJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=us&limit=50&bounded=1&viewbox=${[lo - dLon, la + dLat, lo + dLon, la - dLat].join(',')}&q=golf%20course`));
        const byInitials = around.filter((r) => initialsMatch(core, r.name));
        console.log(`INITIALS ${byInitials.map((r) => r.name).join('; ') || 'none'} (of ${around.length} nearby)`);
        if (byInitials.length) return { ...summary(byInitials[0], byInitials), byInitials: true };
      }
    }
  }
  if (!hit) return { notFound: true, shown: found.slice(0, 5).map((r) => r.display_name) };
  return summary(hit, found);
}

// As the app's initialsIn and initialsMatch (src/lib/osm.ts).
const INITIALS_SKIP = new Set(['of', 'the', 'and', 'at', 'a', '&']);
function initialsIn(core) {
  return core
    .split(' ')
    .filter((x) => /^[a-z]{2,5}$/i.test(x) && !/^(of|the|at|on|in|by|a)$/i.test(x) && (x === x.toUpperCase() || !/[aeiouy]/i.test(x)));
}
function initialsMatch(core, name) {
  const inits = initialsIn(core);
  if (!inits.length) return false;
  const words = name.toLowerCase().replace(/[^a-z0-9&' ]+/g, ' ').split(' ').filter(Boolean);
  const rest = core.split(' ').filter((x) => x && !inits.includes(x)).map((x) => x.toLowerCase());
  if (!rest.every((x) => words.includes(x))) return false;
  const letters = (ws) => ws.map((x) => x[0]).join('');
  const all = letters(words);
  const main = letters(words.filter((x) => !INITIALS_SKIP.has(x)));
  return inits.every((i) => {
    const l = i.toLowerCase();
    return words.includes(l) || main.includes(l) || all.includes(l);
  });
}

// As the app's placeBoxes (src/lib/osm.ts): the places named as typed (a park, a neighbourhood),
// no wider than about seven miles, as viewboxes padded a few hundred yards. At most two.
const PLACE_CLASSES = new Set(['leisure', 'landuse', 'natural', 'boundary', 'place']);
const PLACE_TYPES_SKIPPED = new Set(['golf_course', 'city', 'town', 'county', 'state', 'administrative', 'country']);
function placeBoxes(results, core, max = 2) {
  const want = core.toLowerCase();
  const out = [];
  for (const r of results) {
    if (out.length >= max) break;
    if (!r.name || !r.boundingbox || r.boundingbox.length < 4) continue;
    if (!PLACE_CLASSES.has(r.category ?? '') || PLACE_TYPES_SKIPPED.has(r.type ?? '')) continue;
    if (!r.name.toLowerCase().includes(want)) continue;
    const [s, n, w, e] = r.boundingbox.map(Number);
    if (![s, n, w, e].every(Number.isFinite) || n - s > 0.1 || e - w > 0.12 || n <= s || e <= w) continue;
    const pad = 0.004;
    const box = [w - pad, n + pad, e + pad, s - pad];
    if (!out.some((b) => b.join() === box.join())) out.push(box);
  }
  return out;
}

function summary(hit, found) {
  const [s, n, w, e] = hit.boundingbox.map(Number);
  return {
    key: `${hit.osm_type[0]}${hit.osm_id}`, // w, r or n
    node: hit.osm_type === 'node',
    name: hit.name || hit.display_name,
    box: [s, w, n, e],
    rank: found.indexOf(hit) + 1,
    count: found.length,
  };
}

// State abbreviations, to match "| Phoenix, AZ" against Nominatim's "Arizona".
const STATES = Object.fromEntries(
  'al alabama ak alaska az arizona ar arkansas ca california co colorado ct connecticut de delaware dc district_of_columbia fl florida ga georgia hi hawaii id idaho il illinois in indiana ia iowa ks kansas ky kentucky la louisiana me maine md maryland ma massachusetts mi michigan mn minnesota ms mississippi mo missouri mt montana ne nebraska nv nevada nh new_hampshire nj new_jersey nm new_mexico ny new_york nc north_carolina nd north_dakota oh ohio ok oklahoma or oregon pa pennsylvania ri rhode_island sc south_carolina sd south_dakota tn tennessee tx texas ut utah vt vermont va virginia wa washington wv west_virginia wi wisconsin wy wyoming'
    .split(' ')
    .reduce((acc, w, i, a) => (i % 2 ? acc : [...acc, [w, a[i + 1].replace(/_/g, ' ')]]), []),
);

let course = await findCourse(query);
// Not on the map as a course: maybe only its holes are ("Pacific Dunes Hole 7"), which the
// app finds in the build's search.json. Fetch the town's golf map (about 4 miles each way) and
// let sweep/check.mjs look there.
const town = query.split('|')[1]?.trim();
if (course?.notFound && town) {
  await sleep(1100);
  const [place] = await getJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=us&limit=1&q=${encodeURIComponent(town)}`);
  if (place) {
    const [la, lo] = [Number(place.lat), Number(place.lon)];
    console.log(`NOT ON THE MAP AS A COURSE: looking for its holes around ${town}.`);
    console.log(`The search shows: ${course.shown?.length ? course.shown.join('; ') : 'no golf courses'}.`);
    course = { key: 'search', name: query.split('|')[0].trim(), box: [la - 0.12, lo - 0.15, la + 0.12, lo + 0.15], shown: course.shown };
  }
}
if (!course || course.notFound) {
  const shown = course?.shown?.length ? ` The search shows: ${course.shown.join('; ')}.` : ' The search shows no golf courses.';
  console.log(`NOT FOUND: searching the app's way for "${query.split('|')[0].trim()}" doesn't find it.${shown}`);
  process.exit(3);
}
// A course that's only a pin: fetch the area around it (about a mile each way), to see which
// outline and holes it is on.
if (course.node) {
  const [la, lo] = [(course.box[0] + course.box[2]) / 2, (course.box[1] + course.box[3]) / 2];
  course.box = [la - 0.012, lo - 0.015, la + 0.012, lo + 0.015];
  console.log(`PIN ${la},${lo}`);
}
if (course.rank) console.log(`Search: result ${course.rank} of ${course.count} golf courses${course.inPlace ? ' inside the place of that name' : course.byInitials ? ' nearby, by its initials' : ''}.`);
// Around the course, with room for holes that stick out of its outline (Pebble Beach's 8th).
const pad = 0.004;
const [s, w, n, e] = [course.box[0] - pad, course.box[1] - pad, course.box[2] + pad, course.box[3] + pad];
const bb = `${s},${w},${n},${e}`;
const overpass = `[out:json][timeout:90];
(nwr["leisure"="golf_course"](${bb});
 way["golf"~"^(hole|green|tee|bunker|fairway|water_hazard|lateral_water_hazard)$"](${bb});
 nwr["natural"="water"](${bb}););
out geom;`;
// The same servers as the app (OVERPASS_URLS in its src/lib/osm.ts), in turn: on 2027-01-02 the
// main one refused every connection from GitHub and the whole sweep came back empty.
const OVERPASS_URLS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
let data;
for (const [i, url] of OVERPASS_URLS.entries()) {
  try {
    data = await getJson(url, { method: 'POST', body: new URLSearchParams({ data: overpass }) }, 2);
    break;
  } catch (e) {
    if (i === OVERPASS_URLS.length - 1) throw e;
    console.error(`${new URL(url).host} didn't answer (${e.cause?.code ?? e.message}); trying the next server.`);
  }
}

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
  if (el.type === 'node' && t.leisure === 'golf_course') {
    // A course that's only a pin.
    emit('node', el.id, t, { type: 'Point', coordinates: [el.lon, el.lat] });
  } else if (el.type === 'way' && el.geometry) {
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
