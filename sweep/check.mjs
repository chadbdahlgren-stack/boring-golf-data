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

const [, , input, key, label] = process.argv;
if (!input || !key) {
  console.error('usage: node sweep/check.mjs <course.geojsonseq> <course key> ["Course name"]');
  process.exit(1);
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { holeRef } = createRequire(import.meta.url)('../appcheck/holeRefs.js');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-sweep-'));
execFileSync(process.execPath, [path.join(root, 'build.mjs'), input, out], { env: { ...process.env, BG_EXPLAIN: '1' } });

const read = (f) => JSON.parse(fs.readFileSync(path.join(out, f), 'utf8'));
const check = read('course-check.json');
const explain = read('explain.json');
const fileAt = path.join(out, 'c', `${key}.json`);
const file = fs.existsSync(fileAt) ? JSON.parse(fs.readFileSync(fileAt, 'utf8')) : undefined;
const name = file?.name || label || key;
const lines = [];
const say = (s = '') => lines.push(s);

say(`### ${name} (${key}, https://www.openstreetmap.org/${key[0] === 'w' ? 'way' : 'relation'}/${key.slice(1)})`);
const left = explain[key] ?? [];
// Hole lines on no course at all, near this one (they may be this course's).
const loose = explain.none ?? [];
let gaps = false;
if (!file) {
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
