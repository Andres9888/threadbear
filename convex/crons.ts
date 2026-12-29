import { cronJobs } from 'convex/server';
import { internal } from './_generated/api';

const crons = cronJobs();
// Finished commands and paged messages older than a day.
crons.interval('prune old rows', { hours: 6 }, internal.sync.pruneOld, {});
// Stored files whose rows ran out (tool pictures, uploads never sent) and
// commands no runner took in two weeks: on their own, so neither holds up the other.
crons.interval('prune old files', { hours: 6 }, internal.sync.pruneFiles, {});
// What a phone or browser whose sign-in ran out left waiting, failed, as a
// revoke does at once (sync.ts dropExpiredSenders, Daybreak 242).
crons.interval('drop expired senders', { hours: 1 }, internal.sync.dropExpiredSenders, {});
// Taken commands whose runner never finished them in the lease, for rows from
// before the command machine's own timer (sync.ts lapseCommands).
crons.interval('lapse taken commands', { minutes: 15 }, internal.sync.lapseCommands, {});
// Tool output past its 30 days, a batch at a time (each row is read to be deleted).
crons.interval('prune old tool output', { minutes: 15 }, internal.sync.pruneBodies, {});
// Moves nobody answered, or frozen too long (moves.ts), and old ended ones.
crons.interval('expire moves', { minutes: 5 }, internal.moves.expireMoves, {});
// Pushes held for a Mac that went to sleep with Mike at it (sync.ts).
crons.interval('send stale held pushes', { minutes: 2 }, internal.sync.sendStaleHeldPushes, {});
// Thread clears from before their machine get its timer (sync.ts armClears).
crons.interval('arm thread clears', { minutes: 10 }, internal.sync.armClears, {});
// The state machines' history past two weeks (machines.ts).
crons.interval('prune machine history', { hours: 24 }, internal.machines.pruneHistory, {});
// Hosted pages' visitor write limits whose windows are over (artifacts.ts).
crons.interval('prune artifact write limits', { hours: 1 }, internal.artifacts.pruneWriteLimits, {});
export default crons;
