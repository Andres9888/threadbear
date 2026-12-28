// Whether something's time grows in line with its input, on however slow a machine.
import assert from 'node:assert/strict';

// CPU time of fn: the clock alone fails on a busy machine (a Linux follower's
// update build took 78 ms, 18 Nov; Ville's Mac at a load of 37, 169 ms, 20 Nov).
function cpuMs(fn: () => void): number {
  const t = process.cpuUsage();
  fn();
  const d = process.cpuUsage(t);
  return (d.user + d.system) / 1000;
}

// Fails unless fn's time grows in line with n. Under `limit` passes at once;
// over it, a slow core (an update build at background priority on an M1's
// efficiency cores took over 250 ms, 27 Dec) is told from a slow read by a
// quarter of the input: about 4 times the time when linear, 16 when quadratic.
export function assertLinear(fn: (n: number) => void, n: number, what: string, limit = 250): void {
  let big = Infinity;
  let small = Infinity;
  for (let i = 0; i < 5; i++) {
    big = Math.min(big, cpuMs(() => fn(n)));
    if (big < limit) return;
    small = Math.min(small, cpuMs(() => fn(n / 4)));
    if (big < small * 8) return;
  }
  assert.fail(`${what}: ${big} ms of CPU, ${small} ms for a quarter of it`);
}
