---
id: runawayMemory
name: Stop programs that use up a Mac's memory
title: Stops a program an agent started once it uses more memory than the Mac has, and tells its thread
added: 2026-12-28
on: false
reminder: a02555b1
---

## What it does

A program an agent starts, usually a test, can grow until macOS says "Your system has run out of application memory" and closes other programs. With this on, Threadbear force quits a program an agent started once it uses more memory than your Mac has, and tells the thread which one, how much it used and the usual cause. It looks every 15 seconds. Your own programs and the agent itself are never stopped, but a program you asked an agent to start can be, and what it hadn't saved is lost. It can miss one: a program whose own parent has ended, or one macOS has squeezed below 1 GB. Mac only.

## Lives in

`runner/src/runaway-memory.ts`, made, started and stopped in `runner/src/main.ts`. The contract is docs/protocol/updates.md, "Runaway memory". Test: `runner/test/unit/runaway-memory.test.ts`.

## Taking it out

Delete `runaway-memory.ts`, its test and this file, its lines in `main.ts`, `/usr/bin/top` in `system-tools.test.ts`, and what docs/protocol/updates.md, docs/on-your-mac.md and docs/guide.md say of it, then run `node scripts/split-protocol.mjs` and, in `runner/`, `npm run experiment-docs`.
