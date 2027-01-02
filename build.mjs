// Builds Boring Golf's course files from OpenStreetMap golf features.
//
//   node build.mjs <golf.geojsonseq> <output folder>
//
// Input is `osmium export -f geojsonseq -a type,id` of a file that holds only
// leisure=golf_course areas, golf=hole / green / tee / bunker / fairway ways, water areas and state outlines
// (admin_level=4 boundaries; see the workflow).
// Output: one small JSON file per course that has mapped holes, at
//   <out>/c/w<way id>.json  or  <out>/c/r<relation id>.json
// plus <out>/index.json with counts, and maps-missing.json / .csv: every course without a
// proper map. Map data © OpenStreetMap contributors, ODbL.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const [, , input, outDir] = process.argv;
if (!input || !outDir) {
  console.error('usage: node build.mjs <golf.geojsonseq> <output folder>');
  process.exit(1);
}

const GRID = 0.05; // degrees per spatial-index cell
const R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

function meters(a, b) {
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const round = (p) => [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6];
// GeoJSON is [lon, lat]; we store [lat, lon] like the app.
const latLon = (c) => [c[1], c[0]];

function centroid(ring) {
  let la = 0;
  let lo = 0;
  for (const p of ring) {
    la += p[0];
    lo += p[1];
  }
  return [la / ring.length, lo / ring.length];
}

function inside(p, ring) {
  let ins = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a[0] > p[0] !== b[0] > p[0] && p[1] < ((b[1] - a[1]) * (p[0] - a[0])) / (b[0] - a[0]) + a[1]) ins = !ins;
  }
  return ins;
}

function ringArea(ring) {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += (ring[j][1] + ring[i][1]) * (ring[j][0] - ring[i][0]);
  return Math.abs(s / 2);
}

/** Outer rings of a Polygon / MultiPolygon, or a closed LineString, as [lat, lon] arrays. */
function outerRings(geom) {
  if (!geom) return [];
  if (geom.type === 'Polygon') return [geom.coordinates[0].map(latLon)];
  if (geom.type === 'MultiPolygon') return geom.coordinates.map((poly) => poly[0].map(latLon));
  if (geom.type === 'LineString') {
    const c = geom.coordinates;
    const closed = c.length > 3 && c[0][0] === c[c.length - 1][0] && c[0][1] === c[c.length - 1][1];
    return closed ? [c.map(latLon)] : [];
  }
  return [];
}

/** [minLat, minLon, maxLat, maxLon] around some rings. */
function bbox(rings) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rings) {
    for (const [la, lo] of r) {
      b[0] = Math.min(b[0], la);
      b[1] = Math.min(b[1], lo);
      b[2] = Math.max(b[2], la);
      b[3] = Math.max(b[3], lo);
    }
  }
  return b;
}

/** Keeps at most ~4000 points of a ring: plenty to tell which state a course is in. */
function thin(ring) {
  const step = Math.ceil(ring.length / 4000);
  return step <= 1 ? ring : ring.filter((_, i) => i % step === 0);
}

const states = []; // { name, rings, box }

/** The state a point is in, from the state outlines in the input. */
function stateAt(p) {
  for (const s of states) {
    const [a, b, c, d] = s.box;
    if (p[0] < a || p[0] > c || p[1] < b || p[1] > d) continue;
    if (s.rings.some((r) => inside(p, r))) return s.name;
  }
  return undefined;
}

/**
 * Whether a course's holes make a proper map: all of 1–18, or all of 1–9 with nothing past 9.
 * Otherwise the hole numbers missing from the 9 or 18 it looks like.
 */
function mapGaps(numbers) {
  const has = new Set(numbers);
  const want = numbers.some((n) => n > 9) ? 18 : 9;
  const missing = [];
  for (let n = 1; n <= want; n++) if (!has.has(n)) missing.push(n);
  return missing;
}

// ---- Course check: fixes, then the app's own check (appcheck/, copied from the app) ----

const require = createRequire(import.meta.url);
const { checkCourse } = require('./appcheck/courseCheck.js');
const { parseCourseFile } = require('./appcheck/courseData.js');
const { holeRef, nameMatches, pickHoleLines, tagPart } = require('./appcheck/holeRefs.js');

// The par the app assumes for a hole with none (as the app's course loading does).
const DEFAULT_PARS = [4, 4, 3, 4, 5, 4, 3, 4, 5, 4, 4, 3, 4, 5, 4, 3, 4, 5];

const pathYards = (pts) => pts.slice(1).reduce((s, p, i) => s + meters(pts[i], p), 0) * 1.0936133;

/** The par a hole's length says it is (from its longest tees). */
const parForYards = (yd) => (yd <= 250 ? 3 : yd <= 490 ? 4 : yd <= 650 ? 5 : 6);

/** Whether a mapped par is clearly wrong for the hole's length. */
function parMisfits(par, yd) {
  if (par === 3) return yd > 290;
  if (par === 4) return yd < 190 || yd > 560;
  if (par === 5) return yd < 380;
  if (par === 6) return yd < 560;
  return true;
}

/** The nearest mapped green to a point, within 70 m. */
function nearestGreen(greens, p) {
  let best;
  let bestD = 70;
  for (const g of greens) {
    const d = meters(p, g.center);
    if (d < bestD) {
      bestD = d;
      best = g;
    }
  }
  return best && { green: best, d: bestD };
}

/**
 * A spot inside a green's outline for the green's middle: the outline's centre if it's inside
 * (it isn't, for a kidney-shaped green), else where the hole's line ends, else a point
 * nudged in from the edge.
 */
function insideSpot(outline, center, end) {
  if (inside(center, outline)) return center;
  if (inside(end, outline)) return end;
  for (const p of outline) {
    const q = [p[0] + (center[0] - p[0]) * 0.25, p[1] + (center[1] - p[1]) * 0.25];
    if (inside(q, outline)) return q;
  }
  return undefined;
}

