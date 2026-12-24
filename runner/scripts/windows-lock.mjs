// One backend deploy at a time on Windows (deploy-backend.mjs), where there's
// no lockf or flock. The lock is a named pipe: Windows lets one process make
// a pipe of a given name, and takes it away when that process ends however it
// ends, so as with the others there's no stale lock and no pid to judge.
// Nothing is ever sent through it. (tb land's lock, src/worktrees.ts, is the
// same idea held by a child process.)
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

// Named by the data folder, however its path was spelled (case, 8.3 names).
export function lockPipeName(home) {
  let real = path.resolve(home);
  try {
    real = fs.realpathSync.native(real);
  } catch {
    // not made yet
  }
  return `\\\\.\\pipe\\threadbear-backend-${crypto.createHash('sha256').update(real.toLowerCase()).digest('hex').slice(0, 32)}`;
}

function listen(name) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.destroy());
    server.once('error', (e) => (e.code === 'EADDRINUSE' ? resolve(undefined) : reject(e)));
    server.listen(name, () => resolve(server));
  });
}

// Waits for the lock and returns what holds it (for as long as this process
// runs, or until it's closed), or undefined after `waitMs`. onWait is called
// once, if another process has it.
export async function takeWindowsLock(home, { waitMs, onWait, pollMs = 500 }) {
  const name = lockPipeName(home);
  const until = Date.now() + waitMs;
  for (let said = false; ; ) {
    const held = await listen(name);
    if (held) {
      // Held, without keeping the process running once its work is done.
      held.unref();
      return held;
    }
    if (!said) onWait?.();
    said = true;
    if (Date.now() >= until) return undefined;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
