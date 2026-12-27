// The website review's options along the bottom (review-board.tsx): small
// pictures to show one, each with a ring to pick it. A review that asks
// several questions has them a question at a time on a phone, with a numbered
// button for each, and on a wide screen as a row for every question, as the
// desktop's answer tray (desktop/gpui/src/review_window/pane.rs).
import { useEffect, useRef, useState } from 'react';
import * as Icon from './icons';
import { Pop } from './menu';
import type { ReviewPicture } from './review-backend';
import { answerTo, isPending, isRecommended, optionName, picks, toggleSkip, type Answer, type DesignReview, type OptionGroup, type ReviewDraft, type ReviewOption } from './review-model';
import { SteadyPicture } from './steady-picture';

type TrayProps = {
  review: DesignReview;
  groups: OptionGroup[];
  draft: ReviewDraft;
  pictures: Map<string, ReviewPicture>;
  currentId: string;
  busy: boolean;
  onShow: (optionId: string) => void;
  onPick: (optionId: string) => void;
  onDraft: (draft: ReviewDraft) => void;
};

/** What the options with no question are under, beside ones that have one. */
const groupName = (g: OptionGroup) => g.question ?? 'Also here';
const groupWords = (g: OptionGroup, a: Answer) => (a.kind === 'open' ? (g.question === undefined ? '' : 'Pick one') : a.words);
const groupOf = (groups: OptionGroup[], id: string) => groups.find((g) => g.options.some((o) => o.id === id)) ?? groups[0]!;

/** One question's options at a time, with a button for each question. */
export function NarrowTray(props: TrayProps & { onQuestion: (group: OptionGroup) => void }) {
  const { review, groups, draft, currentId, onQuestion } = props;
  const group = groupOf(groups, currentId);
  const dots = useCurrentInView(groupName(group));
  const words = groupWords(group, answerTo(draft, review, group.question));
  return (
    <>
      {groups.length > 1 ? (
        <div className="rb-question">
          <b>{groupName(group)}</b>
          <span title={words}>{words}</span>
          <div className="rb-dots" ref={dots}>
            {groups.map((g, i) => {
              const answer = answerTo(draft, review, g.question);
              const on = g === group;
              const says = groupWords(g, answer);
              return (
                <button key={i} className={`${on ? 'on' : ''} ${answer.kind === 'open' ? '' : 'answered'}`} aria-current={on || undefined} onClick={() => onQuestion(g)} aria-label={`${groupName(g)}${says ? `: ${says}` : ''}`} title={`Show ${groupName(g)}`}>
                  {answer.kind === 'open' ? i + 1 : <Icon.Check />}
                </button>
              );
            })}
          </div>
          <SkipMenu {...props} group={group} />
        </div>
      ) : null}
      <Strip {...props} options={group.options} />
    </>
  );
}

/** Every question as a row of its own: its name and answer, its options, and ⋯. */
export function WideTray(props: TrayProps) {
  const { review, groups, draft, currentId } = props;
  const group = groupOf(groups, currentId);
  const rows = useCurrentInView(groupName(group));
  if (groups.length < 2) return <Strip {...props} options={group.options} />;
  return (
    <div className="rb-rows" ref={rows}>
      {groups.map((g, i) => {
        const answer = answerTo(draft, review, g.question);
        const words = groupWords(g, answer);
        return (
          <div key={i} className={`rb-row${g === group ? ' on' : ''}`} role="group" aria-label={groupName(g)} aria-current={g === group || undefined}>
            <div className="rb-row-name">
              <b title={groupName(g)}>{groupName(g)}</b>
              <span className={answer.kind} title={words}>
                {words}
              </span>
            </div>
            <Strip {...props} options={g.options} />
            <SkipMenu {...props} group={g} />
          </div>
        );
      })}
    </div>
  );
}

/** ⋯: None of these, or Decide later, for one question. */
function SkipMenu({ review, group, draft, busy, onDraft }: TrayProps & { group: OptionGroup }) {
  const { question } = group;
  if (!review.perQuestion || !isPending(review)) return null;
  if (question === undefined) return <span className="rb-more-space" />;
  const { kind } = answerTo(draft, review, question);
  const item = (how: 'noneFor' | 'later', name: string, title: string, on: boolean, close: () => void) => (
    <button
      disabled={busy}
      aria-pressed={on}
      title={title}
      onClick={() => {
        close();
        onDraft(toggleSkip(draft, review, question, how));
      }}
    >
      <span className="menu-label">{name}</span>
      {on ? <Icon.Check /> : null}
    </button>
  );
  return (
    <Pop title={`None of these, or decide later, for ${question}`} icon={<Icon.More />} summaryClass="rb-more" float>
      {(close) => (
        <>
          {item('noneFor', 'None of these', 'Tell the agent none of them work', kind === 'none', close)}
          {item('later', 'Decide later', 'Answer the rest now, this one later', kind === 'later', close)}
        </>
      )}
    </Pop>
  );
}

