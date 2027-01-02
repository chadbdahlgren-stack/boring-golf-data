// Checks one course the way the weekly build and the app would, and says hole by hole what a
// golfer gets: a map, or no map and why.
//
//   node sweep/check.mjs <course.geojsonseq> <course key, e.g. w123456> ["Course name"]
//
// Works offline on a file from sweep/fetch.mjs (or a fixture in test/). Prints a short Markdown
// report; ends with "RESULT ok" when every hole has a map, else "RESULT gaps".
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , input, keyArg, label, pinArg] = process.argv;
let key = keyArg;
if (!input || !key) {
  console.error('usage: node sweep/check.mjs <course.geojsonseq> <course key> ["Course name"]');
  process.exit(1);
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { holeRef } = createRequire(import.meta.url)('../appcheck/holeRefs.js');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-sweep-'));
execFileSync(process.execPath, [path.join(root, 'build.mjs'), input, out], { env: { ...process.env, BG_EXPLAIN: '1' } });

const read = (f) => JSON.parse(fs.readFileSync(path.join(out, f), 'utf8'));
// A course not on the map as a course (sweep/fetch.mjs fetched its town): the app finds it in
// search.json, from its holes' names, with the app's own matching.
let foundBy = '';
if (key === 'search') {
  const { indexMatches } = createRequire(import.meta.url)('../appcheck/courseIndex.js');
  const typed = (label ?? '').split('|')[0].trim();
  const hit = read('search.json').courses.find((c) => indexMatches(c.n, typed));
  if (!hit) {
    console.log(`### ${typed}\nNOT FOUND: not on the map as a course, and no holes named for it around ${(label ?? '').split('|')[1]?.trim() ?? 'its town'}. The app opens it as a scorecard.\nRESULT gaps`);
    process.exit(0);
  }
  key = hit.k;
  foundBy = `Not on the map as a course; found by its holes' names ("${hit.n}"), as the app's search finds it in search.json.`;
}
const check = read('course-check.json');
const explain = read('explain.json');
const fileAt = path.join(out, 'c', `${key}.json`);
const file = fs.existsSync(fileAt) ? JSON.parse(fs.readFileSync(fileAt, 'utf8')) : undefined;
const name = file?.name || label || key;
const lines = [];
const say = (s = '') => lines.push(s);

say(`### ${name} (${key}, https://www.openstreetmap.org/${{ w: 'way', r: 'relation', n: 'node' }[key[0]]}/${key.slice(1)})`);
if (foundBy) say(foundBy);
const left = explain[key] ?? [];
// Hole lines on no course at all, near this one (they may be this course's).
const loose = explain.none ?? [];
let gaps = false;
if (key[0] === 'n') {
  // Only a pin: the file the build made for it, if any, and the course outlines around it.
  const pin = pinArg.split(',').map(Number);
  const own = check.pinCourses?.find((c) => c.key === key);
  if (file && own) {
    const want = file.holes.some((h) => h.n > 9) ? 18 : 9;
    const missing = Array.from({ length: want }, (_, i) => i + 1).filter((n) => !file.holes.some((h) => h.n === n));
    gaps = missing.length > 0;
    say(`Only a pin on the map, at ${pin.join(',')}. Its holes come from ${own.from === 'hole lines on no course' ? 'the hole lines around it' : `the outline it's on (${own.from})`}: ${file.holes.length} holes${missing.length ? `; no map for ${missing.join(', ')}` : ', all there'}.`);
    if (own.fixes?.length) say(`Fixed by the build: ${own.fixes.join('; ')}.`);
    say('Outlines around it:');
  } else {
    gaps = true;
    say(`Only a pin on the map (no outline), at ${pin.join(',')}, and the build found no holes of its own around it: the app opens it with no hole maps. Outlines around it:`);
  }
  const raw = fs.readFileSync(input, 'utf8').split('\n').map((l) => l.replace(/^\x1e/, '').trim()).filter(Boolean).map((l) => JSON.parse(l));
  const R = 6371008.8;
  const m = (a, b) => R * Math.hypot(((b[0] - a[0]) * Math.PI) / 180, (((b[1] - a[1]) * Math.PI) / 180) * Math.cos((a[0] * Math.PI) / 180));
  const inRing = (p, ring) => {
    let ins = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = [ring[i], ring[j]];
      if (a[0] > p[0] !== b[0] > p[0] && p[1] < ((b[1] - a[1]) * (p[0] - a[0])) / (b[0] - a[0]) + a[1]) ins = !ins;
    }
    return ins;
  };
  const outlines = raw
    .filter((f) => f.properties.leisure === 'golf_course' && /Polygon/.test(f.geometry.type))
    .map((f) => {
      const rings = (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates).map((p) => p[0].map(([lo, la]) => [la, lo]));
      const k = `${f.properties['@type'][0]}${f.properties['@id']}`;
      const near = Math.min(...rings.flat().map((p) => m(pin, p)));
      return { k, name: f.properties.name ?? '(no name)', on: rings.some((r) => inRing(pin, r)), near };
    })
    .sort((a, b) => b.on - a.on || a.near - b.near);
  for (const o of outlines.slice(0, 8)) {
    const f = fs.existsSync(path.join(out, 'c', `${o.k}.json`)) ? JSON.parse(fs.readFileSync(path.join(out, 'c', `${o.k}.json`), 'utf8')) : undefined;
    const holes = f?.holes?.map((h) => h.n) ?? [];
    say(`- ${o.k} "${o.name}": ${o.on ? 'the pin is on it' : `${Math.round(o.near)} m away`}; ${f?.unavailable ? 'not available' : `${holes.length} holes`}${(explain[o.k] ?? []).length ? `, ${explain[o.k].length} lines left out` : ''}`);
  }
  if (!outlines.length) say('- none');
} else if (!file) {
  gaps = true;
  say('No course file: OpenStreetMap has no hole lines on this course.');
} else if (file.unavailable) {
  gaps = true;
  say(`Not available: ${file.problems.join('; ')}`);
} else {
  const have = new Set(file.holes.map((h) => h.n));
  const want = file.holes.some((h) => h.n > 9) ? 18 : 9;
  const missing = Array.from({ length: want }, (_, i) => i + 1).filter((n) => !have.has(n));
  say(`${file.holes.length} holes mapped (${want}-hole course)${missing.length ? `; no map for ${missing.join(', ')}` : ', all there'}.`);
  const fixes = check.fixedCourses.find((c) => c.key === key)?.fixes ?? [];
  if (fixes.length) say(`Fixed by the build: ${fixes.join('; ')}.`);
  for (const n of missing) {
    gaps = true;
    const why = left.filter((d) => holeRef(d)?.n === n);
    say(
      why.length
        ? `- Hole ${n}: drawn but left out: ${why.map((d) => `${d.id} ${d.why}`).join('; ')}`
        : `- Hole ${n}: not drawn in OpenStreetMap (no hole line for it here)`,
    );
  }
}
if (left.length) {
  say(`Hole lines on this course the build left out (${left.length}):`);
  for (const d of left) say(`- ${d.id} ref ${d.ref ?? '-'}${d.name ? ` "${d.name}"` : ''}: ${d.why}`);
}
if (loose.length) {
  say(`Hole lines nearby on no course outline (${loose.length}):`);
  for (const d of loose) say(`- ${d.id} ref ${d.ref ?? '-'} at ${d.at.join(',')}: ${d.why}`);
}
say(`RESULT ${gaps ? 'gaps' : 'ok'}`);
console.log(lines.join('\n'));
