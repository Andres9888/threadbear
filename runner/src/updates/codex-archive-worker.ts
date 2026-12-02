// The worker codex-integrity.ts reads a Codex archive on, so a check that
// must answer at once can wait for it without the archive in memory.
import { workerData, type MessagePort } from 'node:worker_threads';
import { digestArchive, type WorkerReply } from './codex-integrity.ts';

const { file, flag, port } = workerData as { file: string; flag: Int32Array; port: MessagePort };
let reply: WorkerReply;
try {
  const d = await digestArchive(file);
  reply = { ok: true, hash: d.hash, files: [...d.files] };
} catch (e) {
  reply = { ok: false, error: (e as Error)?.message ?? String(e) };
}
port.postMessage(reply);
Atomics.store(flag, 0, 1);
Atomics.notify(flag, 0);
