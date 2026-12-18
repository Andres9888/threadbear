---
id: archiveSearch
name: Thread search
title: Agents search every word of this computer's threads, tool output included
added: 2026-12-18
on: false
reminder: 00000000
---

## What it does

Agents get a search_threads tool that finds any word said in this computer's threads: messages, tool calls and what they printed (a cut tool result whole, from the thread's own copy), reasoning and file changes. Ranked mode gives the best threads first, leaning a little to recent ones, each with its best matching events and a snippet; a word in more than one event in ten is left out when the search has rarer ones, and the answer says so. Exact mode gives every event holding all the words and "quoted phrases", newest first, a page at a time. A search stops after about four seconds with what it has found and says it was cut short, and ranked paging stops 500 threads deep with a line saying to narrow the search. read_thread gains fromSeq, so an agent can open what a hit points at, tool calls and output included.

Each event's text is scrubbed of secrets whole before anything is cut from it, a tool's input field by field as full sync does, and the scrubbed text is what's kept: snippets and reads are cut from it and masked again with the values known when they're shown, so a value given to ask_secret later is masked from then on. A tool goes in only once it has finished, and one whose output Threadbear never uploads (one that read or wrote a .env file or printed the environment, say) is left out. Threads in a folder marked private, a worktree of one, or one that came from one aren't indexed at all, and a thread that was ever private stays out for good, even if its folder isn't private any more. A thread started from outside (an email) or at another runner's request gets neither tool.

The index is SQLite's full-text search in `archive-search/index.db` in the data folder, written by one worker thread and searched from another, kept up to date as threads run; threads from before it was switched on are indexed in the background, newest first, at low priority. A worker that fails is started again, and `tb status` says when the index is down. One runner writes it at a time: in an update the old runner stops writing and the new one takes over, and threads the old one is still finishing stay searchable. An edit's cut, a deleted thread and a thread moved to another runner leave it. Only this computer's threads are searched for now; a later stage adds your other runners through Convex (docs/archive-search-plan.md). Boxes get no index.

## Lives in

`runner/src/archive-docs.ts` (what each event puts in, withheld tools, query escaping, snippets), `runner/src/archive-index.ts` (the SQLite index, catching up, search, ranges), `runner/src/archive-worker.ts` (the worker threads it runs in), `runner/src/archive-search.ts` (the runner's side: following threads, the worker, the tools' text), `values`, `adopt` and `maskBetween` in `runner/src/secret-values.ts`, its wiring in `runner/src/main.ts` (`archiveSearch`, `archiveTools`), and `search_threads` and read_thread's `fromSeq`, `toSeq` and `charOffset` in `runner/src/threadbear-mcp.ts` (`opts.archive`). Tests: `runner/test/unit/archive-search.test.ts`.

## Taking it out

Delete the four `archive-*.ts` files and their test, the wiring in `main.ts`, the `archive` option, `search_threads` and the range arguments in `threadbear-mcp.ts`, and this file, then run `npm run experiment-docs`. `archive-search/` in the data folder can be deleted.
