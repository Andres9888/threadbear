// Unified Desktop-faithful transcript renderer, shared by private threads
// (App.tsx) and public shared threads (share.tsx) so both always match the
// Mac app's look (desktop/gpui/src/rows.rs).
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { EditedDrafts, MessageText, Pictures, PlanCard, picturesByRow, ToolRun, Worked, type PageMessage, type Picture } from './messages';
import { splitEdited } from './draft';
import { foldedMessage } from './folded-message';
import { FoldedLine } from './folded-line';
import { scheduleCard, sender } from './format';
import { pastedOf } from './picture-chips';
import { go } from './route';
import { ReviewRow } from './review-row';
import type { LabReviewLedger } from './lab-review';
import { duration, gapLabel, startsTurn, type Item } from './turns';
import * as Icon from './icons';

export type TranscriptRowsProps = {
  items: Item<PageMessage>[];
  messages: PageMessage[];
  pictures: Picture[];
  busy: boolean;
  openingSeq?: number;
  // Private thread capabilities (omitted on public shared pages).
  toolSource?: { token: string; threadId: string };
  threadPath?: (id: string) => string;
  resolveThreadId?: (id: string) => string | undefined;
  buttonFor?: (m: PageMessage) => (id: string, title: ReactNode) => ReactNode;
  review?: LabReviewLedger;
  reviewAt?: number;
  // On public shared links, surface pictures taken during folded work below
  // the turn's reply and show quiet per-turn durations like Desktop footers.
  showWorkPictures?: boolean;
  showTurnDurations?: boolean;
};

function collectSeqs(item: Item<PageMessage>): number[] {
  if (item.kind === 'message' || item.kind === 'note') return [item.m.seq];
  if (item.kind === 'tools') return item.items.map((m) => m.seq);
  if (item.kind === 'gap') return [];
  return item.items.flatMap(collectSeqs);
}

// Index of the last turn starter in `items`, so we know which top-level items
// belong to the currently running turn when `busy` is true.
function lastTurnStartIndex(items: Item<PageMessage>[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === 'message' && startsTurn(item.m)) return i;
  }
  return 0;
}

// Maps each turn's final assistant message seq to its duration in ms, and any
// unreferenced pictures from that turn's folded work (for public shares).
function mapTurnMeta(items: Item<PageMessage>[], after: Map<number, Picture[]>) {
  const durations = new Map<number, number>();
  const workPics = new Map<number, Picture[]>();
  let starterAt: number | undefined;
  let lastReplySeq: number | undefined;
  let lastReplyAt: number | undefined;
  let pendingPics: Picture[] = [];

  const flush = () => {
    if (lastReplySeq !== undefined) {
      if (starterAt !== undefined && lastReplyAt !== undefined) {
        const ms = lastReplyAt - starterAt;
        if (Number.isFinite(ms) && ms >= 1000) durations.set(lastReplySeq, ms);
      }
      if (pendingPics.length) workPics.set(lastReplySeq, pendingPics);
    }
    starterAt = undefined;
    lastReplySeq = undefined;
    lastReplyAt = undefined;
    pendingPics = [];
  };

  for (const item of items) {
    if (item.kind === 'message' && startsTurn(item.m)) {
      flush();
      const parsed = Date.parse(item.m.at);
      starterAt = Number.isFinite(parsed) ? parsed : undefined;
      continue;
    }
    if (item.kind === 'worked') {
      pendingPics.push(...collectSeqs(item).flatMap((seq) => after.get(seq) ?? []));
      continue;
    }
    if (item.kind === 'message' && item.m.role === 'assistant') {
      lastReplySeq = item.m.seq;
      const parsed = Date.parse(item.m.at);
      lastReplyAt = Number.isFinite(parsed) ? parsed : undefined;
    }
  }
  flush();
  return { durations, workPics };
}

