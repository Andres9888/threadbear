// node --test web/src/card-page-guard.test.ts
// The guard the Mac's review pane runs in every card's frame before the
// card's own scripts (TBSubframePageGuard, desktop/gpui/native/canvas_webkit.m),
// run here as it's written there. A locked `open` on the window stopped a
// page whose script says `let open = false` from running at all, and Mike
// saw three black mockups (25 Dec 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const webkit = readFileSync(new URL('../../desktop/gpui/native/canvas_webkit.m', import.meta.url), 'utf8');

/** The guard's source, out of its Objective-C string. */
function guard(): string {
  const start = webkit.indexOf('TBSubframePageGuard =');
  const end = webkit.indexOf('"})();";', start) + '"})();";'.length;
  assert.ok(start > 0 && end > start);
  return [...webkit.slice(start, end).matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(([, line]) => JSON.parse(`"${line}"`) as string).join('');
}

/** A card's window once the guard has run in it. */
function guarded(): Record<string, unknown> {
  class Navigator {}
  class Document {
    execCommand() {
      return true;
    }
  }
  class HTMLInputElement {}
  const window: Record<string, unknown> = { top: {}, open: () => 'a window', print: () => 'printed', RTCPeerConnection: class {}, speechSynthesis: {} };
  new Function('window', 'Navigator', 'Document', 'HTMLInputElement', guard())(window, Navigator, Document, HTMLInputElement);
  return window;
}

test('a card opens and prints nothing', () => {
  const window = guarded();
  assert.equal((window.open as () => unknown)(), null);
  assert.equal((window.print as () => unknown)(), undefined);
});

test('a card can use the names open and print for its own', () => {
  const window = guarded();
  // A `let` or `const` at the top of a script is refused, and the script
  // with it, when the window has a property of that name it can't remove.
  for (const name of ['open', 'print']) assert.equal(Object.getOwnPropertyDescriptor(window, name)?.configurable, true, name);
  // Taking the stand-in away doesn't bring back what it stood in for.
  delete window.open;
  assert.equal(window.open, undefined);
});

test('what else is taken from a card stays taken', () => {
  const window = guarded();
  for (const name of ['RTCPeerConnection', 'speechSynthesis', 'MediaRecorder', 'VideoDecoder']) {
    const own = Object.getOwnPropertyDescriptor(window, name);
    assert.deepEqual([own?.value, own?.writable, own?.configurable], [undefined, false, false], name);
  }
});
