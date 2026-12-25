---
id: archiveShare
name: Share this computer's threads for search
title: Uploads this computer's threads, masked, so agents on your other computers can find them
added: 2026-12-24
on: false
reminder: 2e0613d3
---

## What it does

Uploads this computer's threads and what their tools printed to your own Convex, with the secrets Threadbear knows of masked and never a thread in a private folder, so agents on your other computers can find them. Masking can miss a secret. It needs Thread search on here, and with one computer it does nothing for you: Thread search finds everything here without it. On a computer other than the main Mac, the main Mac also has to allow it (`tb runner archive <runnerId> share on`); `tb runner archive` there says whether a computer isn't allowed, or is and hasn't this turned on.

Turned off, nothing more is sent, and your Convex is told that this computer's threads aren't shared, tried each minute until it answers. From then on what was sent before is in no search; until then `tb status` says it can still be found. It stays stored: for another computer, `tb runner archive <runnerId> clear` on the main Mac takes it out. Turned on again, it sends what was missed, but nothing can be found until everything it had stored has been checked for the secrets this computer knows of, its threads' folders read again first, and Convex has taken out what had one and what's of threads made private since. That takes a minute or two for a gigabyte of threads, longer while threads are running, and `tb status` says what it's waiting for. If Convex won't take one out, nothing is shared until it does.

Until 24 Dec 2026 Thread search did this too. If you had that on, this is on for you as well; turning Thread search on from now on never turns this on. Only you can switch it, in the app: an agent that asks is refused, whatever its access and whether by itself, a recipe or a schedule's check. (An agent with Full access can change any file of yours, `runner.json` among them, so this stops one asking, not one set on getting round it.) What goes up, how much room it takes and when is under Thread search.

## Lives in

`runner/src/archive-share.ts` (the switch, how it was carried over, and the note of what Convex was last told), `sharing` and `unshare` in `runner/src/archive-search.ts`, `threadSearch` on the heartbeat (`runner/src/sync.ts`, `convex/sync.ts`), and the words in `archive-access.ts`. Test: `runner/test/unit/archive-share.test.ts`.

## Taking it out

Goes with Thread search. To keep that and never upload: delete `archive-share.ts`, its test and this file, and the upload's files as Thread search lists them, then run `npm run experiment-docs`.
