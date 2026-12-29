// A thread opened at a message (open-at.ts finds it): goes to it, out of any
// fold, washes over it for a moment and leaves a thin bar beside it, with the
// words searched for marked. New replies don't pull the view down from it until
// the reader goes back to the end, by hand or with Go to latest.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { searchWords, wordSpans, type At, type FindState } from './open-at';
import * as Icon from './icons';

const WORDS = 'found-words';
// This close to the end counts as at it, as follow-newest.ts has it.
const NEAR_END_PX = 40;
// How long pictures coming in above it can still move it back into place.
const SETTLE_MS = 5_000;

const endBelow = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight > NEAR_END_PX;

// The message's own element, or a tool call's line.
function messageAt(list: HTMLElement, seq: number): HTMLElement | null {
  const step = list.querySelector<HTMLElement>(`#step-${seq}`);
  if (step?.matches('li')) return step;
  // Not the wait drawn before a turn, which has the number of its first message.
  return list.querySelector<HTMLElement>(`[data-seq="${seq}"]:not(.row-work, .row-gap)`);
}

// One that has no line of its own (work that became part of a note): the last thing shown before it.
function nearest(list: HTMLElement, seq: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  for (const el of list.querySelectorAll<HTMLElement>('[data-seq]')) if (Number(el.dataset.seq) <= seq) best = el;
  return best;
}

// Marks the words without touching what React drew. A browser without the
// Highlight API has the bar alone.
function markWords(el: HTMLElement | null, words: string | undefined): Range[] {
  if (typeof Highlight === 'undefined' || !CSS.highlights) return [];
  const ranges: Range[] = [];
  if (el && words) {
    const terms = searchWords(words);
    // A tool call's line, not what it printed.
    const from = el.querySelector('.tool-line') ?? el;
    const walk = document.createTreeWalker(from, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      // Nor a draft's own labels ("Your edited email"), which nobody said.
      const label = node.parentElement?.closest('summary, .draft-head');
      if (label && label !== from && from.contains(label)) continue;
      for (const [from, to] of wordSpans(node.nodeValue ?? '', terms)) {
        const range = document.createRange();
        range.setStart(node, from);
        range.setEnd(node, to);
        ranges.push(range);
      }
    }
  }
  if (ranges.length) CSS.highlights.set(WORDS, new Highlight(...ranges));
  else CSS.highlights.delete(WORDS);
  return ranges;
}

// Where a range is on screen; undefined when something hides it. What's in a
// closed fold can still have a size, so that alone doesn't say.
function shownAt(range: Range): DOMRect | undefined {
  if (range.startContainer.parentElement?.checkVisibility?.() === false) return undefined;
  const rect = range.getBoundingClientRect();
  return rect.width && rect.height ? rect : undefined;
}

function openFolds(from: Element | null | undefined): void {
  for (let fold = from?.closest('details'); fold; fold = fold.parentElement?.closest('details') ?? null) fold.open = true;
}

