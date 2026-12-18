# Threadbear Archive: every word of every thread, searchable from any computer

Plan written 18 Dec 2026 (thread c9504ec5). No code yet. It replaces the
search parts of docs/convex-archive-plan.md (11 Dec), and it changes that
plan's "Agent Archive stays an add-on" decision: Mike asked on 16 Dec for
what Agent Archive does to be built into Threadbear instead, like
PlugBear and BrowserBear. "Threadbear Archive" is his working name (see
"Still to decide").

Agent Archive is his private program: a sync on each computer sends every
agent session to a server on Bruce over Tailscale, which indexes it and
gives agents search tools. His agents made 2,888 lookups in it in seven
weeks. Nobody else can have it without a private network, an always-on
machine and a second program.

## What it has to do

Mostly in Mike's words, 16 to 18 Dec:

1. "Have everybody have the same power as Agent Archive": any user, as a
   switch they turn on, including someone with one laptop and nothing
   always on.
2. Threadbear is "one unified excellent tool": nothing else to install
   or run.
3. As much as possible "in one centralized place in Convex", the user's
   own deployment.
4. "Agents on different runners can search the archive", when the
   computer that ran a thread is asleep too.
5. The hard rule: "it might be okay that me searching for it... I can't
   find it, but it's not acceptable if the agent can't find it
   reliably." That covers tool output (commands, paths, error text,
   names), which is where a third of what agents went on to open was
   found.
6. "We shouldn't have another computer copying everything down ever
   really." The phone pulls a thread only when it's opened.
7. Cheap. He asked about upload, serving, database I/O and bandwidth
   costs himself.

Out of scope, his call: search by meaning (embeddings), sessions run
outside Threadbear, and a store other than Convex's files (18 Dec, once
he saw Convex's Starter plan is pay as you go: "don't worry about making
it swappable").

## The idea

Each runner uploads two kinds of file to Convex file storage as its
threads run: the scrubbed text of what happened, and a small search index
of that text. A search runs inside Convex: it reads only the parts of the
index files that belong to the words asked for, ranks the matches, and
returns the best ones with a snippet. No computer downloads the index or
the text whole, and none has to be awake.

```text
  runner A (laptop)          runner B (server)        runner C (cloud)
     |  each upload: scrub, then                         |
     |  text file + index file                           |
     v                           v                       v
  +------------------------------------------------------------------+
  |  the user's Convex deployment                                    |
  |  files: text (one compressed block per event)                    |
  |         index segments (words -> which events, how often)        |
  |  rows:  which files exist, how far each thread is uploaded,      |
  |         what was deleted, who may search, how much was fetched   |
  |  search action: reads the pieces it needs, ranks, answers        |
  +------------------------------------------------------------------+
     ^ one call: "search every thread for these words"
     |
  an agent on any runner the owner has allowed (later: phone, website)
```

Each runner also keeps an ordinary SQLite index of its own threads on
its own disk, which is all a one-computer user needs and is the first
stage.

## What was measured

On the M5's own threads: 52 days, 4,505 threads, 1.37 million events,
2.05 GB of event text. 1,694 real searches agents made in Agent Archive
were replayed against each design. "Opened" is 79 threads agents went on
to open after searching. "Agrees" is 491 searches where Agent Archive's
top result was a thread on this Mac.

| Design | Opened, in top 10 | In top 20 | Agrees, top 10 |
|---|---|---|---|
| SQLite full-text index on the computer (word positions, BM25) | 87% | 95% | 82% |
| This plan's index (which events hold a word and how often, no positions) | 87% | 95% | 82% |
| The same, leaning a little to recent threads | 92% | 95% | 83% |
| The same without the counts | 90% | 91% | 79% |
| Convex's own text search, one row an event, 90 days / 14 days | 87% / 84% | 90% / 85% | 74% / 68% |
| Convex's own text search, one row a turn | 62 to 68% | 67 to 73% | 53 to 57% |
| An index of commands, paths, error lines and names only | 86% | 89% | 75% |
| This plan's index, one entry a turn | 58% | 65% | 55% |
| A plain list of each thread's words, or each turn's | 63 to 71% | 77 to 80% | 53 to 54% |

- Where the answer was only in tool output (144 searches): the full
  index 74%, this plan's with the recency lean 74%, Convex's own search
  62%, the names-only index 60%.
- Agents search more than once: of 69 opened threads, 64 were in the top
  ten of at least one of the searches made before the open.
- Fetching the text of the top 50 to 1,000 hits to rank them again added
  1 to 3 points for 1 to 22 MB a search. Not worth it.
