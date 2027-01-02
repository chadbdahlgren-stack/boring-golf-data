// Runs build.mjs on the Pinehurst fixture and checks the output. Run: node test/test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pathYards = (pts) =>
  pts.slice(1).reduce((s, p, i) => {
    const [a, b] = [pts[i], p];
    const k = Math.cos((a[0] * Math.PI) / 180);
    return s + 111195 * Math.hypot(b[0] - a[0], (b[1] - a[1]) * k);
  }, 0) * 1.0936133;
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-course-data-'));
console.log(execFileSync(process.execPath, [path.join(here, '..', 'build.mjs'), path.join(here, 'pinehurst.geojsonseq'), out]).toString());

const index = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'));
assert.ok(index.courses >= 2, 'several courses');

// Pinehurst No. 4 (way 845405482) should have all 18 holes, numbered 1-18, each with a green.
const no4 = JSON.parse(fs.readFileSync(path.join(out, 'c', 'w845405482.json'), 'utf8'));
assert.equal(no4.holes.length, 18);
assert.deepEqual(no4.holes.map((h) => h.n), Array.from({ length: 18 }, (_, i) => i + 1));
for (const h of no4.holes) {
  assert.ok(h.path.length >= 2 && h.green.length === 2);
  // Holes with no par in OpenStreetMap get one from their length (a scorecard still wins in the app).
  assert.ok(h.par >= 3 && h.par <= 6, `hole ${h.n} par ${h.par}`);
}
// As of the fixture, OpenStreetMap has pars for 11 of No. 4's holes.
assert.ok(no4.holes.filter((h) => h.par).length >= 10, 'pars that are mapped come through');
assert.ok(no4.holes.filter((h) => h.outline).length >= 16, 'most holes snap to a green outline');

