// A design review over the whole window: loading and sending it, and the pane
// that shows it, one option at a time with a strip of them along the bottom
// (Mike's pick, 26 Dec 2026, in place of the comparison board). It behaves
// as the desktop's pane does (desktop/gpui/src/review_window/pane.rs).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import { MessageText } from './messages';
import { errorText } from './command';
import * as Icon from './icons';
import { Pop } from './menu';
import { PictureViewer } from './picture-viewer';
import { useConvex } from 'convex/react';
import { convexReviews, type ReviewBackend, type ReviewPicture } from './review-backend';
import {
  addMark,
  answerTo,
  canSend,
  clearNone,
  countOpenQuestions,
  cutOutRect,
  draftArgument,
  groupOptions,
  isPending,
  isRecommended,
  nextMarkNumber,
  optionName,
  optionWords,
  OVER_PREFIX,
  overNote,
  pick,
  picks,
  removeMark,
  reopening,
  reviewSources,
  sendLabel,
  shotWords,
  type DesignReview,
  type OptionGroup,
  type ReviewDraft,
  type ReviewOption,
  type Tool,
  type UserMark,
} from './review-model';
import { Shot, type Drawn } from './review-shot';
import { NarrowTray, WideTray } from './review-tray';
import { SteadyPicture } from './steady-picture';

// The phone's own drafts, by thread and review, while this page is open:
// closing the review and opening it again keeps what was typed and marked.
const drafts = new Map<string, ReviewDraft>();

// ------------------------------------------------------------ loading and sending