/** The app's check on a course file, building the course the way the app does. */
function appCheck(file) {
  const mapped = parseCourseFile(file);
  const count = mapped.length >= 10 || mapped.some((h) => h.number > 9) ? 18 : 9;
  const holes = Array.from({ length: count }, (_, i) => {
    const m = mapped.find((h) => h.number === i + 1);
    return { number: i + 1, par: m?.par || DEFAULT_PARS[i], yards: m?.yards, geo: m?.geo };
  });
  return checkCourse(holes);
}

const courses = new Map(); // key -> { key, name, rings, area, holes: [], greens: [] }
const pins = []; // { key, name, at }
const grid = new Map(); // "x:y" -> course keys
const holeLines = [];
const greens = [];
const tees = [];

// Hole lines the build couldn't use, and why: counted in course-check.json each week, and listed
// course by course in explain.json when BG_EXPLAIN is set (the course sweep, sweep/check.mjs).
const dropped = [];
function drop(h, why, course) {
  dropped.push({ id: `${h.tags['@type'] === 'relation' ? 'r' : 'w'}${h.tags['@id']}`, ref: h.tags.ref, name: h.tags.name, why, course, at: round(h.path[Math.floor(h.path.length / 2)]) });
}

const cell = (lat, lon) => `${Math.floor(lat / GRID)}:${Math.floor(lon / GRID)}`;

