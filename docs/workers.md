# Workers

Every worker is an edge function under `supabase/functions/<name>/index.ts`,
called by a `pg_cron` job with the `x-cron-secret` header. The cron jobs are not
in the repo because they carry the secret; they are listed with
`select jobname, schedule from cron.job`.

| worker           | schedule        | what it does                                          |
|------------------|-----------------|-------------------------------------------------------|
| transcribe-tick  | */15 min        | Opus vision on new journal photos                      |
| score-tick       | hourly          | happiness / anxiety for unscored entries               |
| photo-tick       | */30 min        | OneDrive photo index and date match                    |
| notion-backup    | every 6 h       | mirrors entries to Notion                              |
| push-tick        | */15 min        | reminders                                              |
| ynab-tick        | every 3 h       | YNAB delta sync → spend and budget                     |
| trip-tick        | every 6 h       | TripIt calendar feed → trips, away days                |
| oura-tick        | 11:00, 17:00 UTC| Oura API → sleep, hrv, rhr, resp, tdev, readiness…     |
| insight-tick     | 12:10 UTC       | nightly observations from `life_digest`                |
| health-flush     | */10 min (SQL)  | merges parked health days into the payload             |
| pen-tick         | :07 and :37     | Moleskine pen pages in OneDrive → queued journal pages |
| goal-tick        | :12 and :42     | journal pages → evidence for the weekly goals          |

`goal-tick` reads each newly transcribed page (the last 30 days, one page per call, with his own
Anthropic key) for his active weekly goals, other than the ones the ring counts. The goals come
from `payload->goals`; each is described to the model by `act.what` (his sentence saying what
counts), else the action's name. What it finds goes to `goal_evidence` with the sentence it rests
on; `goal_pages` records which version of which page was read and for which goals, so a corrected
page or a reworded goal is read again and its earlier findings replaced. A quotation that is not
on the page is thrown away. A finding the page leaves in doubt is stored with `sure = false`: the
app shows it and counts it only if he says so. The app reads its own rows through
`my_goal_evidence()`; nothing is written into the journal or the goals. Raise `READER` in the
function when its instructions change. `{"dry":true,"from","to"}` reports and writes nothing;
`{"goals":[…]}` reads for those goals instead of the saved ones. Tests: `node tests/goal/sift.test.mjs`.

Inbound (no cron): `health-in` (Health Auto Export, token in path — now
superseded by oura-tick), `biz-in` (Libby's firm reports), `pen-in` (Moleskine
pages from Google Drive, token in path), `ask-ben`,
`ms-oauth` and `oura-oauth` (OAuth start/callback/disconnect).

## Oura

Register an app at https://cloud.ouraring.com/oauth/applications with redirect
URI `https://<project>.supabase.co/functions/v1/oura-oauth/callback`, then set
`OURA_CLIENT_ID` and `OURA_CLIENT_SECRET` as function secrets. Connect from
Settings → Oura ring. `oura-tick?days=N` backfills up to 90 days.

## Calendar

`cal-tick` (every 4 h) reads the private iCal feeds in the `CAL_FEEDS` secret —
`[{"name","url","titles":true|false}]` — expands recurring events with ical.js
and stores one row per occurrence in `cal_events` for a 120-day back / 45-day
ahead window. `my_cal_days(from,to)` gives the app per-day counts, meeting
hours, first/last times, and titles only from feeds with `titles:true`. The
reviews read it; `CAL_ME` is the address used to read your own RSVP so declined
events don't count.

## Moleskine pen

The Moleskine app only backs up to Google Drive: a folder `Moleskine Notebooks PDF`,
a subfolder per notebook, and one PDF per written page named `<notebook>_p<page>.pdf`.
LifeOS has no Google login. A private Zapier workflow in his account
("Moleskine pages to LifeOS", source in `docs/zapier/` with the address left out)
starts whenever a new file appears in that folder and talks to `pen-in`:

1. it posts the list of page files (`{"manifest":[{id,name,md5,modified}]}`);
   `pen-in` answers with the ones it wants: inside the notebook's page rule, not
   seen before, and not already promised to another run in the last five minutes;
2. it uploads each wanted page; `pen-in` keeps the PDF in the private `pen-inbox`
   bucket and speeds `pen-tick` up, which draws the page and then deletes the PDF.

`PEN_IN_TOKEN` (a function secret) is the last part of the `pen-in` address. The
address is a credential: it lives in the Zapier workflow and nowhere else.

