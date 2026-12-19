---
id: council
name: Council
title: Put a design question to three labs at once
added: 2026-12-18
on: false
reminder: 81587672
---

## What it does

Type /council and a design question in any thread. Up to three models from different labs each work on it alone, with their own tools, in their own throwaway copy of the thread's folder. Then one thing is measured: a chair picks it and sets the pass mark first, one model writes the script and a model from another lab runs it. The models read each other's answers with the names hidden, attack them, and hold or change their position. A fresh chair then picks one design, citing what was measured and keeping the objections that still stand. The thread sits under Running with a note for each stage, and ends with Council's answer. A message you write meanwhile goes to the models as a fact. /council stop ends one early. A small question took about 10 minutes when tried, and a hard one can take over an hour. It uses each lab's login, so it costs about three long turns of usage and a few short ones.

## Lives in

`runner/src/council.ts` (the record, the briefs, the rules), `runner/src/runner/council.ts` (starting and stopping its threads) and `runner/src/folder-copy.ts` (the copies). The plan is `docs/council-plan.md`.

## Taking it out

Delete the two council files and the `council` entries in `slash-commands.ts`, `runner/commands.ts`, `runner.ts`, `runner/hibernation.ts`, `runner/lab-review.ts`, `main.ts`, `cli.ts`, `store.ts`, `real-copy.ts` and `runner/moves.ts`. `folder-copy.ts` goes too unless something else has started using it. `keptForPool` in `runner/lab-review.ts` is the council's too. A thread record's `council` and `councilOf` fields can stay: nothing reads them once the files are gone.