function indexCourse(c) {
  const lats = c.rings.flat().map((p) => p[0]);
  const lons = c.rings.flat().map((p) => p[1]);
  for (let y = Math.floor(Math.min(...lats) / GRID); y <= Math.floor(Math.max(...lats) / GRID); y++) {
    for (let x = Math.floor(Math.min(...lons) / GRID); x <= Math.floor(Math.max(...lons) / GRID); x++) {
      const k = `${y}:${x}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(c.key);
    }
  }
}

/** The smallest course whose outline contains the point (handles courses inside resorts). */
function courseAt(p) {
  let best;
  for (const key of grid.get(cell(p[0], p[1])) ?? []) {
    const c = courses.get(key);
    if (c.rings.some((r) => inside(p, r)) && (!best || c.area < best.area)) best = c;
  }
  return best;
}

/** Metres from a point to the nearest edge of a ring (flat-earth, fine at a course's size). */
function metersToRing(p, ring) {
  const k = Math.cos(rad(p[0]));
  const xy = (q) => [(q[1] - p[1]) * k * 111195, (q[0] - p[0]) * 111195];
  let best = Infinity;
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = xy(ring[i - 1]);
    const [bx, by] = xy(ring[i]);
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/** `count` points evenly spaced along a line, both ends included. */
function alongLine(line, count = 11) {
  const legs = line.slice(1).map((p, i) => meters(line[i], p));
  const total = legs.reduce((a, b) => a + b, 0);
  return Array.from({ length: count }, (_, k) => {
    let left = (total * k) / (count - 1);
    let i = 0;
    while (i < legs.length - 1 && left > legs[i]) left -= legs[i++];
    const t = legs[i] ? Math.min(1, left / legs[i]) : 0;
    const [a, b] = [line[i], line[i + 1]];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  });
}

/**
 * The course most of a hole is on: at least half of the points along it, tee to green. One point
 * isn't enough: Pebble Beach's 8th plays over the cliffs, and its middle is outside the course.
 */
function courseAlong(line) {
  const pts = alongLine(line);
  const votes = new Map();
  for (const p of pts) {
    const c = courseAt(p);
    if (c) votes.set(c, (votes.get(c) ?? 0) + 1);
  }
  const [best] = [...votes].sort((a, b) => b[1] - a[1]);
  return best && best[1] * 2 >= pts.length ? best[0] : undefined;
}

// ---- Bunkers, water and fairways ----
// Each course file lists its bunker, water and fairway outlines (hz: { b, w, f }); the app
// shares them out to the holes they're near, for reach and carry yardages and the ball's lie.
const HAZARD_LINE = /"golf":"(bunker|fairway|water_hazard|lateral_water_hazard)"|"natural":"water"/;
/** Water bigger than this across (meters) is a lake the course sits beside: left out. */
const MAX_HAZARD_M = 1500;

function hazardKind(p) {
  if (p.golf === 'bunker') return 'b';
  if (p.golf === 'fairway') return 'f';
  if (p.golf === 'water_hazard' || p.golf === 'lateral_water_hazard' || p.natural === 'water') return 'w';
  return undefined;
}

/** A ring with the points dropped that it stays within `tol` meters without (Douglas-Peucker). */
function simplify(ring, tol = 1) {
  if (ring.length <= 4) return ring;
  const o = ring[0];
  const k = Math.cos(rad(o[0]));
  const xy = ring.map((p) => [rad(p[1] - o[1]) * R * k, rad(p[0] - o[0]) * R]);
  const keep = new Uint8Array(ring.length);
  keep[0] = 1;
  keep[ring.length - 1] = 1;
  const stack = [[0, ring.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = xy[a];
    const [bx, by] = xy[b];
    const len = Math.hypot(bx - ax, by - ay);
    let far = -1;
    let farD = tol;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = xy[i];
      const d = len ? Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len : Math.hypot(px - ax, py - ay);
      if (d > farD) {
        farD = d;
        far = i;
      }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return ring.filter((_, i) => keep[i]);
}

const round5 = (p) => [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5];

/** Second pass over the input: files each bunker, pond and fairway under the course it's on. */
async function readHazards() {
  let count = 0;
  const seen = new Set();
  const rl2 =readline.createInterface({ input: fs.createReadStream(input), crlfDelay: Infinity });
  for await (const raw of rl2) {
    if (!HAZARD_LINE.test(raw)) continue;
    const line = raw.replace(/^\x1e/, '').trim();
    if (!line) continue;
    const f = JSON.parse(line);
    const kind = hazardKind(f.properties ?? {});
    if (!kind) continue;
    // A closed way can come out twice (as an area and as a line): keep it once.
    const id = `${f.properties['@type']}${f.properties['@id']}`;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const ring of outerRings(f.geometry)) {
      const b = bbox([ring]);
      if (ring.length < 4 || meters([b[0], b[1]], [b[2], b[3]]) > MAX_HAZARD_M) continue;
      // The course it's on: the one around its middle, else around any part of it (a pond on the edge).
      let c = courseAt(centroid(ring));
      const step = Math.max(1, Math.floor(ring.length / 12));
      for (let i = 0; !c && i < ring.length; i += step) c = courseAt(ring[i]);
      if (!c) continue;
      const thin = simplify(ring).map(round5);
      if (thin.length < 4) continue;
      c.hz ??= {};
      (c.hz[kind] ??= []).push(thin);
      count++;
    }
  }
  return count;
}

const rl = readline.createInterface({ input: fs.createReadStream(input), crlfDelay: Infinity });
let lines = 0;
for await (let line of rl) {
  line = line.replace(/^\x1e/, '').trim();
  if (!line) continue;
  lines++;
  // Bunkers, water and fairways are read in a second pass, once the courses are known.
  if (HAZARD_LINE.test(line) && !/"golf":"(hole|green|tee)"|"leisure":"golf_course"|"admin_level"/.test(line)) continue;
  const f = JSON.parse(line);
  const p = f.properties ?? {};
  const type = p['@type'];
  const id = p['@id'];
  if (p.boundary === 'administrative' && p.admin_level === '4' && p.name) {
    // A state's outline, to say which state each unmapped course is in.
    const rings = outerRings(f.geometry).map(thin);
    if (rings.length) states.push({ name: p.name, rings, box: bbox(rings) });
  } else if (p.leisure === 'golf_course' && (type === 'way' || type === 'relation')) {
    const rings = outerRings(f.geometry);
    if (!rings.length) continue;
    const key = `${type === 'way' ? 'w' : 'r'}${id}`;
    const c = { key, name: p.name ?? '', state: p['addr:state'], rings, area: rings.reduce((s, r) => s + ringArea(r), 0), holes: [], greens: [] };
    courses.set(key, c);
    indexCourse(c);
  } else if (p.leisure === 'golf_course' && type === 'node' && p.name && f.geometry?.type === 'Point') {
    // A course that's only a pin (Bethpage Black, Bandon Dunes): given its own file below, from
    // the outline it's on or the hole lines around it.
    pins.push({ key: `n${id}`, name: p.name, at: latLon(f.geometry.coordinates) });
  } else if (p.golf === 'hole' && f.geometry?.type === 'LineString') {
    // Skip a hole drawn as a closed shape (its outline): it has no tee-to-green line, and its
    // start is its end, so the tee would land on the green. Another line for the hole may exist.
    const path = f.geometry.coordinates.map(latLon);
    if (path.length < 2 || meters(path[0], path[path.length - 1]) < 2) {
      drop({ path, tags: p }, 'drawn as an outline, not a line from tee to green');
      continue;
    }
    holeLines.push({ path, tags: p });
  } else if (p.golf === 'hole') {
    // A hole mapped as an area (osmium makes a closed way a Polygon).
    const [ring] = outerRings(f.geometry);
    if (ring) drop({ path: ring, tags: p }, 'drawn as an outline, not a line from tee to green');
  } else if (p.golf === 'green') {
    const [ring] = outerRings(f.geometry);
    if (ring) greens.push({ outline: ring, center: centroid(ring) });
  } else if (p.golf === 'tee') {
    // Tee boxes: just the middle of each. The app works out which hole and tees each one is.
    const [ring] = outerRings(f.geometry);
    if (ring) tees.push(centroid(ring));
  }
}

const hazardCount = await readHazards();

// Every green by grid cell, to find the greens near a point whatever course they're filed under.
const greenGrid = new Map();
for (const g of greens) {
  const k = cell(g.center[0], g.center[1]);
  if (!greenGrid.has(k)) greenGrid.set(k, []);
  greenGrid.get(k).push(g);
}
function greensNear(p) {
  const y = Math.floor(p[0] / GRID);
  const x = Math.floor(p[1] / GRID);
  const out = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) out.push(...(greenGrid.get(`${y + dy}:${x + dx}`) ?? []));
  return out;
}

// A hole goes to the course its middle is on. Holes whose middle is on no course are added after
// those, by where most of the hole is, so they only ever fill a gap.
const strays = [];
const loose = []; // hole lines on no course outline
for (const h of holeLines) {
  const c = courseAt(h.path[Math.floor(h.path.length / 2)]);
  if (c) c.holes.push(h);
  else strays.push(h);
}
const offCourse = [];
for (const h of strays) {
  const c = courseAlong(h.path);
  if (c) c.holes.push(h);
  else offCourse.push(h);
}
// Holes drawn just outside their course's outline (Rock Manor's 11th to 13th: the outline stops
// short of them). A line on no outline goes to the one course whose outline is within
// NEAR_OUTLINE_M of it, when that course has holes of its own and none with this number, and the
// line is plainly numbered or marked with the course's name. So it only ever fills a gap, and a
// course drawn with no outline at all (Bandon Dunes) keeps its holes for its pin.
const NEAR_OUTLINE_M = 150;
// Furthest a golfer walks from a green to the next tee, for a hole taken by where it lies.
const WALK_GAP_M = 250;
const filled = new Map(); // course -> numbers filled this way
const lineEnds = (h) => [h.path[0], h.path[h.path.length - 1]];
// Near a course: within NEAR_OUTLINE_M of its outline, or a short walk from one of its holes
// (tee to the green before, green to the next tee), so a run of holes outside it comes in one
// by one.
function coursesNear(h) {
  const pts = alongLine(h.path);
  const around = new Set();
  for (const p of lineEnds(h)) {
    const y = Math.floor(p[0] / GRID);
    const x = Math.floor(p[1] / GRID);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const k of grid.get(`${y + dy}:${x + dx}`) ?? []) around.add(k);
  }
  const [tee, green] = lineEnds(h);
  return [...around]
    .map((k) => courses.get(k))
    .filter(
      (c) =>
        c.rings.some((r) => pts.some((p) => metersToRing(p, r) <= NEAR_OUTLINE_M)) ||
        c.holes.some((o) => {
          const [t, g] = lineEnds(o);
          return meters(g, tee) <= WALK_GAP_M || meters(green, t) <= WALK_GAP_M;
        }),
    );
}
let pending = offCourse;
for (let changed = true; changed; ) {
  changed = false;
  const rest = [];
  for (const h of pending) {
    const ref = holeRef(h.tags);
    const near = ref ? coursesNear(h) : [];
    const c = near.length === 1 ? near[0] : undefined;
    const fits =
      c &&
      (!ref.label || (c.name && nameMatches(c.name, ref.label))) &&
      (c.outlineHoles ??= new Set(c.holes.map((o) => holeRef(o.tags)?.n))).size >= 6 &&
      !c.outlineHoles.has(ref.n);
    if (!fits) {
      rest.push(h);
      continue;
    }
    // A second line for the same number comes too: the hole picker keeps one, and the other
    // may be the next hole drawn with the wrong number (Rock Manor's 14th is a second "13").
    c.holes.push(h);
    if (!filled.has(c)) filled.set(c, new Set());
    if (!filled.get(c).has(ref.n)) (c.nearFixes ??= []).push(`hole ${ref.n}: drawn just outside the course outline, taken in`);
    filled.get(c).add(ref.n);
    changed = true;
  }
  pending = rest;
}
for (const h of pending) {
  drop(h, 'not on any course outline');
  loose.push(h);
}
// Outline holes go to the course they're on, for the report.
for (const d of dropped) d.course ??= courseAt(d.at)?.key;
for (const g of greens) courseAt(g.center)?.greens.push(g);
for (const t of tees) {
  const c = courseAt(t);
  if (c) (c.tees ??= []).push(t);
}

fs.mkdirSync(path.join(outDir, 'c'), { recursive: true });
let written = 0;
let holeCount = 0;
const report = { passed: 0, fixed: [], unavailable: [], pins: [], holeOnly: [] };
/**
 * A course's holes for its file, from the hole lines on it, and the fixes made. `anchor` (a
 * course that's only a pin) is where to start when two sets of holes share numbers.
 */
function courseHoles(c, { anchor, quiet } = {}) {
  const byNumber = new Map();
  const fixes = quiet ? [] : [...(c.nearFixes ?? [])];
  // One course's lines, one per hole: where the outline holds another course's holes too
  // ("7 - #5" beside plain "7"), only one course's are kept, as the app does with live maps.
  // Of two lines for a hole, one that ends on a green wins.
  const endsOnGreen = (h) => (nearestGreen(greensNear(h.path[h.path.length - 1]), h.path[h.path.length - 1]) ? 1 : 0);
  // Then of two lines for a hole, the one a golfer walks to from the hole before (Augusta's Par 3
  // course is numbered 1-9 inside the big course's outline).
  const ends = (h) => [h.path[0], h.path[h.path.length - 1]];
  const { picked, left } = pickHoleLines(c.holes, (h) => h.tags, c.name, endsOnGreen, ends, anchor);
  for (const label of left) fixes.push(`left out another course's holes (${label ? `marked "${label}"` : 'plain numbers'})`);
  const used = new Set(picked.map((x) => x.line));
  // A hole missing between two that are there, and one line left over that is where a golfer
  // walks from the one before to the one after: that line is the missing hole. Rock Manor's
  // 10th has no number and its 14th is drawn as a second "13". Only a line with no number, or
  // a second line for a number already taken (marked as that one is), and only when it's the
  // one such line.
  const byN = new Map(picked.map((x) => [x.n, x]));
  const last = Math.max(0, ...byN.keys()) > 9 ? 18 : 9;
  const first = (h) => h.path[0];
  const end = (h) => h.path[h.path.length - 1];
  for (let n = 2; n < last; n++) {
    const prev = byN.get(n - 1);
    const next = byN.get(n + 1);
    if (byN.has(n) || !prev || !next) continue;
    const fits = c.holes.filter((h) => {
      if (used.has(h)) return false;
      const ref = holeRef(h.tags);
      if (ref && !(byN.has(ref.n) && holeRef(byN.get(ref.n).line.tags)?.label === ref.label)) return false;
      return meters(end(prev.line), first(h)) <= WALK_GAP_M && meters(end(h), first(next.line)) <= WALK_GAP_M;
    });
    if (fits.length !== 1) continue;
    const [h] = fits;
    const ref = holeRef(h.tags);
    byN.set(n, { line: h, n, of: 0 });
    picked.push(byN.get(n));
    used.add(h);
    fixes.push(`hole ${n}: ${ref ? `a second line for hole ${ref.n}` : 'a line with no number'} between ${n - 1} and ${n + 1}, taken as ${n}`);
  }
  picked.sort((a, b) => a.n - b.n);
  for (const h of c.holes) {
    if (used.has(h) || quiet) continue;
    const ref = holeRef(h.tags);
    drop(
      h,
      !ref
        ? `no hole number (ref ${h.tags.ref === undefined ? 'missing' : `"${h.tags.ref}"`})`
        : picked.some((x) => x.n === ref.n && holeRef(x.line.tags)?.label === ref.label)
          ? `a second line for hole ${ref.n}`
          : `another course's hole (marked "${ref.label}")`,
      c.key,
    );
  }
  for (const { line: h, n, of } of picked) {
    // Fix: a hole drawn from the green back to the tee (its line starts at a green and ends
    // away from one) is turned around.
    // Only when the line starts right on a green and no green at all (this course's or a
    // neighbour's) is near its end: a tee often sits just past the last hole's green.
    let line = h.path;
    const atStart = nearestGreen(greensNear(line[0]), line[0]);
    const atEnd = nearestGreen(greensNear(line[line.length - 1]), line[line.length - 1]);
    if (line.length >= 2 && atStart && atStart.d <= 25 && !atEnd) {
      line = [...line].reverse();
      fixes.push(`hole ${n}: line turned around (it ran green to tee)`);
    }
    const end = line[line.length - 1];
    let green = end;
    let outline;
    // Snap the hole's end to the nearest mapped green (filed under this course or a neighbour).
    const near = nearestGreen(greensNear(end), end);
    if (near) {
      green = near.green.center;
      outline = near.green.outline;
      // Fix: the green's middle has to be on the green.
      if (!inside(green, outline)) {
        const spot = insideSpot(outline, green, end);
        if (spot) {
          green = spot;
          fixes.push(`hole ${n}: green's middle moved onto the green`);
        } else {
          outline = undefined;
          fixes.push(`hole ${n}: green outline dropped (its middle wasn't on it)`);
        }
      }
    }
    // A line that's two holes ("1; 10", a nine played twice) may give both holes' values.
    let par = parseInt(tagPart(h.tags.par, of, true) ?? '', 10);
    // Fix: no par, or one that can't be right for the hole's length, comes from the length.
    // (A scorecard's par still wins in the app.)
    const yd = pathYards([...line.slice(0, -1), green]);
    if (!(par >= 3 && par <= 6) || parMisfits(par, yd)) {
      const was = par >= 3 && par <= 6 ? `par ${par}` : 'no par';
      par = parForYards(yd);
      fixes.push(`hole ${n}: ${was} → par ${par} (${Math.round(yd)} yds)`);
    }
    const hcp = parseInt(tagPart(h.tags.handicap, of, false) ?? '', 10);
    const dist = parseFloat(tagPart(h.tags.dist, of, true) ?? '');
    byNumber.set(n, {
      n,
      par,
      ...(hcp > 0 ? { hcp } : {}),
      ...(dist > 0 ? { yd: Math.round(dist * 1.0936133) } : {}),
      path: line.map(round),
      green: round(green),
      ...(outline ? { outline: outline.map(round) } : {}),
    });
  }
  return {
    holes: [...byNumber.values()].sort((a, b) => a.n - b.n),
    fixes,
    mixed: left.length > 0,
    label: picked[0] && holeRef(picked[0].line.tags)?.label,
    lines: picked.map((x) => x.line),
  };
}

for (const c of courses.values()) {
  const { holes, fixes, lines: kept } = courseHoles(c);
  c.numbers = holes.map((h) => h.n);
  c.kept = kept;
  if (!holes.length) continue;
  const file = { v: 1, key: c.key, name: c.name, holes, ...(c.tees ? { tees: c.tees.map(round) } : {}), ...(c.hz ? { hz: c.hz } : {}) };
  // The app's check, on the fixed course. One that still fails is published as not available,
  // so the app says sorry instead of starting a round on maps that don't work.
  const check = appCheck(file);
  if (check.ok) {
    fs.writeFileSync(path.join(outDir, 'c', `${c.key}.json`), JSON.stringify(file));
    if (fixes.length) report.fixed.push({ key: c.key, name: c.name, fixes });
    else report.passed++;
    written++;
    holeCount += holes.length;
  } else {
    fs.writeFileSync(
      path.join(outDir, 'c', `${c.key}.json`),
      JSON.stringify({ v: 1, key: c.key, name: c.name, unavailable: true, problems: check.problems }),
    );
    report.unavailable.push({ key: c.key, name: c.name, problems: check.problems, ...(fixes.length ? { fixes } : {}) });
  }
}

// Courses that are only a pin. On an outline (Bethpage's five courses share one), the pin's
// course's holes from it: "Bethpage Black" takes the "Black - 7" lines. On no outline (Bandon
// Dunes' holes are drawn with no outline round them), the hole lines on no course near the pin:
// "Bandon Dunes Hole 7" rather than "Pacific Dunes Hole 7". Written only when the pin gets at
// least 9 holes that pass the app's check, so a pin never takes worse maps than it had (none).
const PIN_REACH_M = 2500;
let pinFiles = 0;
const claimed = new Set(); // hole lines on no outline that a pin's file took
const looseGrid = new Map();
for (const h of loose) {
  const k = cell(h.path[0][0], h.path[0][1]);
  if (!looseGrid.has(k)) looseGrid.set(k, []);
  looseGrid.get(k).push(h);
}
for (const pin of pins) {
  const host = courseAt(pin.at);
  const y = Math.floor(pin.at[0] / GRID);
  const x = Math.floor(pin.at[1] / GRID);
  const nearby = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) nearby.push(...(looseGrid.get(`${y + dy}:${x + dx}`) ?? []));
  const lines = host ? host.holes : nearby.filter((h) => meters(pin.at, h.path[Math.floor(h.path.length / 2)]) < PIN_REACH_M);
  if (!lines.length) continue;
  const { holes, fixes, mixed, label, lines: used } = courseHoles({ key: pin.key, name: pin.name, holes: lines }, { anchor: pin.at, quiet: true });
  if (holes.length < 9) continue;
  // Around a pin on no outline, two courses' holes and nothing in their names saying which is
  // the pin's: no file, rather than a guess.
  if (!host && mixed && !nameMatches(pin.name, label)) continue;
  // On an outline whose holes are all one course, the pin is that course (a clubhouse pin):
  // the same holes, so the search result that's a pin opens with the maps too.
  const file = { v: 1, key: pin.key, name: pin.name, holes, ...(host?.tees ? { tees: host.tees.map(round) } : {}), ...(host?.hz ? { hz: host.hz } : {}) };
  if (!appCheck(file).ok) continue;
  fs.writeFileSync(path.join(outDir, 'c', `${pin.key}.json`), JSON.stringify(file));
  for (const h of used) claimed.add(h);
  if (host) host.taken = [...(host.taken ?? []), ...used];
  report.pins.push({ key: pin.key, name: pin.name, from: host ? host.key : 'hole lines on no course', holes: holes.length, ...(fixes.length ? { fixes } : {}) });
  pinFiles++;
  holeCount += holes.length;
}

// Courses that are only their holes: hole lines on no outline, near no pin, whose names say
// which course they are ("Pacific Dunes Hole 7", "Peter Hay 3"). OpenStreetMap has no course
// to search for, so the app couldn't find them. The lines with one name, near each other, are
// one course: its file goes under a nearby outline of that name that has no holes of its own,
// else under the line of its lowest hole (a way id like any other). Every one is listed in
// search.json, which the app's search and nearby list read beside OpenStreetMap's.
const LOOSE_REACH_M = 1500;
const holeNamed = (name) =>
  (name ?? '')
    .replace(/[\s\-#:/.,]*(?:hole|no\.?|#)?[\s#]*\d{1,2}\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
const looseGroups = new Map(); // label -> clusters of lines
for (const h of loose) {
  if (claimed.has(h)) continue;
  const label = holeRef(h.tags)?.label;
  const name = holeNamed(h.tags.name);
  if (!label || !/[a-z].*[a-z].*[a-z]/i.test(name)) continue;
  const mid = h.path[Math.floor(h.path.length / 2)];
  const clusters = looseGroups.get(label) ?? [];
  // Joins every cluster it's near (a course is a chain of holes, each near the last).
  const near = clusters.filter((c) => c.some((o) => meters(mid, o.path[Math.floor(o.path.length / 2)]) < LOOSE_REACH_M));
  const merged = [h, ...near.flat()];
  looseGroups.set(label, [...clusters.filter((c) => !near.includes(c)), merged]);
}
const search = []; // { k, n, at, s? }
let holeOnlyFiles = 0;
for (const [label, clusters] of looseGroups) {
  for (const lines of clusters) {
    // The name most of the lines give, as mapped ("Pacific Dunes", not "pacificdunes").
    const counts = Object.groupBy(lines, (h) => holeNamed(h.tags.name));
    const name = Object.entries(counts).sort((a, b) => b[1].length - a[1].length)[0][0];
    const mids = lines.map((h) => h.path[Math.floor(h.path.length / 2)]);
    const at = round([mids.reduce((s, p) => s + p[0], 0) / mids.length, mids.reduce((s, p) => s + p[1], 0) / mids.length]);
    const { holes, fixes } = courseHoles({ key: '', name, holes: lines }, { quiet: true });
    if (holes.length < 9) continue;
    // An outline of this name close by that got no holes (the holes were drawn just outside it).
    const y = Math.floor(at[0] / GRID);
    const x = Math.floor(at[1] / GRID);
    const around = new Set();
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const k of grid.get(`${y + dy}:${x + dx}`) ?? []) around.add(k);
    const host = [...around]
      .map((k) => courses.get(k))
      .find((c) => !c.numbers?.length && c.name && nameMatches(c.name, label) && c.rings.some((r) => meters(centroid(r), at) < PIN_REACH_M));
    const first = holes[0].n;
    const line = lines.find((h) => holeRef(h.tags)?.n === first) ?? lines[0];
    const key = host ? host.key : `${line.tags['@type'] === 'relation' ? 'r' : 'w'}${line.tags['@id']}`;
    // `loose`: the holes aren't on an outline, so live OpenStreetMap has nothing to add to them.
    const file = { v: 1, key, name: host ? host.name : name, loose: true, holes };
    if (!appCheck(file).ok) continue;
    fs.writeFileSync(path.join(outDir, 'c', `${key}.json`), JSON.stringify(file));
    if (host) host.numbers = holes.map((h) => h.n);
    search.push({ k: key, n: file.name, at, ...(stateAt(at) ? { s: stateAt(at) } : {}) });
    report.holeOnly.push({ key, name: file.name, holes: holes.length, ...(host ? { outline: host.key } : {}), ...(fixes.length ? { fixes } : {}) });
    holeOnlyFiles++;
    holeCount += holes.length;
  }
}
// A second course named on its holes, inside another course's outline (Streamsong: the "Red
// and Blue Courses" outline holds Red's holes, plain or named "Streamsong Red", and Blue's,
// named "Streamsong Blue"). The outline keeps the holes it kept; when it left out every line of
// one name, and that name has 9 or more holes that pass the app's check, they become a course
// of that name, listed in search.json, with the outline's bunkers, water and tee boxes. Under
// the line of its lowest hole, like a course that's only its holes.
const namedFrom = (h) => {
  const name = holeNamed(h.tags.name);
  return /[a-z].*[a-z].*[a-z]/i.test(name) && !/^(hole|the)$/i.test(name) ? name : '';
};
for (const c of courses.values()) {
  if (!c.kept?.length) continue;
  const kept = new Set(c.kept);
  const keptNames = new Set(c.kept.map(namedFrom).map((n) => n.toLowerCase()));
  const groups = Object.groupBy(
    c.holes.filter((h) => !kept.has(h) && namedFrom(h)),
    (h) => namedFrom(h),
  );
  for (const [name, lines] of Object.entries(groups)) {
    if (keptNames.has(name.toLowerCase())) continue;
    // Only when no line of this name was kept: the course left them all out.
    if (c.holes.some((h) => kept.has(h) && namedFrom(h) === name)) continue;
    const { holes, fixes } = courseHoles({ key: '', name, holes: lines }, { quiet: true });
    if (holes.length < 9) continue;
    const first = holes[0].n;
    const line = lines.find((h) => holeRef(h.tags)?.n === first) ?? lines[0];
    const key = `${line.tags['@type'] === 'relation' ? 'r' : 'w'}${line.tags['@id']}`;
    // A name that's only the nine ("Lakes") gets the club's in front, so search shows whose.
    const words = (x) => new Set((x ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? []);
    const club = words(c.name);
    const title = c.name && ![...words(name)].some((w) => club.has(w)) ? `${c.name} ${name}` : name;
    const file = { v: 1, key, name: title, loose: true, holes, ...(c.tees ? { tees: c.tees.map(round) } : {}), ...(c.hz ? { hz: c.hz } : {}) };
    if (!appCheck(file).ok) continue;
    fs.writeFileSync(path.join(outDir, 'c', `${key}.json`), JSON.stringify(file));
    c.taken = [...(c.taken ?? []), ...lines];
    const mids = lines.map((h) => h.path[Math.floor(h.path.length / 2)]);
    const at = round([mids.reduce((s, p) => s + p[0], 0) / mids.length, mids.reduce((s, p) => s + p[1], 0) / mids.length]);
    search.push({ k: key, n: title, at, ...(stateAt(at) ? { s: stateAt(at) } : {}) });
    report.holeOnly.push({ key, name: title, holes: holes.length, outline: c.key, inside: true, ...(fixes.length ? { fixes } : {}) });
    holeOnlyFiles++;
    holeCount += holes.length;
  }
}
// More courses in one outline with the same numbers (Medinah's three 18s, all numbered 1-18;
// Pelham Bay and Split Rock; Probstein's nines in Forest Park). The outline keeps the holes it
// kept. Of the lines it left out, the ones a golfer walks round as one course (the same choice
// the outline's own holes were made by) become a course, then the next, while 9 or more holes
// that pass the app's check are left. Each is named for where it lies in the outline
// ("Medinah Country Club, north-west 18"), listed in search.json, with the outline's bunkers,
// water and tee boxes, under the line of its lowest hole.
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const midOf = (h) => h.path[Math.floor(h.path.length / 2)];
const middle = (pts) => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
for (const c of courses.values()) {
  if (!c.kept?.length || !c.name) continue;
  const taken = new Set([...c.kept, ...(c.taken ?? [])]);
  let rest = c.holes.filter((h) => !taken.has(h) && holeRef(h.tags));
  if (rest.length < 9) continue;
  const centre = middle(c.holes.map(midOf));
  const named = new Set();
  for (let more = 0; more < 4 && rest.length >= 9; more++) {
    const { holes, fixes, lines, label } = courseHoles({ key: '', name: c.name, holes: rest }, { quiet: true });
    if (!lines.length) break;
    const used = new Set(lines);
    rest = rest.filter((h) => !used.has(h));
    if (holes.length < 9) continue;
    const at = middle(lines.map(midOf));
    const north = (at[0] - centre[0]) * 111_195;
    const east = (at[1] - centre[1]) * 111_195 * Math.cos(rad(centre[0]));
    const dir = COMPASS[Math.round(((Math.atan2(east, north) * 180) / Math.PI + 360) / 45) % 8];
    const size = holes.length >= 18 ? '18' : holes.length === 9 ? 'nine' : `${holes.length} holes`;
    // Holes marked with the course's number or name ("12 - #5", "Red 7") give it: "No. 5", "Red".
    const mark = /^\d{1,2}$/.test(label ?? '') ? `No. ${label}` : /^[a-z]{3,}$/.test(label ?? '') ? label[0].toUpperCase() + label.slice(1) : '';
    // All par 3s (Seneca's short nine beside its 18): what golfers call it, "the par-3 nine".
    const par3 = holes.every((h) => h.par === 3) && !c.kept.every((h) => h.tags.par === '3');
    let title = mark ? `${c.name} ${mark}` : par3 ? `${c.name}, par-3 ${size === '18' ? 'course' : size}` : `${c.name}, ${dir} ${size}`;
    for (let k = 2; named.has(title); k++) title = `${c.name}, ${dir} ${size} ${k}`;
    const first = holes[0].n;
    const line = lines.find((h) => holeRef(h.tags)?.n === first) ?? lines[0];
    const key = `${line.tags['@type'] === 'relation' ? 'r' : 'w'}${line.tags['@id']}`;
    const file = { v: 1, key, name: title, loose: true, holes, ...(c.tees ? { tees: c.tees.map(round) } : {}), ...(c.hz ? { hz: c.hz } : {}) };
    if (!appCheck(file).ok) continue;
    named.add(title);
    fs.writeFileSync(path.join(outDir, 'c', `${key}.json`), JSON.stringify(file));
    search.push({ k: key, n: title, at: round(at), ...(stateAt(at) ? { s: stateAt(at) } : {}) });
    report.holeOnly.push({ key, name: title, holes: holes.length, outline: c.key, inside: true, sameNumbers: true, ...(fixes.length ? { fixes } : {}) });
    holeOnlyFiles++;
    holeCount += holes.length;
  }
  // The outline's own course, named the same way once its siblings are listed, so search shows
  // "Medinah Country Club, south 18" beside "north-east 18" rather than a bare "Medinah Country
  // Club" that could be any of the three. Listed under the outline's own key: the app gives the
  // map search's result for that key this name. The course file keeps the outline's name.
  // Not when a pin took the outline's holes (Bethpage Black): the pin is that course, listed.
  const pinned = new Set(c.taken ?? []);
  if (named.size && c.kept.length >= 9 && c.numbers?.length >= 9 && !c.kept.some((h) => pinned.has(h))) {
    const at = middle(c.kept.map(midOf));
    const north = (at[0] - centre[0]) * 111_195;
    const east = (at[1] - centre[1]) * 111_195 * Math.cos(rad(centre[0]));
    const dir = Math.hypot(north, east) < 1 ? '' : COMPASS[Math.round(((Math.atan2(east, north) * 180) / Math.PI + 360) / 45) % 8];
    const n = c.numbers.length;
    const size = n >= 18 ? '18' : n === 9 ? 'nine' : `${n} holes`;
    const label = holeRef(c.kept[0].tags)?.label;
    const mark = /^\d{1,2}$/.test(label ?? '') ? `No. ${label}` : /^[a-z]{3,}$/.test(label ?? '') ? label[0].toUpperCase() + label.slice(1) : '';
    const title = mark ? `${c.name} ${mark}` : dir ? `${c.name}, ${dir} ${size}` : '';
    if (title && !named.has(title)) search.push({ k: c.key, n: title, at: round(at), ...(stateAt(at) ? { s: stateAt(at) } : {}) });
  }
}
search.sort((a, b) => a.n.localeCompare(b.n));
fs.writeFileSync(path.join(outDir, 'search.json'), JSON.stringify({ v: 1, generated: new Date().toISOString(), courses: search }));

// What the check found, for a look each week: which courses were fixed and how, and which
// are not available and why.
const byName = (a, b) => a.name.localeCompare(b.name);
report.fixed.sort(byName);
report.unavailable.sort(byName);
fs.writeFileSync(
  path.join(outDir, 'course-check.json'),
  JSON.stringify({
    v: 1,
    generated: new Date().toISOString(),
    checked: report.passed + report.fixed.length + report.unavailable.length,
    passed: report.passed,
    fixed: report.fixed.length,
    unavailable: report.unavailable.length,
    fixedCourses: report.fixed,
    unavailableCourses: report.unavailable,
    // Courses that are only a pin, given maps from the outline they're on or the holes round them.
    pins: report.pins.length,
    pinCourses: report.pins,
    // Courses that are only their holes (no outline, no pin), found by the holes' names.
    holeOnly: report.holeOnly.length,
    holeOnlyCourses: report.holeOnly.sort(byName),
    // Hole lines left out, by reason (20,000 of 163,000 on 2026-12-26).
    dropped: Object.fromEntries(
      Object.entries(Object.groupBy(dropped, (d) => d.why.replace(/\d+|"[^"]*"/g, '…'))).map(([k, v]) => [k, v.length]).sort((a, b) => b[1] - a[1]),
    ),
  }),
);
const csvCell = (s) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
fs.writeFileSync(
  path.join(outDir, 'course-check.csv'),
  [
    'Result,Course,What,OpenStreetMap',
    ...[
      ...report.unavailable.map((x) => ['Not available', x.name, x.problems.join('; '), x.key]),
      ...report.fixed.map((x) => ['Fixed', x.name, x.fixes.join('; '), x.key]),
    ].map(([r, n, w, k]) =>
      [r, csvCell(n), csvCell(w), `https://www.openstreetmap.org/${k[0] === 'w' ? 'way' : 'relation'}/${k.slice(1)}`].join(','),
    ),
  ].join('\n'),
);

fs.writeFileSync(
  path.join(outDir, 'index.json'),
  JSON.stringify({ v: 1, generated: new Date().toISOString(), courses: written, pins: pinFiles, holeOnly: holeOnlyFiles, holes: holeCount, source: 'OpenStreetMap contributors (ODbL)' }),
);
// Every course without a proper map (no holes, or gaps in its 9 or 18), with its state, so they
// can be listed and fixed. Courses without a name are counted but can't be searched in the app.
const missing = [];
let complete = 0;
for (const c of courses.values()) {
  const numbers = c.numbers ?? [];
  const gaps = numbers.length ? mapGaps(numbers) : [];
  if (numbers.length && !gaps.length) {
    complete++;
    continue;
  }
  const biggest = c.rings.reduce((a, r) => (ringArea(r) > ringArea(a) ? r : a));
  const at = round(centroid(biggest));
  missing.push({
    key: c.key,
    name: c.name,
    state: c.state && c.state.length > 2 ? c.state : (stateAt(at) ?? c.state ?? ''),
    at,
    holes: numbers.length,
    ...(numbers.length ? { missing: gaps } : {}),
  });
}
missing.sort((a, b) => a.state.localeCompare(b.state) || a.name.localeCompare(b.name));
const named = missing.filter((m) => m.name);
fs.writeFileSync(
  path.join(outDir, 'maps-missing.json'),
  JSON.stringify({
    v: 1,
    generated: new Date().toISOString(),
    courses: courses.size,
    complete,
    none: named.filter((m) => !m.holes).length,
    partial: named.filter((m) => m.holes).length,
    unnamed: missing.length - named.length,
    list: named,
  }),
);
const csv = (s) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
fs.writeFileSync(
  path.join(outDir, 'maps-missing.csv'),
  [
    'State,Course,Holes mapped,Missing holes,Latitude,Longitude,OpenStreetMap',
    ...named.map((m) =>
      [
        csv(m.state),
        csv(m.name),
        m.holes,
        csv((m.missing ?? []).join(' ')),
        m.at[0],
        m.at[1],
        `https://www.openstreetmap.org/${m.key[0] === 'w' ? 'way' : 'relation'}/${m.key.slice(1)}`,
      ].join(','),
    ),
  ].join('\n'),
);

if (process.env.BG_EXPLAIN) fs.writeFileSync(path.join(outDir, 'explain.json'), JSON.stringify(Object.groupBy(dropped, (d) => d.course ?? 'none')));
fs.writeFileSync(path.join(outDir, '.nojekyll'), '');
// Static pages served alongside the data (e.g. plan.html, which opens shared practice plans).
const staticDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'static');
if (fs.existsSync(staticDir)) fs.cpSync(staticDir, outDir, { recursive: true });
console.log(`read ${lines} features: ${courses.size} courses, ${holeLines.length} holes, ${greens.length} greens, ${tees.length} tee boxes, ${hazardCount} bunkers, ponds and fairways`);
console.log(`hole lines left out: ${dropped.length}`);
console.log(`course check: ${report.passed} passed, ${report.fixed.length} fixed, ${report.unavailable.length} not available (see course-check.csv)`);
console.log(`wrote ${written} course files, ${pinFiles} for courses that are only a pin (of ${pins.length}) and ${holeOnlyFiles} for courses that are only their holes, ${holeCount} holes, to ${outDir}`);
console.log(`${complete} courses fully mapped; ${named.length} named courses without a proper map (${states.length} state outlines)`);
