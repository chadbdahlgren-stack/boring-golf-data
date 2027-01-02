// Prints each map file from a sweep, gzipped and base64-encoded between FIXTURE lines, so it can
// be copied out of the run's log into test/ (the run's download needs a browser session).
//
//   node sweep/dump.mjs <sweep output folder>       to print
//   node sweep/dump.mjs --read <log file> <folder>  to turn a saved log back into files
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

if (process.argv[2] === '--read') {
  const [, , , log, dir] = process.argv;
  fs.mkdirSync(dir, { recursive: true });
  const text = fs.readFileSync(log, 'utf8');
  for (const m of text.matchAll(/FIXTURE (\S+) (\S+)/g)) {
    fs.writeFileSync(path.join(dir, m[1]), zlib.gunzipSync(Buffer.from(m[2], 'base64')));
    console.log(`wrote ${m[1]}`);
  }
} else {
  const dir = process.argv[2];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.geojsonseq'))) {
    console.log(`FIXTURE ${f} ${zlib.gzipSync(fs.readFileSync(path.join(dir, f)), { level: 9 }).toString('base64')}`);
  }
}