- One search against all 52 days reads a median of 600 KB of index, 3.9
  MB at the 95th percentile and 7.2 MB at worst. Leaving out words that
  are in more than one event in ten, when the query has rarer ones, makes
  that 273 KB and 841 KB for 1 to 2 points. Keeping only the newest
  20,000 entries of each word is cheaper still but loses 15 points on
  threads 7 to 30 days old.
- Sizes, as a share of the event text: the text gzipped 26.5%, this
  plan's index about 12.5%, SQLite's index with positions 28.8%.
- Tool results over 64 KB are cut in `events.ndjson` and kept whole in
  the thread's `blobs/` (280 MB on the M5). Indexing them changed no
  result, and adds 7.5% to the stored text.

What the test can't say: the right answers come from what Agent Archive
itself surfaced, so a design can match it here and never beat it. 79
opened threads is a small sample (one is 1.3 points). No target was older
than 30 days. This plan's index was simulated from SQLite's own figures,
not built as files and served. The harness and both reports are on the
M5 in `~/.cache/tb-archive-eval` (`report.txt`, `report2.txt`).

## How the design was chosen

Neon, Opus and Astra were each asked for their own designs before seeing
ours, and all three proposed text and index as files in Convex, read in
pieces. Two more rounds, with the numbers above, settled the rest:

- **Nothing ready-made fits.** SQLite read over HTTP, Tantivy and
  Quickwit, Pagefind, DuckDB over Parquet and trigram code search each
  need a native program, a server or a browser, and none runs inside a
  Convex function. SQLite can't rank an index without positions at all
  (`bm25()` returns 0 on `detail=none` and `detail=column`). So the
  uploaded index is a small format of our own, in TypeScript, shared by
  the runner and Convex.
- **The index is files, not database rows.** Rows would be simpler
  (deleting a word is a mutation), and Opus argued for them, then
  withdrew: 1.8 GB a year doesn't fit the free plan's 0.5 GB database,
  Convex bills each database index as another copy, and every search
  would be database I/O, the cost that took Agent Archive's own Convex
  to 137 GB in October.
- **The search runs inside Convex**, not on the runner that asks. One
  round trip, the phone and website can use it later with no index code
  of their own, and file links never leave Convex (below).
- **Convex's own text search loses** by 8 to 14 points on agreement and
  12 on tool output, needs the full text as rows, and stops at 16 words
  a query.

## The files

**Text.** As stage 1 of docs/convex-archive-plan.md describes (what goes
in, what is withheld, when a chunk closes, the pointer rows and their
place in the file lifecycle), with three changes:

- Each event is its own compressed block, with a table at the front of
  the file saying where each block starts. A search result's text is
  then a fetch of a few KB (7 KB for a top ten, measured) and not a
  whole turn (1.25 MB for the turns holding 50 hits).
- Text over 64 KB comes from the thread's `blobs/` file, whole. Full
  sync's prepared documents are cut to 96 KB, so they can't be reused.
- Pictures and clips are not part of this plan. They stay as the older
  plan has them, parked.

**Index segments.** A segment covers a range of one runner's events and
never changes once written. It holds:

- a header at the front (a request for "the last N bytes" of a file
  fails on Convex, checked 18 Dec, so nothing may depend on a footer);
- the words, sorted, in compressed blocks of a few KB, so looking up six
  words reads about six blocks and not the whole list (885,000 distinct
  words in 52 days, 12 MB);
- for each word, the events that hold it and how many times;
- for each event, its thread, sequence number, time and length.

The format, the tokenizer and the scoring are one TypeScript package
with a version number, used by the runner and by Convex. A segment says
which version wrote it, and a version Convex doesn't know is refused.

**Words.** Lowercased. A name or path goes in whole and as its parts
(`runnerAccess.ts`, `runner`, `access`, `ts`), because 41% of queries
hold one. Long hashes and ids stay: they cost storage, not search time.
Text is scrubbed before it is split into words, since the words in an
index can be read.

**Rows.** Small ones only: the list of live segments with a generation
number, each thread's "uploaded up to" sequence number, deletions, the
search grants, and the byte counters.

## A search

1. The agent's tool calls one Convex action with the words. The action
   checks the caller's key and its budget before it reads anything.
2. It finds the blocks of each live segment that hold those words and
   fetches them by byte range, all at once. From outside Convex, twelve
   64 KB ranges came back in 0.3 seconds on Mike's Sydney deployment.