export function TranscriptRows({
  items,
  messages,
  pictures,
  busy,
  openingSeq,
  toolSource,
  threadPath,
  resolveThreadId,
  buttonFor,
  review,
  reviewAt,
  showWorkPictures = false,
  showTurnDurations = false,
}: TranscriptRowsProps) {
  const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set());
  const toggleOpen = (seq: number) =>
    setOpened((was) => {
      const next = new Set(was);
      if (!next.delete(seq)) next.add(seq);
      return next;
    });

  const inText = useMemo(() => new Map(pictures.filter((p) => p.src).map((p) => [p.src!, p.url])), [pictures]);
  const after = useMemo(() => picturesByRow(messages, pictures), [messages, pictures]);
  const liveFrom = useMemo(() => (busy ? lastTurnStartIndex(items) : items.length), [items, busy]);
  const turnMeta = useMemo(() => mapTurnMeta(items, after), [items, after]);

  const renderItem = (item: Item<PageMessage>, index: number, inWorked: boolean): ReactNode => {
    if (item.kind === 'worked') {
      return (
        <div key={`w${item.key}`} className="row-work" data-seq={item.key}>
          <Worked ms={item.ms}>
            {item.items.map((w, wi) =>
              w.kind === 'tools' ? <ToolRun key={w.items[0]!.seq} items={w.items} open source={toolSource} /> : renderItem(w, wi, true),
            )}
          </Worked>
        </div>
      );
    }
    if (item.kind === 'tools') {
      const collapsed = !inWorked && index < liveFrom;
      const pics = item.items.flatMap((m) => after.get(m.seq) ?? []);
      return (
        <div key={item.items[0]!.seq} className="row-work" data-seq={item.items[0]!.seq}>
          <ToolRun items={item.items} open={inWorked} collapsed={collapsed} source={toolSource} />
          {!collapsed && pics.length ? <Pictures items={pics} /> : null}
        </div>
      );
    }
    if (item.kind === 'gap') {
      return (
        <div key={`g${item.gap.seq}`} className="turn-gap" data-seq={item.gap.seq}>
          <span>{gapLabel(item.gap)}</span>
        </div>
      );
    }
    const m = item.m;
    if (item.kind === 'note') {
      return (
        <div key={m.seq} className="login-note" data-seq={m.seq}>
          {m.text}
        </div>
      );
    }

    const folded = m.seq === openingSeq ? undefined : foldedMessage(m);
    if (!inWorked && folded && !opened.has(m.seq)) {
      return (
        <Fragment key={m.seq}>
          {m.seq === reviewAt && review ? <ReviewRow review={review} threadPath={threadPath ?? ((id) => `/t/${id}`)} /> : null}
          <div data-seq={m.seq}>
            <FoldedLine folded={folded} onOpen={() => toggleOpen(m.seq)} fullId={resolveThreadId ?? (() => undefined)} />
          </div>
        </Fragment>
      );
    }

    const foldBack = !inWorked && folded ? () => toggleOpen(m.seq) : undefined;

    // A schedule's message: Desktop left-aligned card with clock icon.
    const card = scheduleCard(m);
    if (card) {
      return (
        <Fragment key={m.seq}>
          {m.seq === reviewAt && review ? <ReviewRow review={review} threadPath={threadPath ?? ((id) => `/t/${id}`)} /> : null}
          <div className="msg msg-card" data-seq={m.seq}>
            {foldBack ? (
              <button type="button" className="msg-card-head fold-back" onClick={foldBack} title="Fold to one line">
                <Icon.Clock />
                <span>{card.label}</span>
                <Icon.ChevronDown />
              </button>
            ) : (
              <div className="msg-card-head">
                <Icon.Clock />
                <span>{card.label}</span>
              </div>
            )}
            {card.body ? <MessageText text={card.body} pictures={inText} seq={m.seq} rows={messages} threadPath={threadPath} /> : null}
            <Pictures items={after.get(m.seq) ?? []} />
          </div>
        </Fragment>
      );
    }

    // Another thread's agent message or move note: Desktop left-aligned card
    // (never a right-aligned user bubble).
    const from = sender(m);
    if (from) {
      const targetId = from.threadId ? (resolveThreadId?.(from.threadId) ?? from.threadId) : undefined;
      const chip =
        from.kind === 'agent' ? (
          targetId && threadPath ? (
            <a
              className="thread-chip"
              href={threadPath(targetId)}
              onClick={(e) => {
                e.stopPropagation();
                if (e.metaKey || e.ctrlKey) return;
                e.preventDefault();
                go(threadPath(targetId));
              }}
            >
              {from.who}
            </a>
          ) : (
            <span className="thread-chip">{from.who}</span>
          )
        ) : (
          <span>{from.who}</span>
        );
      return (
        <Fragment key={m.seq}>
          {m.seq === reviewAt && review ? <ReviewRow review={review} threadPath={threadPath ?? ((id) => `/t/${id}`)} /> : null}
          <div className="msg msg-card" data-seq={m.seq}>
            {foldBack ? (
              <button type="button" className="msg-card-head fold-back" onClick={foldBack} title="Fold to one line">
                {from.kind === 'agent' ? <Icon.TurnDownRight /> : null}
                {chip}
                <Icon.ChevronDown />
              </button>
            ) : (
              <div className="msg-card-head">
                {from.kind === 'agent' ? <Icon.TurnDownRight /> : null}
                {chip}
              </div>
            )}
            {from.body ? <MessageText text={from.body} pictures={inText} seq={m.seq} rows={messages} threadPath={threadPath} /> : null}
            <Pictures items={after.get(m.seq) ?? []} />
          </div>
        </Fragment>
      );
    }

    // Runner-generated system messages shown outside a fold: Desktop's quiet
    // centred note, never a user bubble.
    if (m.role === 'user' && m.origin === 'runner') {
      const body = m.text.trim();
      return (
        <div key={m.seq} className="runner-note" data-seq={m.seq}>
          <div className="runner-note-head">From Threadbear</div>
          {body ? <div className="runner-note-body">{body}</div> : null}
        </div>
      );
    }

    // Mike's / user's own message: right-aligned accent-tinted Desktop bubble.
    if (m.role === 'user') {
      const edited = splitEdited(m.text);
      const shownText = edited ? edited.words : m.text;
      const pasted = pastedOf(pictures, m.seq, shownText);
      const userOrigin = m.origin && m.origin !== 'user' && m.origin !== 'phone' ? originLabel(m.origin) : undefined;
      return (
        <Fragment key={m.seq}>
          {m.seq === reviewAt && review ? <ReviewRow review={review} threadPath={threadPath ?? ((id) => `/t/${id}`)} /> : null}
          <div className="msg user" data-seq={m.seq}>
            {userOrigin ? <div className="origin">{userOrigin}</div> : null}
            {!edited || shownText.trim() ? (
              <div className="user-bubble">
                <MessageText text={shownText} pictures={inText} seq={m.seq} rows={messages} threadPath={threadPath} pictureChips pasted={pasted.byNumber} />
                {edited ? <EditedDrafts drafts={edited.drafts} /> : null}
              </div>
            ) : (
              <div className="user-bubble">
                <EditedDrafts drafts={edited.drafts} />
              </div>
            )}
            <Pictures items={[...(after.get(m.seq) ?? []), ...pasted.unplaced]} />
          </div>
        </Fragment>
      );
    }

    // Assistant reply: Desktop reading column (780px spine, 1160px wide tables).
    const extraWorkPics = !inWorked && showWorkPictures ? (turnMeta.workPics.get(m.seq) ?? []) : [];
    const turnMs = !inWorked && showTurnDurations ? turnMeta.durations.get(m.seq) : undefined;
    const isLastLiveReply = busy && index >= liveFrom;

    return (
      <Fragment key={m.seq}>
        {m.seq === reviewAt && review ? <ReviewRow review={review} threadPath={threadPath ?? ((id) => `/t/${id}`)} /> : null}
        <div className="msg assistant" data-seq={m.seq}>
          {m.plan ? (
            <PlanCard m={m} pictures={inText} rows={messages} threadPath={threadPath} button={buttonFor?.(m)} />
          ) : (
            <MessageText text={m.text} pictures={inText} seq={m.seq} rows={messages} threadPath={threadPath} button={buttonFor?.(m)} />
          )}
          <Pictures items={[...(after.get(m.seq) ?? []), ...extraWorkPics]} />
        </div>
        {turnMs !== undefined && !isLastLiveReply ? <div className="meta">{duration(turnMs)}</div> : null}
      </Fragment>
    );
  };

  return <>{items.map((item, i) => renderItem(item, i, false))}</>;
}

function originLabel(origin: string): string {
  return origin === 'schedule' ? 'Scheduled' : origin === 'runner' ? 'From Threadbear' : origin === 'agent' ? 'From another thread' : origin;
}