// No course's holes should be duplicated into a neighbour's file.
for (const f of fs.readdirSync(path.join(out, 'c'))) {
  const c = JSON.parse(fs.readFileSync(path.join(out, 'c', f), 'utf8'));
  assert.ok((c.holes ?? []).length <= 36);
}
// Courses without a proper map are listed; fully mapped ones (No. 4) aren't.
const gaps = JSON.parse(fs.readFileSync(path.join(out, 'maps-missing.json'), 'utf8'));
assert.equal(gaps.complete + gaps.none + gaps.partial + gaps.unnamed, gaps.courses);
assert.ok(!gaps.list.some((c) => c.key === 'w845405482'), 'No. 4 is fully mapped');
const no9 = gaps.list.find((c) => c.key === 'r6388053');
assert.equal(no9?.holes, 0, 'Course No. 9 has no holes in the fixture');
const no7 = gaps.list.find((c) => c.key === 'w286194275');
assert.ok(no7 && no7.holes > 0 && no7.missing.length > 0, 'a partly mapped course lists its missing holes');
assert.ok(fs.readFileSync(path.join(out, 'maps-missing.csv'), 'utf8').startsWith('State,Course,'));
// The course check: No. 4 passes (its missing pars filled in), partly mapped courses are
// published with the holes they have, and the report adds up.
const check = JSON.parse(fs.readFileSync(path.join(out, 'course-check.json'), 'utf8'));
assert.equal(check.checked, check.passed + check.fixed + check.unavailable);
const no4Fixes = check.fixedCourses.find((c) => c.key === 'w845405482');
assert.ok(no4Fixes?.fixes.some((f) => /hole 6: no par → par 3/.test(f)), 'No. 4 hole 6 gets par 3 from its length');
assert.ok(!no4Fixes.fixes.some((f) => /turned around/.test(f)), 'no No. 4 hole is turned around');
const no7File = JSON.parse(fs.readFileSync(path.join(out, 'c', 'w286194275.json'), 'utf8'));
assert.ok(!no7File.unavailable && no7File.holes.length > 0, 'a partly mapped course is published with its mapped holes');
assert.ok(!no7File.holes.some((h) => h.n === 8 || h.n === 15), 'its missing holes stay missing');
assert.ok(fs.readFileSync(path.join(out, 'course-check.csv'), 'utf8').startsWith('Result,Course,What,OpenStreetMap'));
// "Pinehurst" (relation 13969631) holds No. 5's holes ("17 - #5") and another course's plain
// numbers. It used to get the first line for each number, a mix of the two; now one course's.
{
  const file = JSON.parse(fs.readFileSync(path.join(out, 'c', 'r13969631.json'), 'utf8'));
  assert.deepEqual(file.holes.map((h) => h.n), [1, 2, 3, 4, 5, 12, 13, 14, 15, 16, 17, 18], 'the plain-numbered holes only');
  const fixed = check.fixedCourses.find((c) => c.key === 'r13969631');
  assert.ok(fixed?.fixes.includes('left out another course\'s holes (marked "5")'), 'the report says No. 5\'s were left out');
  // Courses whose holes all carry one mark (No. 2's "N - #2") keep every hole.
  const no2 = JSON.parse(fs.readFileSync(path.join(out, 'c', 'w1358696570.json'), 'utf8'));
  assert.equal(no2.holes.length, 18);
}
// Bunkers, water and fairways: a bunker, a pond and a fairway drawn beside No. 4's 1st hole are
// filed under No. 4 and reach that hole in the app; a big lake (2 km across) is left out.
{
  const h1 = no4.holes.find((h) => h.n === 1);
  // Along the hole's first leg (it doglegs), tee to the corner.
  const [a, b] = [h1.path[0], h1.path[1]];
  const at = (t, side) => [a[0] + (b[0] - a[0]) * t + side, a[1] + (b[1] - a[1]) * t];
  const square = ([la, lo], d) => [[lo - d, la - d], [lo + d, la - d], [lo + d, la + d], [lo - d, la + d], [lo - d, la - d]];
  const feature = (id, tags, ring) =>
    '\x1e' + JSON.stringify({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { '@type': 'way', '@id': id, ...tags } });
  const extra = [
    feature(9000001, { golf: 'bunker' }, square(at(0.7, 0.0002), 0.00008)),
    feature(9000002, { natural: 'water' }, square(at(0.5, -0.0003), 0.0001)),
    feature(9000003, { golf: 'fairway' }, square(at(0.6, 0), 0.0006)),
    feature(9000004, { natural: 'water' }, square(at(0.5, 0), 0.01)),
  ];
  const input = path.join(out, 'with-hazards.geojsonseq');
  fs.writeFileSync(input, fs.readFileSync(path.join(here, 'pinehurst.geojsonseq'), 'utf8') + extra.join('\n') + '\n');
  const out2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-course-data-hz-'));
  execFileSync(process.execPath, [path.join(here, '..', 'build.mjs'), input, out2]);
  const file = JSON.parse(fs.readFileSync(path.join(out2, 'c', 'w845405482.json'), 'utf8'));
  assert.equal(file.hz?.b?.length, 1, 'the bunker is in the file');
  assert.equal(file.hz?.w?.length, 1, 'the pond is, the big lake is not');
  assert.equal(file.hz?.f?.length, 1, 'the fairway is');
  const { createRequire } = await import('node:module');
  const { parseCourseFile } = createRequire(import.meta.url)('../appcheck/courseData.js');
  const hole1 = parseCourseFile(file).find((h) => h.number === 1);
  assert.deepEqual(hole1.geo.hazards.map((h) => h.kind).sort(), ['bunker', 'water'], 'hole 1 gets the bunker and the pond');
  assert.equal(hole1.geo.fairways.length, 1, 'and its fairway');
}
// Pebble Beach (relation 3741806): the 8th plays over the cliffs, so its middle is outside the
// course's outline. It still belongs to the course, and all 18 pass the app's check.
{
  const out3 = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-course-data-pb-'));
  execFileSync(process.execPath, [path.join(here, '..', 'build.mjs'), path.join(here, 'pebble.geojsonseq'), out3]);
  const file = JSON.parse(fs.readFileSync(path.join(out3, 'c', 'r3741806.json'), 'utf8'));
  assert.ok(!file.unavailable, 'Pebble Beach is available');
  assert.deepEqual(file.holes.map((h) => h.n), Array.from({ length: 18 }, (_, i) => i + 1), 'all 18 holes, the 8th too');
}
// From the course sweep (sweep/), 2026-12-28. A course file for each, built alone.
const built = (fixture) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-course-data-sw-'));
  execFileSync(process.execPath, [path.join(here, '..', 'build.mjs'), path.resolve(here, fixture), dir]);
  return (key) => {
    const f = path.join(dir, 'c', `${key}.json`);
    if (key === 'search') return JSON.parse(fs.readFileSync(path.join(dir, 'search.json'), 'utf8'));
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : undefined;
  };
};
const pars = (file) => file.holes.map((h) => h.par).join('');
// Bethpage Black is only a pin, on the one outline that holds all five Bethpage courses
// ("Black - 7", "Red - 7"...). The pin gets the Black's 18 holes: par 71, as on its card.
{
  const black = built('bethpage.geojsonseq')('n2854158382');
  assert.ok(black, 'the pin gets a course file');
  assert.equal(black.holes.length, 18);
  assert.equal(pars(black), '443544534444534434', "the Black's pars");
}
// Bandon Dunes is only a pin, and its holes have no outline round them, beside Pacific Dunes'
// and Bandon Preserve's. The pin gets the 18 named "Bandon Dunes Hole N": par 72, as on its card.
{
  const dunes = built('bandon.geojsonseq')('n3668057526');
  assert.ok(dunes, 'the pin gets a course file');
  assert.equal(dunes.holes.length, 18);
  assert.equal(pars(dunes), '435443445443543445', "Bandon Dunes' pars, not Pacific Dunes'");
}
// Pacific Dunes is only its holes ("Pacific Dunes Hole 7"): no outline, no pin, nothing on the
// map to search for. The build makes it a course from the holes' names and lists it in
// search.json. (The fixture has no line for hole 14; the card's 3-3-5-4 round the turn shows
// these are Pacific Dunes' holes, not the neighbours'.)
{
  const bandon = built('bandon.geojsonseq');
  const { courses } = bandon('search');
  assert.deepEqual(courses.map((c) => c.n), ['Pacific Dunes'], 'only Pacific Dunes is a course found by its holes');
  const pacific = bandon(courses[0].k);
  assert.ok(pacific?.loose, 'its file says the holes are on no outline');
  assert.equal(pacific.holes.length, 17);
  assert.equal(pars(pacific), '44543444433545435', "Pacific Dunes' pars, without 14");
  assert.ok(Math.abs(courses[0].at[0] - 43.199) < 0.01 && Math.abs(courses[0].at[1] + 124.393) < 0.01, 'listed where it is');
  // Bandon Dunes' holes went to its pin; they aren't made into a second course.
  assert.ok(!courses.some((c) => /bandon/i.test(c.n)));
}
// When the map has an outline of that name close by with no holes of its own (the holes were
// drawn just outside it), the holes go to that outline's file, so its search result opens with
// them. Here a made-up "Pacific Dunes Golf Course" outline is drawn 1 km east of the holes.
{
  const fixture = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bg-fixture-')), 'pacific.geojsonseq');
  const [lat, lon] = [43.2, -124.38];
  const d = 0.001;
  const square = [[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]];
  const outline = { type: 'Feature', geometry: { type: 'Polygon', coordinates: [square] }, properties: { '@type': 'way', '@id': 999, leisure: 'golf_course', name: 'Pacific Dunes Golf Course' } };
  fs.writeFileSync(fixture, fs.readFileSync(path.join(here, 'bandon.geojsonseq'), 'utf8').trimEnd() + '\n' + JSON.stringify(outline) + '\n');
  const out = built(fixture);
  const { courses } = out('search');
  assert.deepEqual(courses.map((c) => [c.k, c.n]), [['w999', 'Pacific Dunes Golf Course']]);
  assert.equal(out('w999').holes.length, 17, 'the outline gets the holes');
}
// Augusta National's outline also holds the Par 3 course, numbered 1-9 like the big course's
// front nine, and here its lines come first. The front nine is still the big course's: the
// holes a golfer walks to from the 18th green and on round.
{
  const augusta = built('augusta.geojsonseq')('w871993734');
  assert.equal(augusta.holes.length, 18);
  assert.equal(pars(augusta), '454343454443545344', "the big course's pars");
  assert.ok(augusta.holes.filter((h) => h.n <= 9).every((h) => pathYards(h.path) > 150), 'no 100-yard Par 3 course holes');
}
// Mink Meadows is a nine played twice, mapped with one line for each pair of holes ("1; 10",
// "9; 18"), except 13 and 15, which have back-nine tees of their own. All 18 get a map (only 11
// did when "1; 10" was read as hole 1 alone), 13 and 15 from their own lines.
{
  const mink = built('mink.geojsonseq')('r64376');
  assert.deepEqual(mink.holes.map((h) => h.n), Array.from({ length: 18 }, (_, i) => i + 1));
  const at = (n) => mink.holes.find((h) => h.n === n);
  assert.deepEqual(at(10).path, at(1).path, 'hole 10 plays hole 1');
  assert.notDeepEqual(at(13).path, at(4).path, "13 has its own tees");
  assert.notDeepEqual(at(15).path, at(6).path, "15 has its own tees");
}
// Streamsong (from the sweep, 2026-12-30): the "Red and Blue Courses" outline holds Red's holes
// (plain numbers, 14-18 named "Streamsong Red") and Blue's 18, all named "Streamsong Blue".
// The outline keeps Red's; Blue's become a course of their own, listed in search.json.
{
  const ss = built('streamsong.geojsonseq');
  const red = ss('w1351613365');
  assert.equal(pars(red), '454443534444535345', "the outline keeps Red's holes, par 72 as on its card");
  const { courses } = ss('search');
  assert.deepEqual(courses.map((c) => c.n), ['Streamsong Blue']);
  const blue = ss(courses[0].k);
  assert.ok(blue?.loose && blue.name === 'Streamsong Blue');
  assert.deepEqual(blue.holes.map((h) => h.n), Array.from({ length: 18 }, (_, i) => i + 1));
  assert.equal(pars(blue), '454434345344454354', "Blue's pars, par 72 as on its card");
  const redGreens = new Set(red.holes.map((h) => h.green.join()));
  assert.ok(!blue.holes.some((h) => redGreens.has(h.green.join())), "no Red green in Blue's holes");
}
// A nine whose name says nothing of the club ("Lakes", inside "Foxfire Golf Club") is listed
// under the club's name too. Made from Streamsong: Blue's holes renamed "Lakes".
{
  const fixture = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bg-fixture-')), 'lakes.geojsonseq');
  fs.writeFileSync(fixture, fs.readFileSync(path.join(here, 'streamsong.geojsonseq'), 'utf8').replaceAll('"name":"Streamsong Blue"', '"name":"Lakes"'));
  const { courses } = built(fixture)('search');
  assert.deepEqual(courses.map((c) => c.n), ['Streamsong Resort - Red and Blue Courses Lakes']);
}
// Several courses in one outline, numbered the same (from the sweep, 2026-12-31). Each comes
// through as a course of its own, the holes a golfer walks round together, never a mix.
const ids = (c) => c.holes.map((h) => h.path[0].join());
// A course a golfer walks round: no green more than 400 m from the next hole's tee.
const metres = (a, b) => 111195 * Math.hypot(b[0] - a[0], (b[1] - a[1]) * Math.cos((a[0] * Math.PI) / 180));
const walked = (c) => c.holes.every((h, i) => i === 0 || metres(c.holes[i - 1].green, h.path[0]) < 400);
// Pelham Bay and Split Rock: one outline, two 18s numbered 1-18. The outline's holes were 1-15 of
// one course and 16-18 of the other; now they're one course's, and the other is listed too.
{
  const pb = built('pelham.geojsonseq');
  const main = pb('r7121399');
  assert.equal(main.holes.length, 18);
  assert.ok(walked(main), "one course's holes, none of the other's");
  const { courses } = pb('search');
  // Both 18s named for where they lie, the outline's own under its own key.
  assert.deepEqual(courses.map((c) => [c.k, c.n]), [
    ['r7121399', 'Pelham Bay & Split Rock Golf Course, north-west 18'],
    ['w1070106176', 'Pelham Bay & Split Rock Golf Course, south-east 18'],
  ]);
  assert.equal(main.name, 'Pelham Bay & Split Rock Golf Course', "the course file keeps the outline's name");
  const other = pb('w1070106176');
  assert.ok(other.loose && other.holes.length === 18);
  assert.equal(pars(other), '453453435443544344', 'the other 18, par 71');
  assert.ok(walked(other));
  const mainTees = new Set(ids(main));
  assert.ok(!ids(other).some((t) => mainTees.has(t)), 'no hole in both');
}
// Medinah: three 18s numbered 1-18 in one outline. The outline keeps one; the other two are
// courses of their own, named for where they lie.
{
  const md = built('medinah.geojsonseq');
  const main = md('w143789356');
  assert.equal(main.holes.length, 18);
  const { courses } = md('search');
  assert.deepEqual(courses.map((c) => c.n), ['Medinah Country Club, north-east 18', 'Medinah Country Club, north-west 18', 'Medinah Country Club, south 18']);
  assert.equal(courses.find((c) => c.n.endsWith('south 18')).k, 'w143789356', "the outline's own 18");
  const all = [main, ...courses.filter((c) => c.k !== 'w143789356').map((c) => md(c.k))];
  for (const c of all) assert.deepEqual(c.holes.map((h) => h.n), Array.from({ length: 18 }, (_, i) => i + 1), c.name);
  const tees = all.flatMap(ids);
  assert.equal(new Set(tees).size, 54, 'all 54 holes, each in one course');
  for (const c of all) assert.ok(walked(c), `${c.name}: the holes a golfer walks`);
}
// Forest Park: Probstein's outline holds three nines, two numbered 1-9 and one "1H"-"9H". The
// outline keeps one nine; the other two are listed.
{
  const fp = built('forestpark.geojsonseq');
  assert.equal(fp('r18343759').holes.length, 9);
  const { courses } = fp('search');
  assert.deepEqual(courses.map((c) => [c.k, c.n]), [
    [courses[0].k, 'Norman K. Probstein Golf Course, east nine'],
    [courses[1].k, 'Norman K. Probstein Golf Course, north nine'],
    ['r18343759', 'Norman K. Probstein Golf Course, south-west nine'],
  ]);
  for (const c of courses) assert.equal(fp(c.k).holes.length, 9);
}
// Bethpage: holes marked with their course ("Red - 7") are listed by that name; Black's went to
// the Bethpage Black pin and aren't listed twice.
{
  const { courses } = built('bethpage.geojsonseq')('search');
  assert.ok(!courses.some((c) => /black/i.test(c.n)), 'Black only once, as its pin');
  assert.ok(courses.some((c) => c.n === 'Bethpage State Park Golf Courses Red'));
}
// Rock Manor: the outline stops short of holes 11 to 14, the 10th has no number and the 14th is
// drawn as a second "13". The holes outside come in (they join up with the course's own), and
// the two odd lines take the numbers missing where a golfer walks.
{
  const rm = built('rockmanor.geojsonseq')('w108680140');
  assert.deepEqual(rm.holes.map((h) => h.n), Array.from({ length: 18 }, (_, i) => i + 1));
  assert.ok(walked(rm), 'in the order a golfer walks');
  assert.equal(pars(rm), '453534443543444345', 'par 71');
}
// Seneca: a short nine of par 3s, numbered 1-9, inside the 18's outline. Listed as the par-3 nine.
{
  const sn = built('seneca.geojsonseq');
  assert.equal(sn('w59714994').holes.length, 18);
  const { courses } = sn('search');
  assert.deepEqual(courses.map((c) => c.n), ['Seneca Golf Course, par-3 nine', 'Seneca Golf Course, west 18']);
  const short = sn(courses[0].k);
  assert.equal(pars(short), '333333333');
}
console.log('course-data checks passed');