3. It scores every event that holds any of the words (BM25, so a partial
   match still ranks: the best hit held every word only 54% of the
   time), leans a little to recent events, drops anything deleted, and
   groups by thread.
4. It fetches the text blocks of the best events and returns thread,
   time, runner and a snippet for each.
5. The answer always says how complete it is: which runners have events
   not yet uploaded and since when, whether the budget cut the search
   short, and which words were left out as too common. "No match" must
   never hide "not uploaded yet".

The action runs in Convex's own runtime (no cold start, 64 MiB), which
the worst measured search fits if blocks are unpacked with a plain
JavaScript inflate. That is one of the tests below.

**An exact-match path.** Ranking put the right thread outside the top
twenty in 5% of cases. For those the tool also takes "every event that
holds exactly these words", newest first, a page at a time, with no
ranking to hide the answer. Astra's point, and the one feature it would
not cut.

**On the runner.** A search of "all my threads" goes to Convex, which
ranks everything uploaded, and the runner adds matches from its own
events that haven't uploaded yet. A search of "this computer" uses the
local SQLite index only: instant, offline, free. The two indexes' scores
aren't comparable, so they are never mixed by score.

## Building and tidying the index

- **The runner builds** a small segment with each text upload, from text
  it has already scrubbed, and publishes the two together.
- **A Convex action tidies:** it merges small segments into one a month
  for each runner, so a search reads about twelve segments a year and
  not thousands, and no computer has to be awake for it. A manifest row
  with a generation number is swapped only if nobody else got there
  first, replaced files are deleted after a wait (a search in flight may
  be reading them), a lease stops two merges, and a watchdog picks up a
  merge that died, because scheduled actions aren't retried.
- Opus would have the owning runner merge from its own copies, since a
  merge inside Convex reads each byte back and that may be billed as
  bandwidth (about 0.45 GB a month on his estimate, half the free plan's
  1 GB). Whether it is billed is test 3. If it is, the runner merges and
  Convex only tidies for a runner that has gone.

**Deleted and rewound.** A row says "thread T, from sequence S, gone".
Searches filter on it at once and the next merge removes the entries.

**A moved thread.** Its id stays, so events are keyed by thread and
sequence number, the new runner carries on from the "uploaded up to"
mark, and a merge drops doubles.

**A secret found later.** The word is blocked from queries and snippets
straight away, then the runner uploads the affected text again and the
segments are rebuilt, as the older plan's rules-version scheme does for
text. Convex backups keep the old files until they expire, and a thread
moved to another runner may have lost the first runner's knowledge of
its secrets (`runner/src/scrub.ts`). Both are open.

## Who may search

Today a runner key reads nothing of another runner's threads
(`convex/runnerAccess.ts`), on purpose. This plan changes that, so it is
a grant and not a default:

- The owner key (the main Mac) may search everything.
- A runner key may only after the owner turns it on for that runner, as
  "Get this Mac's memory" works (`memoryAccess`). The grant can be taken
  away and searches are logged.
- A box key (`tbb_`) never may. One prompt injection in a box would
  otherwise read every thread through snippets.
- A runner may publish index entries only for its own threads. Convex
  checks every thread id in an uploaded segment against the caller and
  caps its size and word count.
- Search returns snippets. Reading a whole thread on another runner
  stays under today's rules until stage 4 decides otherwise.
- Files are read inside Convex only. A link from `ctx.storage.getUrl`
  works for anyone until the file is deleted, so none is handed out.

**A budget, from the first version.** 300 searches at the 95th
percentile is 1.2 GB, more than the free plan's month of bandwidth, and
on the free plan that stops every file read in the deployment, pictures
included. So: bytes and requests are counted for each key and for the
deployment by the hour and the day, a search has a byte cap and drops
its commonest words first to stay under it, the same query from the same
thread is answered from a cache, and a search over budget says so and
falls back to the runner's own index.

## What it costs

For Mike, Sydney's Starter rates (pay as you go, no monthly fee; files
$0.043 a GB a month, bandwidth $0.17 a GB, 1 GB of each included):

| | After a year | Note |
|---|---|---|
| Text, about 4.5 GB | $0.19 a month | 11 MB a day gzipped, plus the `blobs/` text |
| Index, about 2 GB | $0.09 a month | 12.5% of 16 GB |
| Searches, about 1,000 a month | 0.3 to 0.6 GB of bandwidth | inside the included 1 GB, if only the bytes fetched are billed (test 1) |
| Function calls | about 100K a month | 75K for uploads, and each byte-range fetch counts as one: 12 to 48 a search |
| Database | next to nothing | pointer and manifest rows |