function Strip({ review, draft, pictures, currentId, busy, options, onShow, onPick }: TrayProps & { options: ReviewOption[] }) {
  const strip = useCurrentInView(options.some((o) => o.id === currentId) ? currentId : undefined);
  const chosen = picks(draft);
  const pending = isPending(review);
  return (
    <div className="rb-strip" ref={strip}>
      {options.map((o) => {
        const name = optionName(o);
        const picked = chosen.has(o.id);
        const on = o.id === currentId;
        const still = o.shots[0]?.preview === false ? undefined : pictures.get(o.shots[0]?.src ?? '')?.url;
        return (
          <div key={o.id} className={`rb-thumb${on ? ' on' : ''}${picked ? ' picked' : ''}`} aria-current={on || undefined}>
            <button className="rb-thumb-show" onClick={() => onShow(o.id)} title={`Show ${name}`} aria-label={`Show ${name}${isRecommended(review, o) ? ', recommended' : ''}${o.reference ? ', for reference' : ''}`}>
              <span className="rb-thumb-picture">{still ? <ThumbPicture key={still} url={still} /> : <Icon.Photo />}</span>
              <span className="rb-thumb-name">
                {isRecommended(review, o) ? <span className="rb-star">★ </span> : null}
                {name}
              </span>
            </button>
            {o.reference ? null : pending ? (
              <button className="rb-ring" disabled={busy} onClick={() => onPick(o.id)} aria-pressed={picked} aria-label={`Pick ${name}`} title={picked ? `Take back ${name}` : `Pick ${name}`}>
                <i>{picked ? <Icon.Check /> : null}</i>
              </button>
            ) : picked ? (
              <span className="rb-ring" role="img" aria-label={`${name} was picked`} title="Picked">
                <i>
                  <Icon.Check />
                </i>
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

// Drawn once into a small canvas, then the picture is let go: a dozen
// full-size stills held for their thumbnails would use up the page's
// picture budget (budgeted-picture.tsx) and leave none for the big one.
function ThumbPicture({ url }: { url: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<'loading' | 'drawn' | 'failed'>('loading');
  return (
    <>
      <canvas ref={canvas} width={312} height={186} aria-hidden />
      {state === 'failed' ? <Icon.Photo /> : null}
      {state === 'loading' ? (
        <SteadyPicture
          src={url}
          onGiveUp={() => setState('failed')}
          onLoad={(e) => {
            const img = e.currentTarget;
            const c = canvas.current;
            const ctx = c?.getContext('2d');
            if (!c || !ctx) return;
            const k = Math.max(c.width / img.naturalWidth, c.height / img.naturalHeight);
            ctx.imageSmoothingQuality = 'high';
            // Filled, keeping the top: that's where a tall page or a phone's screen says what it is.
            ctx.drawImage(img, (c.width - img.naturalWidth * k) / 2, 0, img.naturalWidth * k, img.naturalHeight * k);
            setState('drawn');
          }}
        />
      ) : null}
    </>
  );
}

/** Scrolls a list so its current one shows, whenever which one that is changes. */
function useCurrentInView(current: string | undefined) {
  const list = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    const el = list.current;
    const at = el?.querySelector<HTMLElement>(':scope > [aria-current]');
    if (!el || !at || current === undefined) return;
    const box = el.getBoundingClientRect();
    const r = at.getBoundingClientRect();
    // Past the edge, or tight to it: far enough in that the next one peeks out.
    const by = (from: number, to: number, start: number, end: number, room: number) => (from < start + room ? from - start - room : to > end - room ? to - end + room : 0);
    const roomX = Math.min(40, Math.max(0, (box.width - r.width) / 2));
    el.scrollBy({ left: by(r.left, r.right, box.left, box.right, roomX), top: by(r.top, r.bottom, box.top, box.bottom, 0), behavior: first.current ? 'instant' : 'smooth' });
    first.current = false;
  }, [current]);
  return list;
}