Each page is drawn as a 1000-pixel JPEG into `journal-photos/<user>/<entry id>.jpg`
and added to the journal as an ordinary queued entry (`src:'pen'`, `psync:true`),
so `transcribe-tick` reads it like a page scanned with the phone. Pages are kept
in `pen_pages`, filed under `book:<notebook>` at their printed page numbers, and
told apart by a signature of what they draw:

- a notebook waits for a page rule, `{"rule":{"file":"book:<notebook>","only":[[1,139]]}}`
  (or `skip`, or neither for every page). Pages outside the rule are never sent,
  stored, drawn or imported; a notebook with no rule is only noted by name;
- a page seen before is skipped; a page written on again replaces its entry (the
  old one is tombstoned, his note is kept);
- an empty page is noted and adds nothing; an entry he deleted is never brought back;
- more than 60 new pages from one notebook wait for `{"approve":"<file id>"}`.
- a notebook renamed in the Moleskine app keeps its Drive files (same ids, new names).
  `pen-in` recognises it by those ids and moves the rule, the pages and the files to
  the new name, so it is not held as a new notebook and nothing is imported twice.
  (On 27 Nov 2026 the notebook was renamed "November 2026"; before this was handled,
  its pages waited unseen until 6 Dec.)
- when the pen misses part of a page, a photo of the page can stand in: leave the page
  out of the rule (page 23 is, so the rule reads `{"only":[[1,22],[24,139]]}`), put the
  cropped photo in `journal-photos/<user>/<new id>.jpg` and add a queued entry with
  `pen_apply` (`src:'photo'`, `psync:true`, the same fields as a pen entry).

`pen_state.live` is the switch (on since 22 Nov 2026). With the scheduler secret,
`pen-tick` takes: `{"status":true}`, `{"peek":"<entry id>"}` (a page's picture),
`{"set":{"live":false}}`, the `rule` and `approve` commands above, and a PDF or
picture as the request body, which is drawn and measured without storing anything.

`pen-tick` can also read OneDrive with the photos' connection: a folder the app
has named after itself, or a top-level `LifeOS Journal` folder for pages saved by
hand (those need no rule). Nothing uses that route today.

On a later backup the app adds a file for each new page and rewrites the file of
a page he continued in place (same Drive file, new contents). Two workflows cover
that, both running the same steps: "Moleskine pages to LifeOS" starts on a new
file anywhere under the backup folder, and "Moleskine pages to LifeOS (changed
pages)" starts on Zapier's "Updated File" trigger for the notebook's own folder
(that trigger does not look into subfolders, so a second notebook needs its own
copy). First seen working unattended on 23 Nov 2026: a new page and a continued
page reached the journal three minutes after the backup.

Checks: `tests/pen` (`npm i && node pen.test.mjs`).

## Models

Model names are withdrawn on a published schedule
(https://platform.claude.com/docs/en/about-claude/model-deprecations), and a withdrawn
name answers 404. Sonnet 4.5 went on 30 Nov 2026 and took Ask Ben, the nightly
observations, mood scoring, the goal reader and every call the phone makes with it,
silently, until 7 Dec. What each part names now:

| Where | Model | Notes |
|---|---|---|
| `transcribe-tick` | `claude-opus-4-5`, then `claude-opus-5-5` | Opus 4.5 is due to go on 22 Jan 2027; on a 404 the next one is used. Tried on a real page: 224 of 225 words the same. |
| `goal-tick`, `score-tick` | `claude-sonnet-5-5` | `output_config.effort: "low"`, generous `max_tokens` |
| `insight-tick` | `claude-sonnet-5-5` | `effort: "medium"`, `max_tokens` 8000 |
| `ask-ben` | `claude-sonnet-4-6` (deep), `claude-haiku-4-5` (quick) | drop-in for 4.5; see below |
| the app (seven calls) | `claude-sonnet-4-6` | set in `tools/next/build.py` |

The 5.5 models think before they answer. That thinking counts against `max_tokens`,
cannot be switched off, and `temperature` is refused. A call with a small `max_tokens`
comes back with a thinking block and no text. So a move to 5.5 means: ask for an
effort, leave room, and treat an empty reply as a failure rather than as "nothing".
`ask-ben`'s tool loop and the phone's calls have not had that pass; they are on 4.6,
which takes the old request unchanged, and will need it before 4.6 is withdrawn.

Trials that write nothing, with the scheduler secret: `goal-tick`
`{"dry":true,"from","to","model","max_tokens","extra"}` reports what came back;
`transcribe-tick` `{"trial":{"entry":"<id>","use":{…}}}` reads a page again with
another model and counts the words shared with the stored reading.
A page's written date is never taken to be later than the day after it was scanned
(`parseWritten`), so a misread "11/24" cannot land in next January.