export function useFoundMessage(listRef: RefObject<HTMLDivElement | null>, at: At | undefined, state: FindState | undefined, followsRef: RefObject<boolean>) {
  // Since it opened there, till the reader is back at the end.
  const away = useRef(false);
  // The reader has scrolled since: only that takes them back to the end.
  const moved = useRef(false);
  // They went to the end themselves while it was still looking, so it doesn't take them back.
  const left = useRef(false);
  const went = useRef<{ at?: At; state?: FindState; el?: HTMLElement | null; own?: boolean; y?: number; until: number }>({ until: 0 });
  const [latest, setLatest] = useState(false);
  const shows = useRef(false);

  const end = useCallback(() => {
    const el = listRef.current;
    const next = away.current && !!el && endBelow(el);
    // Set only when it changes: setting it draws the whole thread again.
    if (next !== shows.current) setLatest((shows.current = next));
  }, [listRef]);

  const place = useCallback(() => {
    const box = listRef.current;
    const { el, own, at: to, y } = went.current;
    if (!box || !el || !to) return;
    // A long message is gone to by its first marked word.
    let spot: DOMRect | undefined;
    for (const mark of own ? markWords(el, to.words) : []) if ((spot = shownAt(mark))) break;
    spot ??= el.getBoundingClientRect();
    const from = spot.top - box.getBoundingClientRect().top;
    const before = box.scrollTop;
    box.scrollTop += from - (y ?? box.clientHeight * 0.3);
    // Near the end it can't get that far up. It stays where it landed, so a
    // new reply giving it room doesn't move it.
    went.current.y ??= from - (box.scrollTop - before);
  }, [listRef]);

  // After every render, as the message can be drawn afresh (a turn folding its work away).
  useLayoutEffect(() => {
    const box = listRef.current;
    if (!box) return;
    const was = went.current;
    // A thread opened the usual way has nothing to do here.
    if (!at && !was.at && !away.current) return;
    if (was.at !== at || was.state !== state) {
      if (was.at !== at) was.el?.classList.remove('found', 'flash');
      went.current = { at, state, until: 0 };
      if (state === 'finding') {
        // Neither a new reply nor its own scrolling moves what's on screen while it looks.
        away.current = true;
        moved.current = false;
        left.current = false;
        followsRef.current = false;
      } else if (left.current && (state === 'found' || state === 'further')) {
        // Marked, for when they scroll up to it.
      } else if (state === 'further') {
        away.current = true;
        moved.current = false;
        followsRef.current = false;
        box.scrollTop = 0;
      } else if (state === 'found') {
        away.current = true;
        moved.current = false;
        followsRef.current = false;
        went.current.until = Date.now() + SETTLE_MS;
      } else {
        // Gone, or the thread's own address again: the view stays where it is.
        away.current = endBelow(box);
        followsRef.current = !away.current;
      }
    }
    const now = went.current;
    if (!at || state !== 'found') {
      markWords(null, undefined);
      end();
      return;
    }
    const own = messageAt(box, at.seq);
    const el = own ?? nearest(box, at.seq);
    if (el !== now.el) {
      now.el?.classList.remove('found', 'flash');
      const first = !now.el;
      now.el = el;
      now.own = !!own;
      openFolds(el);
      // And any fold in it that hides one of the words: an edited draft.
      for (const mark of markWords(own, at.words)) if (!shownAt(mark)) openFolds(mark.startContainer.parentElement);
      if (own) el?.classList.add('found', ...(first ? ['flash'] : []));
      // Opened above a reader who's at the end, which not every browser makes up for.
      if (followsRef.current) box.scrollTop = box.scrollHeight;
    }
    if (Date.now() < now.until && !moved.current) place();
    else markWords(own, at.words);
    end();
  });
  useEffect(() => () => void (went.current.at && markWords(null, undefined)), []);

  // A picture above it, once it has its size, moves it down.
  useEffect(() => {
    const box = listRef.current;
    if (!box || state !== 'found') return;
    const loaded = () => {
      if (Date.now() < went.current.until && !moved.current) place();
      end();
    };
    box.addEventListener('load', loaded, true);
    return () => box.removeEventListener('load', loaded, true);
  }, [listRef, at, state, place, end]);

  return {
    /** The end is out of view, so there's somewhere to go back to. */
    latest,
    /** Whether a scroll is the page's own, so says nothing about following new replies. */
    holds: useCallback(() => away.current && !moved.current, []),
    /** The reader is moving the view. */
    touched: useCallback(() => {
      moved.current = true;
    }, []),
    /** The reader is going to the end from outside the list: Go to latest, or a message sent. */
    leaves: useCallback(() => {
      moved.current = true;
      left.current = true;
    }, []),
    /** After a scroll, once `followsRef` says what it means. */
    scrolled: useCallback(() => {
      if (followsRef.current) away.current = false;
      end();
    }, [followsRef, end]),
  };
}

/** Over the top of the thread while it looks, or once it couldn't be found. */
export function FindingPill({ at, state }: { at: At | undefined; state: FindState | undefined }) {
  // Closed for that visit: the same link again says it again.
  const [closed, setClosed] = useState<At>();
  if (state !== 'finding' && (state !== 'gone' || closed === at)) return null;
  return (
    <div className="find-slot">
      <div className="find-pill" role="status">
        {state === 'finding' ? (
          <>
            <span className="spinner" />
            Finding the message
          </>
        ) : (
          <>
            That message isn't here any more
            <button type="button" title="Close" aria-label="Close" onClick={() => setClosed(at)}>
              <Icon.Close />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
