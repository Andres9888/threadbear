// One shot of a review's option on the website (review-board.tsx): its
// picture at its own shape with the agent's and the browser's marks over it,
// a clip or sound to play in place, and the agent's words under it.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import * as Icon from './icons';
import { MessageText } from './messages';
import type { ReviewPicture } from './review-backend';
import { finishDrawing, markStrokes, part, pathData, seedOf, standard, swipeStroke, through, type AgentMark, type Point, type Rect, type ReviewShot, type Tool, type UserMark } from './review-model';
import { SteadyPicture } from './steady-picture';

// The agent's three inks, as the desktop draws them.
const INK: Record<string, string> = { yellow: '#F3B01C', green: '#6FD08C', rose: '#F07A9A' };
const inkOf = (ink?: string) => INK[ink ?? ''] ?? INK.yellow!;

/** The browser's own highlighter, across. */
const MARKER = 22;

type Size = { w: number; h: number };
export type Drawn = Pick<UserMark, 'kind' | 'box' | 'path'>;

function formatTime(secs: number): string {
  const s = Number.isFinite(secs) ? Math.max(0, Math.floor(secs)) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function Shot({
  option,
  index,
  count,
  shot,
  name,
  pictures,
  marksOn,
  mine,
  tool,
  active,
  words,
  onActive,
  onOpen,
  onDraw,
  registerToggle,
}: {
  /** Its option's place in the review, for the marks' wobble. */
  option: number;
  index: number;
  count: number;
  shot: ReviewShot;
  /** Its option's name. */
  name: string;
  pictures: Map<string, ReviewPicture>;
  marksOn: boolean;
  /** The browser's own marks on it. */
  mine: UserMark[];
  /** Set while the browser's marker is on. */
  tool?: Tool;
  /** It's the clip or sound that was started. */
  active: boolean;
  /** What goes under it, after the notes that point at it. */
  words: string[];
  onActive: (index: number | undefined) => void;
  onOpen: (picture: { url: string; label: string; width?: number; height?: number }) => void;
  onDraw: (index: number, mark: Drawn) => void;
  /** Hands over its play-or-pause, for Space. */
  registerToggle: (index: number, toggle: (() => void) | undefined) => void;
}) {
  const picture = pictures.get(shot.src);
  const mediaUrl = shot.media ? pictures.get(shot.media)?.url : undefined;
  const [decoded, setDecoded] = useState<Size>();
  // The line pointed at, and with the marks off the one tapped.
  const [hovered, setHovered] = useState<number>();
  const [tapped, setTapped] = useState<number>();
  const box = useRef<HTMLDivElement>(null);
  const drewAt = useRef(-Infinity);
  const size = useElementSize(box);

  const isVideo = shot.kind === 'video';
  const isAudio = shot.kind === 'audio';
  const isPage = shot.kind === 'page';
  const width = picture?.width ?? decoded?.w;
  const height = picture?.height ?? decoded?.h;
  const aspect = width && height ? width / height : 16 / 10;
  const marks = shot.marks ?? [];
  const caption = shot.title ?? (count > 1 ? `${index + 1} of ${count}` : undefined);
  const label = `${name}${caption ? `, ${caption}` : ''}${isVideo ? ', video' : isAudio ? ', sound' : isPage ? ', page' : ''}`;
  const showing = active && isVideo && !!mediaUrl;
  const hot = hovered ?? (marksOn ? undefined : tapped);

  return (
    <section className="rb-shot" data-shot={index} style={{ '--aspect': aspect } as CSSProperties}>
      {caption ? <div className="rb-caption">{caption}</div> : null}
      <div
        ref={box}
        className="rb-pic"
        role="group"
        aria-label={label}
        onClickCapture={(e) => {
          // The click that ends a pin's tap comes once the marker is off, and would open the picture under it.
          if (e.timeStamp - drewAt.current < 250) e.stopPropagation();
          drewAt.current = -Infinity;
        }}
      >
        <Still picture={picture} preview={shot.preview !== false} onSize={(w, h) => setDecoded((d) => (d?.w === w && d.h === h ? d : { w, h }))} />
        {picture && shot.preview !== false && !isVideo && !isAudio ? (
          <button className="rb-open" onClick={() => onOpen({ url: picture.url, label, width, height })} aria-label={`${label}, full screen`} title="Look closer" />
        ) : null}
        {isVideo && mediaUrl ? <Clip url={mediaUrl} label={label} index={index} active={active} onActive={onActive} registerToggle={registerToggle} /> : null}
        {size.w > 0 && !showing ? (
          <>
            <AgentInk marks={marks} on={marksOn} hot={hot} size={size} seed={(i) => seedOf(option, index, i)} />
            <OwnMarks marks={mine} size={size} />
          </>
        ) : null}
        {tool && !showing ? (
          <DrawOver
            tool={tool}
            size={size}
            onDraw={(mark, atMs) => {
              drewAt.current = atMs;
              onDraw(index, mark);
            }}
          />
        ) : null}
      </div>
      {isAudio && mediaUrl ? <Sound url={mediaUrl} label={label} index={index} active={active} onActive={onActive} registerToggle={registerToggle} /> : null}
      {(isVideo || isAudio) && !mediaUrl ? (
        <p className="rb-faint">{shot.media ? `The ${isVideo ? 'video' : 'sound'} is on its way from the Mac.` : `Open it on the Mac to ${isVideo ? 'play the video' : 'hear it'}.`}</p>
      ) : null}
      {marks.map((m, i) =>
        m.note ? (
          <PointedNote
            key={i}
            ink={inkOf(m.ink)}
            marksOn={marksOn}
            on={hot === i}
            onHover={(over) => setHovered((h) => (over ? i : h === i ? undefined : h))}
            onTap={() => setTapped((t) => (t === i ? undefined : i))}
          >
            {m.note}
          </PointedNote>
        ) : null,
      )}
      {words.map((text, i) => (
        <div key={i} className="rb-words">
          <MessageText text={text} />
        </div>
      ))}
    </section>
  );
}

/** A note on part of the picture, led by a ring in its mark's ink. With the marks off, tapping it shows its mark. */
function PointedNote({ ink, marksOn, on, onHover, onTap, children }: { ink: string; marksOn: boolean; on: boolean; onHover: (over: boolean) => void; onTap: () => void; children: ReactNode }) {
  const hover = {
    onPointerEnter: (e: ReactPointerEvent) => e.pointerType === 'mouse' && onHover(true),
    onPointerLeave: () => onHover(false),
  };
  const inside = (
    <>
      <span className="rb-ink-ring" aria-hidden />
      <span>{children}</span>
    </>
  );
  const className = `rb-pointed${on ? ' hot' : ''}`;
  const style = { '--ink': ink } as CSSProperties;
  if (marksOn) {
    return (
      <p className={className} style={style} title="Shows which mark this is" {...hover}>
        {inside}
      </p>
    );
  }
  return (
    <button className={className} style={style} title="Shows where on the picture this is" aria-pressed={on} onClick={onTap} {...hover}>
      {inside}
    </button>
  );
}

function Still({ picture, preview, onSize }: { picture?: ReviewPicture; preview: boolean; onSize: (w: number, h: number) => void }) {
  if (!preview) return <div className="rb-still-note">No preview here. Open it on the Mac.</div>;
  if (!picture) {
    return (
      <div className="rb-still-note">
        <span className="spinner rb-big-spin" />
        The preview is on its way from the Mac.
      </div>
    );
  }
  return <LoadedStill key={picture.url} url={picture.url} onSize={onSize} />;
}

function LoadedStill({ url, onSize }: { url: string; onSize: (w: number, h: number) => void }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <div className="rb-still-note">Couldn’t load this picture.</div>;
  return (
    <>
      {/* Under the picture, so it shows again while one that was scrolled away comes back. */}
      <span className="spinner rb-big-spin" />
      <SteadyPicture
        className="rb-still"
        src={url}
        onGiveUp={() => setFailed(true)}
        onLoad={(e) => onSize(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
      />
    </>
  );
}

// ------------------------------------------------------------ the marks over a picture

function AgentInk({ marks, on, hot, size, seed }: { marks: AgentMark[]; on: boolean; hot?: number; size: Size; seed: (mark: number) => number }) {
  const frame: Rect = { x: 0, y: 0, ...size };
  return (
    <svg className="rb-ink" width={size.w} height={size.h} aria-hidden>
      {marks.map((m, i) => {
        if (!on && hot !== i) return null;
        const strokes = markStrokes(frame, m, seed(i));
        if (!strokes.length) return null;
        const swipe = m.kind === 'highlight';
        const faint = hot !== undefined && hot !== i;
        return (
          <path
            key={i}
            d={pathData(strokes)}
            className={swipe ? 'rb-swipe' : 'rb-line'}
            stroke={inkOf(m.ink)}
            style={{ opacity: (swipe ? 0.3 : 1) * (faint ? 0.25 : 1), ...(swipe ? { strokeWidth: Math.abs(part(frame, m.box).h) * 1.05 } : {}) }}
          />
        );
      })}
    </svg>
  );
}

function OwnMarks({ marks, size }: { marks: UserMark[]; size: Size }) {
  const placed = marks.map((m) => ({
    m,
    at: standard(part({ x: 0, y: 0, ...size }, m.box)),
    points: (m.path ?? []).flatMap(([x, y]) => (x === undefined || y === undefined ? [] : [{ x: x * size.w, y: y * size.h }])),
  }));
  return (
    <>
      <svg className="rb-ink" width={size.w} height={size.h} aria-hidden>
        {placed.map(({ m, at, points }) => {
          const stroke = points.length > 1 ? through(points) : undefined;
          if (m.kind === 'pin') return null;
          if (m.kind === 'highlight') return <path key={m.n} className="rb-mine-swipe" d={pathData([stroke ?? swipeStroke(at)])} style={{ strokeWidth: Math.max(4, at.h * 0.85) }} />;
          if (stroke) return <path key={m.n} className="rb-mine" d={pathData([stroke])} />;
          return <ellipse key={m.n} className="rb-mine" cx={at.x + at.w / 2} cy={at.y + at.h / 2} rx={at.w / 2} ry={at.h / 2} />;
        })}
      </svg>
      {placed.map(({ m, at }) => (
        <div key={m.n} className={`rb-badge ${m.kind === 'pin' ? 'pin' : ''}`} style={{ left: at.x - 13, top: at.y - (m.kind === 'pin' ? 26 : 13) }} aria-hidden>
          {m.n}
        </div>
      ))}
    </>
  );
}

/** Takes one finger's stroke over a picture. A second finger, or the system taking the touch away, drops it. */
function DrawOver({ tool, size, onDraw }: { tool: Tool; size: Size; onDraw: (mark: Drawn, atMs: number) => void }) {
  const [points, setPoints] = useState<Point[]>([]);
  const stroke = useRef<{ id: number; points: Point[] } | undefined>(undefined);
  const down = useRef(new Set<number>());
  const local = (e: ReactPointerEvent): Point => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const drop = () => {
    stroke.current = undefined;
    setPoints([]);
  };
  const onEnd = (e: ReactPointerEvent) => {
    down.current.delete(e.pointerId);
    const s = stroke.current;
    if (s?.id !== e.pointerId) return;
    drop();
    const mark = e.type === 'pointercancel' ? undefined : finishDrawing(tool, s.points, size, MARKER / 2);
    if (mark) onDraw(mark, e.timeStamp);
  };
  return (
    <div
      className="rb-draw"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        down.current.add(e.pointerId);
        if (down.current.size > 1) {
          drop();
          return;
        }
        e.currentTarget.setPointerCapture(e.pointerId);
        stroke.current = { id: e.pointerId, points: [local(e)] };
      }}
      onPointerMove={(e) => {
        const s = stroke.current;
        if (s?.id !== e.pointerId || tool === 'pin' || s.points.length >= 400) return;
        const p = local(e);
        const last = s.points.at(-1)!;
        if (Math.hypot(p.x - last.x, p.y - last.y) < 3) return;
        s.points = [...s.points, p];
        setPoints(s.points);
      }}
      onPointerUp={onEnd}
      onPointerCancel={onEnd}
    >
      {points.length > 1 ? (
        <svg className="rb-ink" width={size.w} height={size.h} aria-hidden>
          <path className={tool === 'highlight' ? 'rb-mine-swipe' : 'rb-mine'} d={pathData([through(points)])} style={tool === 'highlight' ? { strokeWidth: MARKER } : undefined} />
        </svg>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------ playing in place

type PlayerProps = { url: string; label: string; index: number; active: boolean; onActive: (index: number | undefined) => void; registerToggle: (index: number, toggle: (() => void) | undefined) => void };

/** Keeps a player's play-or-pause handed over while it's on the page. */
function useToggle({ index, registerToggle }: PlayerProps, toggle: () => void) {
  useEffect(() => {
    registerToggle(index, toggle);
    return () => registerToggle(index, undefined);
  });
}

function Clip(props: PlayerProps) {
  const { url, label, index, active, onActive } = props;
  const el = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const start = () => {
    setState('loading');
    onActive(index);
  };
  useToggle(props, () => {
    const video = el.current;
    if (!video) start();
    else if (video.paused) void video.play().catch(() => setState('failed'));
    else video.pause();
  });
  if (!active) {
    return (
      <button className="rb-play" onClick={start} aria-label={`Play ${label}`} title="Play (Space)">
        <span>
          <Icon.Play />
        </span>
      </button>
    );
  }
  if (state === 'failed') return <div className="rb-still-note over">Couldn’t play this. Open it on the Mac.</div>;
  return (
    <>
      <video ref={el} className="rb-video" src={url} controls autoPlay loop playsInline aria-label={label} onLoadedData={() => setState('ready')} onError={() => setState('failed')} />
      {state === 'loading' ? <span className="spinner rb-big-spin over" /> : null}
    </>
  );
}

function Sound(props: PlayerProps) {
  const { url, label, index, active, onActive } = props;
  const el = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  // Another clip or sound was started.
  useEffect(() => {
    if (!active) el.current?.pause();
  }, [active]);
  const toggle = () => {
    const audio = el.current;
    if (!audio) return;
    if (!audio.paused) {
      audio.pause();
      return;
    }
    onActive(index);
    setPlaying(true);
    // A pause before it got going isn't a failure.
    void audio.play().catch((e: unknown) => {
      setPlaying(false);
      if (!(e instanceof DOMException && e.name === 'AbortError')) setFailed(true);
    });
  };
  useToggle(props, toggle);
  const seek = (secs: number) => {
    if (!el.current || !duration) return;
    el.current.currentTime = Math.min(duration, Math.max(0, secs));
    setTime(el.current.currentTime);
  };
  if (failed) return <p className="rb-faint">Couldn’t play this. Open it on the Mac.</p>;
  return (
    <div className="rb-sound">
      <audio
        ref={el}
        src={url}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)}
        onError={() => setFailed(true)}
      />
      <button className="rb-round" onClick={toggle} aria-label={`${playing ? 'Pause' : 'Play'} ${label}`} title={playing ? 'Pause (Space)' : 'Play (Space)'}>
        {playing ? <Icon.Pause /> : <Icon.Play />}
      </button>
      <input
        className="rb-sound-track"
        type="range"
        min={0}
        max={duration || 1}
        step="any"
        value={Math.min(time, duration || 1)}
        disabled={!duration}
        onChange={(e) => seek(Number(e.target.value))}
        aria-label={`Where ${label} is up to`}
        title="Drag to move through it"
      />
      <span className="rb-sound-time">{formatTime(playing || time ? time : duration)}</span>
    </div>
  );
}

function useElementSize(ref: { current: HTMLElement | null }): Size {
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const read = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref]);
  return size;
}
