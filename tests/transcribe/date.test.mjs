// The date written on a journal page, read against the day the page was scanned or backed up.
// Run: node tests/transcribe/date.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
fs.mkdirSync(path.join(here, '.build'), { recursive: true });
fs.writeFileSync(path.join(here, '.build/stub.mjs'), 'export const createClient = () => ({}); export const importVapidKeys = () => {}; export const ApplicationServer = {};\n');
fs.writeFileSync(path.join(here, '.build/transcribe-tick.ts'), fs.readFileSync(path.join(here, '../../supabase/functions/transcribe-tick/index.ts'), 'utf8')
  .replace('"npm:@supabase/supabase-js@2"', '"./stub.mjs"').replace('"jsr:@negrel/webpush"', '"./stub.mjs"'));
globalThis.Deno = { env: { get: () => '' }, serve: () => {} };
const { parseWritten } = await import(pathToFileURL(path.join(here, '.build/transcribe-tick.ts')).href);
let fail = 0, pass = 0;
const eq = (a, b, m) => { if (a === b) pass++; else { fail++; console.log('FAIL ' + m + ': got ' + a + ', wanted ' + b); } };
eq(parseWritten('12/6', '2026-12-06'), '2026-12-06', 'a month and day take the year of the scan');
eq(parseWritten('11/25', '2026-12-06'), '2026-11-25', 'a page backed up some days after it was written keeps its written date');
eq(parseWritten('12/30', '2027-01-02'), '2026-12-30', 'a December page scanned in January belongs to the year before');
eq(parseWritten('Nov 16, 2026', '2026-11-22'), '2026-11-16', 'a full date is taken as written');
eq(parseWritten('12/7', '2026-12-06'), '2026-12-07', 'a page dated the day after its scan is allowed (late at night, time zones)');
eq(parseWritten('1/24', '2026-11-27'), null, 'a date that would fall weeks after the scan is refused: 11/24 misread as 1/24 does not become next January');
eq(parseWritten('1/24/2027', '2026-11-27'), null, 'even with a year, a page cannot be dated after it was scanned');
eq(parseWritten('July 16', '2026-12-06'), null, 'a date far from the scan with no year is still left to the scan date');
eq(parseWritten('', '2026-12-06'), null, 'no date on the page');
console.log(fail ? `${fail} FAILED, ${pass} passed` : `written dates: ${pass} checks passed`);
process.exit(fail ? 1 : 0);
