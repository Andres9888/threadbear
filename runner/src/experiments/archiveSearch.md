---
id: archiveSearch
name: Thread search
title: Agents search every word of this computer's threads, tool output included
added: 2026-12-18
on: false
reminder: 2e0613d3
---

## What it does

Agents get a search_threads tool that finds any word said in this computer's threads: messages, tool calls and what they printed (a cut tool result whole, from the thread's own copy), reasoning and file changes. Ranked mode gives the best threads first, leaning a little to recent ones, each with its best matching events and a snippet; a word in more than one event in ten is left out when the search has rarer ones, and the answer says so. Exact mode gives every event holding all the words and "quoted phrases", newest first, a page at a time. A search stops after about four seconds with what it has found and says it was cut short, and ranked paging stops 500 threads deep with a line saying to narrow the search. read_thread gains fromSeq, so an agent can open what a hit points at, tool calls and output included.

Each event's text is scrubbed of secrets whole before anything is cut from it, a tool's input field by field as full sync does, and the scrubbed text is what's kept: snippets and reads are cut from it and masked again with the values known when they're shown, so a value given to ask_secret later is masked from then on. A tool goes in only once it has finished, and one whose output Threadbear never uploads (one that read or wrote a .env file or printed the environment, say) is left out. Threads in a folder marked private, a worktree of one, or one that came from one aren't indexed at all, and a thread that was ever private stays out for good, even if its folder isn't private any more. A thread started from outside (an email) or at another runner's request gets neither tool.

The index is SQLite's full-text search in `archive-search/index.db` in the data folder, written by one worker thread and searched from another, kept up to date as threads run; threads from before it was switched on are indexed in the background, newest first, at low priority. A worker that fails is started again, and `tb status` says when the index is down. One runner writes it at a time: in an update the old runner stops writing and the new one takes over, and threads the old one is still finishing stay searchable. An edit's cut, a deleted thread and a thread moved to another runner leave it. Only this computer's threads are searched for now; a later stage adds your other runners through Convex (docs/archive-search-plan.md). Boxes get no index.

What the index holds also goes to your own Convex deployment as files, for a later stage's search from your other computers: each thread's events as the index has them (scrubbed, withheld tools as empty markers, never a private thread, an unfinished tool or a folder whose .env hasn't been read), one compressed block per event. A stretch goes up when its turn ends, after two minutes of a long turn, or once a megabyte is waiting; threads from before go a few at a time, newest first. Anything the index changes later (a tool withheld at last, a rewind, a folder made private, newer scrub rules) is taken out of Convex and sent again. The files count against an allowance of their own, never the pictures': the deployment holds at most 700 MB of them for now, and past that uploading stops and `tb status` says so. A runner on a key of its own uploads only once the main Mac allows it. A thread moved here keeps what the other runner uploaded, and only what happens after the move is uploaded from here. With this off, nothing is uploaded.

## Lives in

`runner/src/archive-docs.ts` (what each event puts in, withheld tools, query escaping, snippets), `runner/src/archive-index.ts` (the SQLite index, catching up, search, ranges), `runner/src/archive-worker.ts` (the worker threads it runs in), `runner/src/archive-search.ts` (the runner's side: following threads, the worker, the tools' text), `values`, `adopt` and `maskBetween` in `runner/src/secret-values.ts`, its wiring in `runner/src/main.ts` (`archiveSearch`, `archiveTools`), and `search_threads` and read_thread's `fromSeq`, `toSeq` and `charOffset` in `runner/src/threadbear-mcp.ts` (`opts.archive`). The upload to Convex: `runner/src/archive-format.ts` (the file layout and a plain-JavaScript inflate), `runner/src/archive-upload.ts`, `archiveText` in `runner/src/sync.ts`, and `convex/archive.ts` and `convex/archiveFiles.ts` with their tables (`archiveUploads`, `archiveText`, `archiveMarks`, `archiveUsage`), the `/archive/upload` route, and their place in `clearRows`, `storageInUse`, `pruneFiles` and `rehomeRows`. Tests: `runner/test/unit/archive-search.test.ts`, `archive-format.test.ts`, `archive-upload.test.ts`, `archive-backend.test.ts`.

## Taking it out

Delete the six `archive-*.ts` files and their tests, `convex/archive.ts`, `convex/archiveFiles.ts` and their wiring (the route, the tables once emptied, and the lines in `sync.ts` and `moves.ts`), the wiring in `main.ts`, the `archive` option, `search_threads` and the range arguments in `threadbear-mcp.ts`, and this file, then run `npm run experiment-docs`. `archive-search/` in the data folder can be deleted.