export function DesignReviews({ backend, threadId, reviewId, onClose }: { backend: ReviewBackend; threadId: string; reviewId: string; onClose: () => void }) {
  const [entries, setEntries] = useState<{ id: string; title: string }[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [review, setReview] = useState<DesignReview>();
  const [draft, setDraftState] = useState<ReviewDraft>({ notes: {} });
  const [pictures, setPictures] = useState<Map<string, ReviewPicture>>(new Map());
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const sendingRef = useRef(false);
  const reviewRef = useRef<DesignReview | undefined>(undefined);
  const draftRef = useRef(draft);
  // For send and load, which run outside a render.
  useLayoutEffect(() => {
    draftRef.current = draft;
    reviewRef.current = review;
  });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const key = (id: string) => `${threadId}:${id}`;

  const setDraft = useCallback(
    (next: ReviewDraft) => {
      setDraftState(next);
      const r = reviewRef.current;
      if (r) drafts.set(`${threadId}:${r.id}`, next);
      // Gone once enough marks are removed.
      setProblem((p) => (p?.startsWith(OVER_PREFIX) && overNote(next) !== p ? overNote(next) : p));
    },
    [threadId],
  );

  const load = useCallback(
    async (id: string | undefined, preserveDraft = false) => {
      setLoading(true);
      if (!preserveDraft) setProblem(undefined);
      try {
        const result = await backend.load(id);
        if (!alive.current) return;
        if (result.review) {
          const loaded = result.review;
          const kept = preserveDraft && reviewRef.current?.id === loaded.id ? draftRef.current : drafts.get(key(loaded.id));
          // The Mac's marks as they are now, whichever draft is kept: the Mac may have added some since.
          const d = reopening(loaded, kept);
          reviewRef.current = loaded;
          setReview(loaded);
          setDraftState(d);
          if (isPending(loaded)) {
            const over = overNote(d);
            if (over) setProblem(over);
          }
        } else {
          setEntries(result.reviews ?? []);
          setTruncated(!!result.truncated);
          reviewRef.current = undefined;
          setReview(undefined);
        }
      } catch (e) {
        if (alive.current) setProblem(errorText(e));
      } finally {
        if (alive.current) setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key only reads threadId
    [backend, threadId],
  );

  // Once: going back to the list mustn't reopen the review it started on.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void load(reviewId || undefined);
  }, [load, reviewId]);

  // The stills and media, as the runner puts them up.
  const reviewKey = review ? `${review.id}:${review.revision}` : '';
  useEffect(() => {
    const r = reviewRef.current;
    if (!r) return;
    setPictures(new Map());
    return backend.pictures(reviewSources(r), setPictures, (error) => setProblem(`Couldn’t load the review pictures. Your answer is still here. ${error}`));
  }, [backend, reviewKey]);

  const send = useCallback(async () => {
    const r = reviewRef.current;
    const d = draftRef.current;
    if (!r || sendingRef.current || !canSend(d, r)) return;
    sendingRef.current = true;
    setSending(true);
    setProblem(undefined);
    try {
      // A runner that would drop them gets none (the tools are hidden there too).
      const outgoing: ReviewDraft = r.canMark ? d : { ...d, marks: undefined };
      // Fresh cut-outs every attempt, never kept in the draft: Convex deletes
      // a command's pictures when it fails or lapses, so a kept id would fail
      // every retry. Let go of this attempt's if it fails.
      const uploaded: string[] = [];
      let result: Awaited<ReturnType<ReviewBackend['respond']>>;
      try {
        const cutOuts = new Map<number, string>();
        for (const m of outgoing.marks ?? []) {
          const jpeg = await cutOut(r, m, pictures);
          if (!jpeg) continue;
          const id = await backend.upload(jpeg);
          uploaded.push(id);
          cutOuts.set(m.n, id);
        }
        result = await backend.respond(r, draftArgument(outgoing, cutOuts));
      } catch (e) {
        for (const id of uploaded) void backend.discard(id).catch(() => undefined);
        throw e;
      }
      if (!alive.current) return;
      if (result === 'done') {
        drafts.delete(key(r.id));
        onClose();
        return;
      }
      // Still on its way: it lands when the Mac is back, so nothing's reloaded over it.
      setProblem(result.waiting);
    } catch (e) {
      if (!alive.current) return;
      setProblem(`${errorText(e)} Your answer is kept. Reload before sending again.`);
      // Never retry a write automatically against a newer revision.
      sendingRef.current = false;
      setSending(false);
      await load(r.id, true);
      return;
    } finally {
      sendingRef.current = false;
      if (alive.current) setSending(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key only reads threadId
  }, [backend, load, onClose, pictures, threadId]);

  if (review) {
    return (
      <ReviewBoard
        review={review}
        draft={draft}
        setDraft={setDraft}
        pictures={pictures}
        sending={sending}
        loading={loading}
        problem={problem}
        onClose={onClose}
        onAllReviews={() => {
          drafts.set(key(review.id), draftRef.current);
          void load(undefined);
        }}
        onReload={() => void load(review.id, true)}
        onSend={() => void send()}
      />
    );
  }
  return (
    <div className="rb rb-list-page" role="dialog" aria-modal="true" aria-label="Design reviews" tabIndex={-1} ref={focusOnOpen}>
      <header className="rb-list-head">
        <button className="rb-round" onClick={onClose} aria-label="Close" title="Close">
          <Icon.Close />
        </button>
        <h2>Reviews</h2>
        <span className="rb-round-space" />
      </header>
      <div className="rb-list">
        {loading ? (
          <div className="rb-wait">
            <span className="spinner" /> Waiting for the thread’s runner…
            <p className="rb-faint">The runner must be online to read or answer a review.</p>
          </div>
        ) : null}
        {problem ? (
          <div className="rb-problem" role="alert">
            <span>{problem}</span>
            <button className="btn" disabled={loading || sending} onClick={() => void load(reviewId || undefined, true)}>
              Reload review
            </button>
          </div>
        ) : null}
        {!loading && !entries.length && !problem ? <p className="rb-faint">No pending reviews.</p> : null}
        {!loading
          ? entries.map((e) => (
              <button key={e.id} className="rb-entry" disabled={loading} onClick={() => void load(e.id)} title="Opens the design options">
                <span>{e.title}</span>
                <Icon.Chevron />
              </button>
            ))
          : null}
        {truncated ? <p className="rb-faint">Showing the first 100 reviews. Answer these to see the rest.</p> : null}
      </div>
    </div>
  );
}

// Each mark's part of its still, cut out as a JPEG for the runner to show
// beside the mark's line. A still the browser can't read leaves the mark
// without one: its box still goes.
async function cutOut(review: DesignReview, mark: UserMark, pictures: Map<string, ReviewPicture>): Promise<Blob | undefined> {
  const shot = review.options.find((o) => o.id === mark.optionId)?.shots[mark.shot];
  const still = shot ? pictures.get(shot.src) : undefined;
  if (!still) return undefined;
  try {
    // Reuse the visible, already budgeted still. Fetching the raw storage
    // URL here would bypass validation and the shared decoder reservation.
    const find = () => [...document.querySelectorAll<HTMLImageElement>('img[data-picture-source]')].find((i) => i.dataset.pictureSource === still.url && i.complete && i.naturalWidth > 0);
    // Another option showing: its held copy (MarkedPictures) can still be loading.
    const img = find() ?? (await new Promise<HTMLImageElement | undefined>((resolve) => {
      const stop = new AbortController();
      const finish = () => {
        stop.abort();
        resolve(find());
      };
      const giveUp = setTimeout(finish, 5000);
      // An img's load doesn't bubble, but it can be caught on the way down.
      document.addEventListener('load', () => {
        if (!find()) return;
        clearTimeout(giveUp);
        finish();
      }, { capture: true, signal: stop.signal });
    }));
    if (!img) return undefined;
    const r = cutOutRect(mark.box, img.naturalWidth, img.naturalHeight);
    if (!r) return undefined;
    const canvas = document.createElement('canvas');
    canvas.width = r.w;
    canvas.height = r.h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, r.w, r.h);
    ctx.drawImage(img, r.sx, r.sy, r.sw, r.sh, 0, 0, r.w, r.h);
    return await new Promise<Blob | undefined>((resolve) => canvas.toBlob((b) => resolve(b ?? undefined), 'image/jpeg', 0.8));
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------ the pane

const TOOLS: { tool: Tool; name: string; title: string; hint: string; icon: () => React.JSX.Element }[] = [
  { tool: 'circle', name: 'Circle', title: 'Circle part of a picture', hint: 'Draw round part of a picture to circle it.', icon: Icon.Circle },
  { tool: 'highlight', name: 'Highlight', title: 'Highlight part of a picture', hint: 'Draw over part of a picture to highlight it.', icon: Icon.Highlighter },
  { tool: 'pin', name: 'Pin', title: 'Drop a pin on a picture', hint: 'Tap a picture to drop a pin.', icon: Icon.Pin },
];

/** Where the pane is: the option showing, a shot to scroll to in it, and which way it came from. */
type Place = { optionId: string; shot?: number; from?: 'left' | 'right' };

function ReviewBoard({
  review,
  draft,
  setDraft,
  pictures,
  sending,
  loading,
  problem,
  onClose,
  onAllReviews,
  onReload,
  onSend,
}: {
  review: DesignReview;
  draft: ReviewDraft;
  setDraft: (d: ReviewDraft) => void;
  pictures: Map<string, ReviewPicture>;
  sending: boolean;
  loading: boolean;
  problem?: string;
  onClose: () => void;
  onAllReviews: () => void;
  onReload: () => void;
  onSend: () => void;
}) {
  const pending = isPending(review);
  const busy = sending || loading;
  const wide = useMedia('(min-width: 900px)');
  const groups = useMemo(() => groupOptions(review), [review]);
  // The order they're gone through in: a question's options together.
  const order = useMemo(() => groups.flatMap((g) => g.options), [groups]);
  const several = groups.length > 1;
  const [place, setPlace] = useState<Place>({ optionId: order[0]?.id ?? '' });
  const option = order.find((o) => o.id === place.optionId) ?? order[0];
  const at = option ? order.indexOf(option) : 0;
  const [marksOn, setMarksOn] = useState(true);
  const [toolPicked, setTool] = useState<Tool>();
  const [viewed, setViewed] = useState<{ url: string; label: string; width?: number; height?: number }>();
  const [typing, setTyping] = useState(false);
  const board = useRef<HTMLDivElement>(null);
  const replyRef = useRef<HTMLTextAreaElement>(null);
  // The reply's cursor only means something once it's been in there.
  const replyTouched = useRef(false);
  // What Space plays or pauses in the option showing.
  const playSpaceRef = useRef<(() => boolean) | undefined>(undefined);
  // The option each question was last on, to go back to.
  const lastShown = useRef(new Map<string | undefined, string>());
  const keyboardUp = useKeyboardUp(board, typing);

  const takesMarks = review.canMark === true && pending;
  const roomForMark = nextMarkNumber(draft) !== undefined;
  const tool = takesMarks && roomForMark && !busy && option && !option.reference ? toolPicked : undefined;
  const drawing = TOOLS.find((t) => t.tool === tool);
  const ready = !busy && canSend(draft, review);

  const show = useCallback(
    (optionId: string, how: Omit<Place, 'optionId'> = {}) => {
      const o = order.find((x) => x.id === optionId);
      if (!o) return;
      lastShown.current.set(o.question, o.id);
      // The same option again stays where it's scrolled to, unless it's for one of its shots.
      setPlace((p) => (p.optionId === optionId && how.shot === undefined ? p : { optionId, ...how }));
    },
    [order],
  );
  const step = useCallback(
    (by: 1 | -1) => {
      const next = order[at + by];
      if (next) show(next.id, { from: by > 0 ? 'right' : 'left' });
    },
    [order, at, show],
  );
  const showQuestion = (group: OptionGroup) => {
    if (!option || group.options.includes(option)) return;
    lastShown.current.set(option.question, option.id);
    const chosen = picks(draft);
    const last = group.options.find((o) => o.id === lastShown.current.get(group.question));
    const next = last ?? group.options.find((o) => chosen.has(o.id)) ?? group.options[0];
    if (next) show(next.id);
  };
  const togglePick = (optionId: string) => {
    setDraft(pick(draft, review, optionId, !picks(draft).has(optionId)));
    // As the desktop's rings do. On a phone the ring only picks.
    if (wide) show(optionId);
  };

  const placeMark = (shot: number, drawn: Drawn) => {
    if (busy || !option) return;
    const el = replyRef.current;
    const added = addMark(draft, { ...drawn, optionId: option.id, shot }, el && replyTouched.current ? { start: el.selectionStart, end: el.selectionEnd } : undefined);
    if (!added) return;
    setTool(undefined);
    setDraft(added.draft);
    requestAnimationFrame(() => el?.setSelectionRange(added.caret, added.caret));
  };

  useEffect(() => { focusOnOpen(board.current); }, []);

  // Keys, before any control has them: Escape closes the top thing first,
  // the arrows change option, Space plays or pauses, ⌘Return sends.
  useEffect(() => {
    // Whether the keyboard is being used to get about, so Space presses the control it's on.
    let tabbing = false;
    const onPointer = () => {
      tabbing = false;
    };
    const onEscape = (e: KeyboardEvent) => {
      const menu = board.current?.querySelector<HTMLDetailsElement>('details.pop[open]');
      if (viewed) setViewed(undefined);
      else if (menu) {
        menu.open = false;
        menu.querySelector('summary')?.focus();
      } else if (toolPicked) setTool(undefined);
      else if (isTyping(e.target)) (e.target as HTMLElement).blur();
      else onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.type === 'keydown' && e.key === 'Tab') tabbing = true;
      if (e.key === ' ' && !viewed && !isTyping(e.target) && !(e.target instanceof HTMLMediaElement) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (tabbing && e.target instanceof Element && e.target.closest('button, summary, a')) return;
        if (e.type === 'keydown' && (e.repeat || playSpaceRef.current?.())) e.preventDefault();
        // A button with the keys would press itself as the key comes up.
        if (e.type === 'keyup' && e.target instanceof Element && e.target.closest('button, summary')) e.preventDefault();
        return;
      }
      if (e.type !== 'keydown' || e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onEscape(e);
      } else if (viewed) return;
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        if (ready && !e.repeat) onSend();
      } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target) && !(e.target instanceof HTMLMediaElement)) {
        e.preventDefault();
        step(e.key === 'ArrowRight' ? 1 : -1);
      }
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, [viewed, toolPicked, ready, step, onSend, onClose]);

  const tray = option ? { review, groups, draft, pictures, currentId: option.id, busy } : undefined;
  const open = countOpenQuestions(draft, review);
  const allLater = several && !busy && groups.every((g) => !g.question || answerTo(draft, review, g.question).kind === 'later');
  const noneSaved = !several && (draft.none === true || !!draft.noneFor?.length);

  return (
    <div className={`rb${wide ? ' wide' : ''}${drawing ? ' drawing' : ''}`} role="dialog" aria-modal="true" aria-label={review.title} tabIndex={-1} ref={board}>
      <header className="rb-top">
        <button className="rb-round" onClick={onClose} aria-label="Close" title="Close (Esc)">
          <Icon.Close />
        </button>
        <div className="rb-title-menu">
          <Pop
            title={`${review.title}: all reviews, reload`}
            summaryClass="rb-heading"
            float
            icon={
              <>
                <span>{review.title}</span>
                <Icon.ChevronDown />
              </>
            }
          >
            {(close) => (
              <>
                <button
                  disabled={busy}
                  onClick={() => {
                    close();
                    onAllReviews();
                  }}
                  title="The thread's pending reviews"
                >
                  All reviews
                </button>
                <button
                  disabled={busy}
                  onClick={() => {
                    close();
                    onReload();
                  }}
                  title="Load this review again from the Mac, keeping your answer"
                >
                  Reload review
                </button>
              </>
            )}
          </Pop>
          {loading ? <span className="spinner" title="Loading the review" /> : null}
        </div>
        {takesMarks && roomForMark && option && !option.reference ? (
          <Pop title="Mark a picture" icon={drawing ? <drawing.icon /> : <Icon.Highlighter />} summaryClass={`rb-round${drawing ? ' lit' : ''}`} float>
            {(close) =>
              TOOLS.map((t) => (
                <button
                  key={t.tool}
                  disabled={busy}
                  aria-pressed={t.tool === tool}
                  title={t.title}
                  onClick={() => {
                    close();
                    setTool(t.tool === tool ? undefined : t.tool);
                  }}
                >
                  <t.icon />
                  <span className="menu-label">{t.name}</span>
                  {t.tool === tool ? <Icon.Check /> : null}
                </button>
              ))
            }
          </Pop>
        ) : null}
        <button
          className={`rb-round rb-pen${marksOn ? ' on' : ''}`}
          onClick={() => setMarksOn((on) => !on)}
          aria-pressed={marksOn}
          aria-label="The agent's marks"
          title={marksOn ? "Hide the agent's marks" : "Show the agent's marks on the pictures"}
        >
          <Icon.PencilLine />
        </button>
      </header>

      {option ? (
        <Stage
          key={option.id}
          review={review}
          option={option}
          place={place}
          first={at === 0}
          pictures={pictures}
          marksOn={marksOn}
          marks={draft.marks ?? []}
          tool={tool}
          playSpaceRef={playSpaceRef}
          canStep={(by) => !!order[at + by]}
          onStep={step}
          onOpen={setViewed}
          onDraw={placeMark}
        />
      ) : (
        <div className="rb-stage">
          <p className="rb-faint">This review has no options.</p>
        </div>
      )}

      <footer className="rb-foot">
        <div className="rb-foot-in">
          {problem ? (
            <div className="rb-problem" role="alert">
              <span>{problem}</span>
              <button className="rb-link" onClick={onReload} disabled={busy} title="Load the review again, keeping your answer">
                Reload
              </button>
            </div>
          ) : null}
          {drawing ? (
            <div className="rb-hint" role="status">
              <span>{drawing.hint}</span>
              <button className="rb-link" onClick={() => setTool(undefined)} title="Stop marking (Esc)">
                Cancel
              </button>
            </div>
          ) : null}
          {takesMarks && !roomForMark ? <p className="rb-faint">That’s the most marks one answer can have.</p> : null}
          {!tray || keyboardUp ? null : wide ? (
            <WideTray {...tray} onShow={show} onPick={togglePick} onDraft={setDraft} />
          ) : (
            <NarrowTray {...tray} onShow={show} onPick={togglePick} onDraft={setDraft} onQuestion={showQuestion} />
          )}
          {allLater ? <p className="rb-faint">Answer at least one question now to send.</p> : null}
          <Chips
            draft={draft}
            review={review}
            none={noneSaved}
            fixed={!pending}
            busy={busy}
            onDraft={setDraft}
            onShow={(m) => show(m.optionId, { shot: m.shot })}
          />
          {pending ? (
            <div className="rb-answer">
              <textarea
                ref={replyRef}
                className="rb-reply"
                placeholder={several ? 'Add a note for the agent' : 'Add a reply'}
                aria-label={several ? 'A note for the agent' : 'Your reply'}
                rows={1}
                value={draft.reply ?? ''}
                disabled={busy}
                onFocus={() => {
                  replyTouched.current = true;
                  setTyping(true);
                }}
                onBlur={() => setTyping(false)}
                onChange={(e) => {
                  const next = { ...draft };
                  if (e.target.value) next.reply = e.target.value;
                  else delete next.reply;
                  setDraft(next);
                }}
                title={several ? 'A note for the agent, sent with your answers. ⌘Return sends' : 'Your reply. Marks go in as [Mark n]; ⌘Return sends'}
              />
              <button
                className={`rb-send${sending ? ' sending' : ''}`}
                disabled={!ready}
                onClick={onSend}
                title={open ? `Every question needs a pick${review.perQuestion ? ', None of these or Decide later' : ''}` : 'Send your answer to the thread'}
              >
                {sending ? <span className="spinner" /> : null}
                {sendLabel(draft, review, sending)}
              </button>
            </div>
          ) : (
            <p className="rb-faint">This review is {review.status}. Answer it on the Mac if it’s still open there.</p>
          )}
        </div>
      </footer>

      {takesMarks ? <MarkedPictures review={review} marks={draft.marks ?? []} pictures={pictures} /> : null}
      {viewed ? <PictureViewer {...viewed} onClose={() => setViewed(undefined)} /> : null}
    </div>
  );
}

/** One option: its title, then its shots down the page. A swipe sideways goes
 * to the next. It's made anew for each option, so each opens at its top with
 * nothing playing. */
function Stage({
  review,
  option,
  place,
  first,
  pictures,
  marksOn,
  marks,
  tool,
  playSpaceRef,
  canStep,
  onStep,
  onOpen,
  onDraw,
}: {
  review: DesignReview;
  option: ReviewOption;
  place: Place;
  first: boolean;
  pictures: Map<string, ReviewPicture>;
  marksOn: boolean;
  marks: UserMark[];
  tool?: Tool;
  playSpaceRef: { current: (() => boolean) | undefined };
  canStep: (by: 1 | -1) => boolean;
  onStep: (by: 1 | -1) => void;
  onOpen: (picture: { url: string; label: string; width?: number; height?: number }) => void;
  onDraw: (shot: number, drawn: Drawn) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number>();
  // Marking stops what's playing, and it stays stopped afterwards.
  if (tool && active !== undefined) setActive(undefined);
  const toggles = useRef(new Map<number, () => void>());
  const registerToggle = useCallback((index: number, toggle: (() => void) | undefined) => {
    if (toggle) toggles.current.set(index, toggle);
    else toggles.current.delete(index);
  }, []);
  const words = optionWords(option);

  // A mark's chip goes to its shot.
  useEffect(() => {
    const el = stage.current;
    const shot = place.shot === undefined ? undefined : el?.querySelector(`[data-shot="${place.shot}"]`);
    if (el && shot) el.scrollBy({ top: shot.getBoundingClientRect().top - el.getBoundingClientRect().top - 8 });
  }, [place]);

  // Space: what was started, else the first clip or sound in sight, else the first.
  useEffect(() => {
    const press = () => {
      const all = [...toggles.current.keys()].sort((a, b) => a - b);
      const view = stage.current?.getBoundingClientRect();
      const seen = all.find((i) => {
        const r = stage.current?.querySelector(`[data-shot="${i}"]`)?.getBoundingClientRect();
        return !!r && !!view && r.bottom > view.top + 40 && r.top < view.bottom - 40;
      });
      const toggle = toggles.current.get(active ?? seen ?? all[0] ?? -1);
      toggle?.();
      return !!toggle;
    };
    playSpaceRef.current = press;
    return () => {
      if (playSpaceRef.current === press) playSpaceRef.current = undefined;
    };
  }, [active, playSpaceRef]);

  // A swipe. `touch-action: pan-y` gives a mostly vertical move to the
  // browser to scroll with, which ends this with a pointercancel.
  // The press that ends a swipe isn't one on the picture under it.
  const swiped = useRef(false);
  const swipe = useRef<{ id: number; x: number; y: number; at: number; sideways: boolean } | undefined>(undefined);
  const slide = (x: number | undefined) => {
    if (page.current) page.current.style.transform = x === undefined ? '' : `translateX(${x}px)`;
  };
  const endSwipe = (e: ReactPointerEvent) => {
    const s = swipe.current;
    if (s?.id !== e.pointerId) return;
    swipe.current = undefined;
    slide(undefined);
    if (e.type === 'pointercancel' || !s.sideways) return;
    swiped.current = true;
    const dx = e.clientX - s.x;
    const quick = Math.abs(dx) / Math.max(1, e.timeStamp - s.at) > 0.5;
    if (Math.abs(dx) > (quick ? 30 : 70) && Math.abs(dx) > 1.5 * Math.abs(e.clientY - s.y)) onStep(dx < 0 ? 1 : -1);
  };

  return (
    <div
      ref={stage}
      className="rb-stage"
      onPointerDown={(e) => {
        swiped.current = false;
        if (e.pointerType === 'mouse' || tool) return;
        if (!e.isPrimary) {
          swipe.current = undefined;
          slide(undefined);
          return;
        }
        // A player's own controls slide sideways too, and so does a wide table.
        if (e.target instanceof Element && e.target.closest('video, input, pre, .md-table-scroll')) return;
        swipe.current = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp, sideways: false };
      }}
      onPointerMove={(e) => {
        const s = swipe.current;
        if (s?.id !== e.pointerId) return;
        const dx = e.clientX - s.x;
        if (!s.sideways && Math.abs(dx) > 10 && Math.abs(dx) > 1.5 * Math.abs(e.clientY - s.y)) {
          s.sideways = true;
          // Lifted over the bars, it still ends here.
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        if (s.sideways) slide(canStep(dx < 0 ? 1 : -1) ? dx : dx / 5);
      }}
      onPointerUp={endSwipe}
      onPointerCancel={endSwipe}
      onClickCapture={(e) => {
        if (!swiped.current) return;
        swiped.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div ref={page} className={`rb-page${place.from ? ` from-${place.from}` : ''}`}>
        {first && review.note?.trim() ? (
          <div className="rb-lead">
            <MessageText text={review.note} />
          </div>
        ) : null}
        <h2 className="rb-name">{optionName(option)}</h2>
        {isRecommended(review, option) ? (
          <div className="rb-tag">
            <span className="rb-star" aria-hidden>
              ★
            </span>
            Recommended
          </div>
        ) : null}
        {option.reference ? <div className="rb-tag">Reference</div> : null}
        {option.shots.map((shot, i) => (
          <Shot
            key={`${i}:${shot.src}`}
            option={review.options.indexOf(option)}
            index={i}
            count={option.shots.length}
            shot={shot}
            name={optionName(option)}
            pictures={pictures}
            marksOn={marksOn}
            mine={marks.filter((m) => m.optionId === option.id && m.shot === i)}
            tool={tool}
            active={active === i && !tool}
            words={[shotWords(option, shot), i === 0 ? words : ''].filter((w) => w)}
            onActive={setActive}
            onOpen={(picture) => {
              setActive(undefined);
              onOpen(picture);
            }}
            onDraw={onDraw}
            registerToggle={registerToggle}
          />
        ))}
        {words && !option.shots.length ? (
          <div className="rb-words">
            <MessageText text={words} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** What goes with the reply: the browser's marks, and None of these when one was saved for the whole review. */
function Chips({ draft, review, none, fixed, busy, onDraft, onShow }: { draft: ReviewDraft; review: DesignReview; none: boolean; fixed: boolean; busy: boolean; onDraft: (d: ReviewDraft) => void; onShow: (m: UserMark) => void }) {
  const marks = [...(draft.marks ?? [])].sort((a, b) => a.n - b.n);
  if (!marks.length && !none) return null;
  return (
    <div className="rb-chips">
      {none ? (
        <span className="rb-chip">
          <span className="rb-chip-go">None of these</span>
          {fixed ? null : (
            <button className="rb-chip-x" disabled={busy} onClick={() => onDraft(clearNone(draft))} aria-label="Take back None of these" title="Take back None of these">
              <Icon.Close />
            </button>
          )}
        </span>
      ) : null}
      {marks.map((m) => {
        const on = review.options.find((o) => o.id === m.optionId);
        return (
          <span key={m.n} className="rb-chip">
            <button className="rb-chip-go" onClick={() => onShow(m)} title="Show the marked picture">
              <span className="rb-chip-n">{m.n}</span>
              <span className="rb-chip-name">{on ? optionName(on) : 'Gone from the review'}</span>
            </button>
            <button className="rb-chip-x" disabled={busy} onClick={() => onDraft(removeMark(draft, m.n))} aria-label={`Remove mark ${m.n}`} title={`Remove mark ${m.n}`}>
              <Icon.Close />
            </button>
          </span>
        );
      })}
    </div>
  );
}

// Sending cuts each mark's part out of its still as the page has it
// (cutOut), and a still that's scrolled away or on another option is let go
// (budgeted-picture.tsx). So the marked ones are held here, out of sight.
function MarkedPictures({ review, marks, pictures }: { review: DesignReview; marks: UserMark[]; pictures: Map<string, ReviewPicture> }) {
  const urls = new Set(
    marks.flatMap((m) => {
      const shot = review.options.find((o) => o.id === m.optionId)?.shots[m.shot];
      const url = shot && shot.preview !== false ? pictures.get(shot.src)?.url : undefined;
      return url ? [url] : [];
    }),
  );
  if (!urls.size) return null;
  return (
    <div className="rb-held" aria-hidden>
      {[...urls].map((url) => (
        <SteadyPicture key={url} src={url} />
      ))}
    </div>
  );
}

const isTyping = (target: EventTarget | null) => target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement;

function useMedia(query: string): boolean {
  const subscribe = useCallback(
    (changed: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', changed);
      return () => list.removeEventListener('change', changed);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}

/** Whether a phone's keyboard is up over the page while typing. The pane is
 * kept to what's left above it, as a browser otherwise slides the page
 * under the keyboard instead. */
function useKeyboardUp(board: { current: HTMLElement | null }, typing: boolean): boolean {
  const [up, setUp] = useState(false);
  const full = useRef(0);
  useLayoutEffect(() => {
    const view = window.visualViewport;
    const el = board.current;
    if (!view || !el) return undefined;
    const read = () => {
      // Zoomed in by hand: what's in view says nothing about a keyboard.
      if (view.scale > 1.01) return;
      if (!typing) full.current = view.height;
      const now = typing && window.matchMedia('(pointer: coarse)').matches && full.current - view.height > 120;
      setUp(now);
      if (now) {
        el.style.setProperty('--rb-view-top', `${view.offsetTop}px`);
        el.style.setProperty('--rb-view-height', `${view.height}px`);
      } else {
        el.style.removeProperty('--rb-view-top');
        el.style.removeProperty('--rb-view-height');
      }
    };
    read();
    view.addEventListener('resize', read);
    view.addEventListener('scroll', read);
    return () => {
      view.removeEventListener('resize', read);
      view.removeEventListener('scroll', read);
    };
  }, [board, typing]);
  return up;
}

function focusOnOpen(el: HTMLDivElement | null) {
  if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
}

// The reviews for a thread on Mike's page, reading and answering through Convex.
export default function ThreadReviews({ token, threadId, reviewId, onClose }: { token: string; threadId: string; reviewId: string; onClose: () => void }) {
  const client = useConvex();
  const backend = useMemo(() => convexReviews(client, token, threadId), [client, token, threadId]);
  return <DesignReviews backend={backend} threadId={threadId} reviewId={reviewId} onClose={onClose} />;
}
