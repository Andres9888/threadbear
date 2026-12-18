---
id: archiveSearch
name: Thread search
title: Agents search every word of this computer's threads, tool output included
added: 2026-12-18
on: false
reminder: 00000000
---

## What it does

Agents get a search_threads tool that finds any word said in this computer's threads: messages, tool calls and what they printed (a cut tool result whole, from the thread's own copy), reasoning and file changes. Ranked mode gives the best threads first, leaning a little to recent ones, each with its best matching events and a snippet; exact mode gives every event holding all the words and "quoted phrases", newest first, a page at a time. read_thread gains fromSeq, so an agent can open what a hit points at, tool calls and output included. Only text scrubbed of secrets goes in, and a tool whose output Threadbear never uploads (one that read a .env file or printed the environment, say) is left out. The index is SQLite's full-text search in `archive-search/index.db` in the data folder, kept up to date as threads run, and threads from before it was switched on are indexed in the background, newest first, at low priority. An edit's cut, a deleted thread and a thread moved to another runner leave it. Only this computer's threads are searched for now; a later stage adds your other runners through Convex (docs/archive-search-plan.md). Boxes get no index.

## Lives in

`runner/src/archive-docs.ts` (what each event puts in, withheld tools, query escaping, snippets), `runner/src/archive-index.ts` (the SQLite index, catching up, search, ranges), `runner/src/archive-worker.ts` (the worker thread it runs in), `runner/src/archive-search.ts` (the runner's side: following threads, the worker, the tools' text), `values` and `adopt` in `runner/src/secret-values.ts`, its wiring in `runner/src/main.ts` (`archiveSearch`, `archiveTools`), and `search_threads` and read_thread's `fromSeq`, `toSeq` and `charOffset` in `runner/src/threadbear-mcp.ts` (`opts.archive`). Tests: `runner/test/unit/archive-search.test.ts`.

## Taking it out

Delete the four `archive-*.ts` files and their test, the wiring in `main.ts`, the `archive` option, `search_threads` and the range arguments in `threadbear-mcp.ts`, and this file, then run `npm run experiment-docs`. `archive-search/` in the data folder can be deleted.
