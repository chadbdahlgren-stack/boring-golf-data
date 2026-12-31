// The day's course sweep: fetches each course (sweep/fetch.mjs), checks it (sweep/check.mjs)
// and writes report.md plus each course's map file into the output folder.
//
//   node sweep/run.mjs <output folder>
//
// Courses: the lines of sweep/today.txt, or when it has none, the next 5 lines of
// sweep/courses.txt, moving on 5 a day so every course comes round in turn.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = process.argv[2] ?? 'sweep-out';
fs.mkdirSync(outDir, { recursive: true });
const list = (f) =>
  fs.existsSync(path.join(here, f))
    ? fs.readFileSync(path.join(here, f), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    : [];
let courses = list('today.txt');
if (!courses.length) {
  const all = list('courses.txt');
  const day = Math.floor(Date.now() / 86_400_000);
  courses = Array.from({ length: Math.min(5, all.length) }, (_, i) => all[(day * 5 + i) % all.length]);
}
const report = [`## Course sweep, ${new Date().toISOString().slice(0, 10)}`, ''];
for (const [i, q] of courses.entries()) {
  const file = path.join(outDir, `${String(i + 1).padStart(2, '0')}-${q.replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 60)}.geojsonseq`);
  try {
    const got = execFileSync(process.execPath, [path.join(here, 'fetch.mjs'), q, file]).toString();
    const key = got.match(/^KEY (\w+)$/m)?.[1];
    const rank = [got.match(/^Search: .*$/m)?.[0], got.match(/^The search shows: .*$/m)?.[0], got.match(/^PLACES .*$/m)?.[0]].filter(Boolean).join(' ');
    const pin = got.match(/^PIN (\S+)$/m)?.[1] ?? '';
    report.push(execFileSync(process.execPath, [path.join(here, 'check.mjs'), file, key, q, pin]).toString().trim(), `(typed: ${q}. ${rank})`, '');
  } catch (e) {
    const said = `${e.stdout ?? ''}`.trim() || `${e.message}`.split('\n')[0];
    report.push(`### ${q}`, said.startsWith('NOT FOUND') ? said : `Couldn't check it: ${said}`, 'RESULT gaps', '');
  }
  // Nominatim asks for at most one search a second; Overpass is shared.
  await new Promise((r) => setTimeout(r, 3000));
}
fs.writeFileSync(path.join(outDir, 'report.md'), report.join('\n'));
console.log(report.join('\n'));