Under 50 cents a month after a year, growing by about 28 cents a month
for each further year kept.

**The free plan** can't be paid past its limits. A light user (3% of
Mike's volume) stores about 190 MB a year and fits for years. Mike's
volume fills the 1 GB of files in about two months. So there is a
setting for how many days stay in Convex, with a cap on what the feature
may store (the older plan's "What happens when it's full"). Past it, the
oldest text and index leave Convex and a search says threads before that
date are only on the computer that ran them.

A runner key may store 150 MiB and an upload counts as at least 64 KiB
(`MIN_UPLOAD_CHARGE`). The archive's files need an allowance of their
own, counted at their real size.

## Tests before each part is built

1. **Byte ranges on a hosted deployment.** Part done, 18 Dec, on Mike's
   own: a 16-byte range of a 1.4 MB file returned 206 and 16 bytes, and
   twelve 64 KB ranges in parallel took 0.3 seconds. Still to do: the
   same from inside an action, and the usage page showing bandwidth
   within 1.2 times the bytes asked for. If whole files are billed, cap
   segments at a few MB or stop.
2. **The search action under 64 MiB.** The worst measured query (3.9 MB
   of index, 30 ranges). Pass: under 40 MiB and 1.5 seconds at the 95th
   percentile. Fail: a Node action, and its cold start gets the same
   test.
3. **A merge inside Convex.** One month of one runner's index. Pass:
   under 3 minutes and 350 MiB, and what the read-back is billed as.
4. **The real thing against the replay.** The 52-day corpus as real
   files, the 1,694 searches through the action. Pass: opened in the top
   ten within a point of 87% (92% with the recency lean), tool-output
   cases at 72% or better, median under 350 KB a search with common
   words left out, no event returned twice. The exact-match path must
   agree with a plain scan of the scrubbed text on planted names, late
   blob text and old threads, every time.
5. **Things going wrong.** A grant taken away mid-search, a laptop
   asleep with turns not uploaded, a thread moved, two merges at once, a
   secret scrubbed afterwards, and an agent looping on search on a free
   plan. Pass: nothing returned to a key that may not have it, nothing
   deleted comes back, nothing acknowledged is lost, the secret is out
   of snippets within a minute, and the budget trips before 300 MB with
   pictures still loading.

Test 4 should also include targets older than 30 days once there are
some, and a year's worth of segments for timing.

## Stages

Behind one experiment, `archiveSearch`, off by default and on for Mike.

1. **Search on each runner.** A SQLite full-text index of the runner's
   own threads, tool output and `blobs/` text included, and the agent
   tools over it. Useful by itself, covers anyone with one computer, and
   needs nothing from Convex.
2. **Text to Convex.** The older plan's stage 1 with the changes under
   "The files", after test 1.
3. **Index segments and the search action**, for the owner key, with
   the budget, the completeness line, the box-key refusal and the
   exact-match path from the start. After tests 2 and 4. The main Mac
   can then search threads from every runner.
4. **Other runners.** The owner's grant, deletions and moves, the secret
   purge, and merging. After tests 3 and 5. Whether a granted runner may
   read a whole thread from another runner is decided here.
5. **Phone and website.** "Search all history" through the same action.
6. **The setting for how long Convex keeps things**, and the cap.

Left out of the first version: ranking by how close the words sit,
merging beyond a month, and a second home for old files.

## The tools agents get

What they use in Agent Archive today, by share of lookups: search 38%,
"context for this question" 20%, read a thread 16%, the user's own
messages 11%, recent threads 5%. The last three are mostly in Convex
already (`messages`, `threads`), behind `list_threads` and `read_thread`
in `runner/src/threadbear-mcp.ts`, which today match titles and return
messages only. So the work is one new search tool, and `read_thread`
learning to return tool calls and results for a range of a thread.

What Agent Archive did on Mike's Mac outside agent chats ("computer
history", 9% of lookups) is not part of this. It stays with Agent
Archive on Bruce, as do sessions run outside Threadbear.

## Still to decide

1. **The name.** "Threadbear Archive" is Mike's. Threadbear already
   calls putting a finished thread away "archiving" it, so "search the
   archive" can be read as searching archived threads only.
2. **Whose default.** A switch the user turns on. Making it standard is
   a later call.
3. **Encryption.** Not encrypted, as messages aren't. The search runs
   inside Convex, so it has to read the index.
4. **The two open points under "A secret found later".**
5. **When Convex ships its analytics features** (Mike, 16 Dec: "next few
   months"), whether they can replace the index files.
