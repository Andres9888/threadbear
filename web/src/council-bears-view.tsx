// A running council's bears, sitting behind the message box as if it were
// their table (council-bears.ts). The page's own frames move them, straight
// on the elements, so a council that runs for an hour renders nothing.
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { CouncilBar } from './council-bar';
import { bearOf, doing, pictureOf, poseOf, scene, seated, type Picture, type Pose } from './council-bears';

const FILES = import.meta.glob<string>('../../shared/art/council/*.webp', { eager: true, query: '?url', import: 'default' });
const src = (bear: string, picture: Picture) => FILES[`../../shared/art/council/council_${bear}_${picture}.webp`];

const STILL = '(prefers-reduced-motion: reduce)';

export function CouncilBears({ bar }: { bar: CouncilBar }) {
  const row = seated(bar.models).map((m) => ({ m, bear: bearOf(m.name), pose: poseOf(m) }));
  const root = useRef<HTMLDivElement>(null);
  const poses = useRef<{ pose: Pose; began?: number }[]>([]);
  const [still, setStill] = useState(() => matchMedia(STILL).matches);
  useEffect(() => {
    const query = matchMedia(STILL);
    const changed = () => setStill(query.matches);
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
  }, []);
  // Who sits where and what each is doing, as one string to compare.
  const seats = JSON.stringify(row.map((b) => [b.m.name, b.pose]));
  const before = useRef(new Map<string, { pose: Pose; began?: number }>());
  useEffect(() => {
    const first = before.current.size === 0;
    const now = Number(document.timeline.currentTime) / 1000; // the frames' own clock
    const next = new Map<string, { pose: Pose; began?: number }>();
    poses.current = (JSON.parse(seats) as [string, Pose][]).map(([name, pose]) => {
      // The chair is one of the models again, in a second seat; two of a name go by their order.
      let key = `${name} ${pose === 'judging'}`;
      while (next.has(key)) key += '+';
      const was = before.current.get(key);
      const seat = was?.pose === pose ? was : { pose, ...(first ? {} : { began: now }) };
      next.set(key, seat);
      return seat;
    });
    before.current = next;
  }, [seats]);

  useEffect(() => {
    const el = root.current;
    if (!el || still) return;
    const bears = [...el.querySelectorAll<HTMLElement>('.council-bear-art')];
    const plane = el.querySelector<SVGElement>('.council-plane')!;
    let frame = 0;
    const draw = (ms: number) => {
      frame = requestAnimationFrame(draw);
      const t = ms / 1000;
      const at = scene(poses.current.map(({ pose, began }) => ({ pose, ...(began === undefined ? {} : { since: t - began }) })), t);
      at.bears.forEach((b, i) => {
        const art = bears[i];
        if (!art) return;
        art.style.transform = `translate(${b.dx.toFixed(2)}px, ${b.dy.toFixed(2)}px)`;
        art.classList.toggle('open', b.picture === 'talking');
        art.parentElement!.classList.toggle('talking', at.talking === i);
      });
      const from = at.plane && bears[at.plane.from]?.parentElement;
      const to = at.plane && bears[at.plane.to]?.parentElement;
      if (!at.plane || !from || !to) {
        plane.style.visibility = 'hidden';
        return;
      }
      const base = el.getBoundingClientRect();
      const [a, b] = [from.getBoundingClientRect(), to.getBoundingClientRect()];
      const right = b.left > a.left;
      const start = [a.left + a.width * (right ? 0.8 : 0.2), a.top + a.height * 0.5] as const;
      const end = [b.left + b.width * 0.5, b.top + b.height * 0.42] as const;
      const x = start[0] + (end[0] - start[0]) * at.plane.along - base.left - 13;
      const y = start[1] + (end[1] - start[1]) * at.plane.along - at.plane.lift - base.top - 10;
      plane.style.visibility = 'visible';
      plane.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scaleX(${right ? 1 : -1}) rotate(${at.plane.turn.toFixed(1)}deg)`;
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [seats, still]);

  return (
    <div ref={root} className="council-bears" role="list" aria-label="Council" style={{ '--count': row.length, '--bear': row.length > 3 ? '104px' : '112px' } as CSSProperties}>
      {row.map(({ m, bear, pose }, i) => (
        <div key={i} className="council-seat" role="listitem" aria-label={m.status}>
          <div>
            <div className="council-bear" aria-hidden="true">
              <div className="council-bear-art">
                <img src={src(bear, pictureOf(pose))} alt="" draggable={false} />
                {pose === 'arguing' ? <img className="mouth" src={src(bear, 'talking')} alt="" draggable={false} /> : null}
              </div>
              {pose === 'arguing' && !still ? (
                <svg className="council-bubble" viewBox="0 0 52 39" width="52" height="39">
                  <path fill="#F6EFDC" d="M10 0h32a10 10 0 0 1 10 10v11a10 10 0 0 1-10 10H24L12 39V31H10A10 10 0 0 1 0 21V10A10 10 0 0 1 10 0Z" />
                  <path stroke="#8D8268" strokeWidth="3" strokeLinecap="round" d="M10.5 9.5h25M10.5 15.5h31M10.5 21.5h15" />
                </svg>
              ) : null}
              {pose === 'asleep' && !still ? (
                <>
                  <span className="council-z">z</span>
                  <span className="council-z late">z</span>
                </>
              ) : null}
            </div>
            <div className="council-words" aria-hidden="true">
              <span className="council-name">
                <span className={`council-mark ${m.active ? 'run' : m.out ? 'off' : 'ok'}`} />
                <span>{m.name}</span>
              </span>
              <span className="council-doing">{doing(m)}</span>
            </div>
          </div>
        </div>
      ))}
      <svg className="council-plane" aria-hidden="true" viewBox="0 0 26 20" width="26" height="20">
        <g stroke="#2B2620" strokeWidth="1.5" strokeLinejoin="round">
          <path fill="#FFFDF4" d="M1 9 25 1 17 19 11 13Z" />
          <path fill="#D9D2BD" d="M25 1 11 13v5l3-3Z" />
        </g>
      </svg>
    </div>
  );
}
