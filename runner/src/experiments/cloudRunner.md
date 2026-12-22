---
id: cloudRunner
name: Cloud runner
title: Cloud runner: one machine of your own on Fly, made from the app, that works while your Mac is off
added: 2026-12-22
on: false
reminder: c86fb8d5
---

## What it does

Sets up a cloud runner in your own Fly account. You sign in to Fly in the browser and say which organization pays, and Threadbear makes one Linux machine with a 10 GB disk for all the threads you send there. It sleeps when nothing is running and wakes for your next message, even with your Mac off. Fly charges about 2 cents an hour while it's awake and about US$1.50 a month for the disk. Deleting it removes the machine and everything on its disk. The buttons for it aren't in the app yet.

## Lives in

`runner/src/fly-connect.ts` (signing in to Fly) and `runner/src/cloud-runner.ts` (the `cloudRunner.*` methods), wired in `runner/src/main.ts`; `convex/cloudHost.ts`, `cloudHostMachine.ts`, `cloudHostStates.ts` and `cloudFly.ts` (making and deleting the machine), `convex/cloudRunner.ts` and `cloudControl.ts` (waking it); `runner/scripts/fly-runner.sh` and `cloud-tools.sh` (what the machine runs).

## Taking it out

Delete your cloud runner first, or Fly goes on charging for it. Then delete the files above, the `cloudRunner.*` methods in `main.ts` and their line in `rpc-gate.ts`, the `cloudHosts` and `cloudIntervals` tables once they're empty, and the `cloudPlace` uses in `convex/machines.ts` and `convex/sync.ts`.
