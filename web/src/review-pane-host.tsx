// A design review beside the thread (the reviewPane experiment,
// runner/src/experiments/reviewPane.md): one option at a time, its pictures,
// pages, clips and sounds one under the other, and the agent's notes under
// each. A note that points at part of a picture has a ring in its ink's
// colour, the same colour its mark is drawn in on the picture; with the marks
// switched off a mark shows only while its note is pointed at (Mike, 4 Dec
// 2026). Runs in the same sealed web view as the comparison board
// (desktop/gpui/src/review_window/html_canvas.rs), with the same bridge:
//   Host -> Pane: window.__tbCanvas.sync(payload)
//   Pane -> Host: { type: 'ready' }, { type: 'at', option, shot, time? }
import { StrictMode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { markStrokes, part, pathData, seedOf, type AgentMark, type DesignReview, type ReviewOption, type ReviewShot } from './review-model';
import './review-pane.css';

type HostPicture = { src: string; url: string; width?: number; height?: number; cardUrl?: string };

type PaneSync = {
  review: DesignReview;
  pictures: HostPicture[];
  theme: 'dark' | 'light';
  /** The app's own colours, so the page sits in the pane without a seam. */
  colors?: { text?: string; quiet?: string; hairline?: string; fill?: string };
  /** Which option is showing. */
  option: number;
  /** Whether the agent's marks are drawn all the time, or only for a note pointed at. */
  marks: boolean;
  liveHtml: boolean;
};

type NativeBridge = {
  webkit?: { messageHandlers?: { threadbear?: { postMessage: (msg: unknown) => void } } };
  chrome?: { webview?: { postMessage: (msg: unknown) => void } };
  ThreadbearAndroid?: { postMessage: (json: string) => void };
};

function postToHost(msg: Record<string, unknown>): void {
  const w = window as unknown as NativeBridge;
  if (w.webkit?.messageHandlers?.threadbear) w.webkit.messageHandlers.threadbear.postMessage(msg);
  else if (w.chrome?.webview) w.chrome.webview.postMessage(msg);
  else if (w.ThreadbearAndroid) w.ThreadbearAndroid.postMessage(JSON.stringify(msg));
  // The Mac's handler is hidden from page frames and relays only this window's own words.
  else window.postMessage(`__tb_canvas__:${JSON.stringify(msg)}`, '*');
}

/** The host's way in. The board's document declares `window.__tbCanvas` with its own payload, so this one goes through a cast. */
type PaneApi = { sync: (payload: PaneSync) => void; command: (cmd: unknown) => void };
const host = window as unknown as { __tbCanvas?: PaneApi };

// The agent's three inks, as the board draws them.
const INK: Record<string, string> = { yellow: '#F3B01C', green: '#6FD08C', rose: '#F07A9A' };
const inkOf = (ink?: string) => INK[ink ?? ''] ?? INK.yellow!;
/** A page is laid out this wide and scaled to the pane, as on the board. */
const PAGE_WIDTH = 1024;

function formatTime(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function Note({ text }: { text: string }) {
  return (
    <div className="rp-md">
      <Markdown remarkPlugins={[remarkGfm]} components={{ a: ({ children }) => <span>{children}</span>, img: () => null }}>
        {text}
      </Markdown>
    </div>
  );
}

/** One thing playing at a time: starting a clip or sound stops the last, and
 *  the host stops it as the page goes out of sight (`pause`). */
const player: { stop?: () => void } = {};
function stopPlaying(): void {
  player.stop?.();
  delete player.stop;
}

function Shot(props: {
  option: number;
  index: number;
  shot: ReviewShot;
  count: number;
  pictures: Map<string, HostPicture>;
  marksOn: boolean;
  liveHtml: boolean;
  /** The option's own note, under its first shot's. */
  lead?: string;
  onTime: (shot: number, time: number | undefined) => void;
}) {
  const { option, index, shot, pictures, marksOn, liveHtml, lead, onTime } = props;
  const pic = pictures.get(shot.src);
  const mediaUrl = shot.media ? pictures.get(shot.media)?.url : undefined;
  const [hot, setHot] = useState<number | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [natural, setNatural] = useState<number | undefined>(pic?.width && pic.height ? pic.width / pic.height : undefined);
  const [started, setStarted] = useState(false);
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [sound, setSound] = useState({ playing: false, time: 0, duration: 0 });
  const box = useRef<HTMLDivElement>(null);
  const media = useRef<HTMLMediaElement | null>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const isPage = shot.kind === 'page';
  const isVideo = shot.kind === 'video';
  const isAudio = shot.kind === 'audio';
  const marks: AgentMark[] = shot.marks ?? [];
  const pointing = marks.flatMap((m, i) => (m.note ? [{ m, i }] : []));
  const live = isPage && liveHtml && !!pic?.cardUrl;
  // A sound's still is its waveform: a strip, not a picture's height.
  const aspect = isAudio ? 5 : (natural ?? 16 / 10);
  const frameHeight = Math.max(320, Math.round(PAGE_WIDTH / aspect));

  const take = useCallback(
    (el: HTMLMediaElement | null) => {
      media.current = el;
    },
    [],
  );
  const start = () => {
    stopPlaying();
    player.stop = () => media.current?.pause();
    setStarted(true);
    void media.current?.play().catch(() => undefined);
  };
  const toggleSound = () => {
    const el = media.current;
    if (!el) return;
    if (el.paused) start();
    else el.pause();
  };
  const told = useRef(-1);
  const tell = (el: HTMLMediaElement) => {
    const whole = Math.floor(el.currentTime);
    if (whole === told.current) return;
    told.current = whole;
    onTime(index, el.currentTime);
  };

  const name = shot.title ?? (props.count > 1 ? `${index + 1} of ${props.count}` : '');
  const label = `${name || 'picture'}${isVideo ? ', video' : isAudio ? ', sound' : isPage ? ', page' : ''}`;

  return (
    <section className="rp-shot" data-shot={index}>
      {shot.title ? <div className="rp-title">{shot.title}</div> : null}
      <div ref={box} className={`rp-media${isAudio ? ' rp-sound' : ''}`} style={{ aspectRatio: String(aspect) }} role="img" aria-label={label}>
        {pic?.url && shot.preview !== false && !(live && frameLoaded) ? (
          <img
            className={isPage ? 'rp-top' : undefined}
            src={pic.url}
            alt=""
            draggable={false}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (!pic.width && img.naturalWidth && img.naturalHeight) setNatural(img.naturalWidth / img.naturalHeight);
            }}
          />
        ) : null}
        {live && size.w > 0 ? (
          <iframe
            className="rp-page"
            src={pic!.cardUrl}
            sandbox="allow-scripts"
            title={label}
            style={{ width: PAGE_WIDTH, height: frameHeight, transform: `scale(${size.w / PAGE_WIDTH})`, opacity: frameLoaded ? 1 : 0 }}
            onLoad={() => setFrameLoaded(true)}
          />
        ) : null}
        {isVideo && mediaUrl && started ? (
          <video
            ref={take}
            className="rp-video"
            src={mediaUrl}
            controls
            autoPlay
            loop
            playsInline
            onPause={(e) => onTime(index, e.currentTarget.currentTime)}
            onSeeked={(e) => onTime(index, e.currentTarget.currentTime)}
            onTimeUpdate={(e) => tell(e.currentTarget)}
          />
        ) : null}
        {isVideo && mediaUrl && !started ? (
          <button className="rp-play" onClick={start} aria-label={`Play ${label}`} title="Play">
            <PlayIcon />
          </button>
        ) : null}
        {isAudio && mediaUrl ? (
          <>
            <audio
              ref={take}
              src={mediaUrl}
              preload="metadata"
              onPlay={() => setSound((s) => ({ ...s, playing: true }))}
              onPause={(e) => {
                setSound((s) => ({ ...s, playing: false }));
                onTime(index, e.currentTarget.currentTime);
              }}
              onLoadedMetadata={(e) => {
                const d = e.currentTarget.duration;
                setSound((s) => ({ ...s, duration: Number.isFinite(d) ? d : 0 }));
              }}
              onTimeUpdate={(e) => {
                const t = e.currentTarget.currentTime;
                setSound((s) => ({ ...s, time: t }));
                tell(e.currentTarget);
              }}
            />
            <div className="rp-sound-bar">
              <button className="rp-sound-play" onClick={toggleSound} aria-label={sound.playing ? `Pause ${label}` : `Play ${label}`} title={sound.playing ? 'Pause' : 'Play'}>
                {sound.playing ? <PauseIcon /> : <PlayIcon />}
              </button>
              <div
                className="rp-sound-track"
                onClick={(e) => {
                  const el = media.current;
                  if (!el || !sound.duration) return;
                  const r = e.currentTarget.getBoundingClientRect();
                  el.currentTime = Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width))) * sound.duration;
                }}
              >
                <div className="rp-sound-fill" style={{ width: `${sound.duration ? (sound.time / sound.duration) * 100 : 0}%` }} />
              </div>
              <span className="rp-sound-time">{formatTime(sound.playing || sound.time ? sound.time : sound.duration)}</span>
            </div>
          </>
        ) : null}
        {size.w > 0 && marks.length && !(isVideo && started) ? (
          <svg className="rp-ink" width={size.w} height={size.h} aria-hidden>
            {marks.map((m, i) => {
              const shown = hot === i || (marksOn && (hot === null || !marks[hot]?.note));
              const faint = marksOn && hot !== null && hot !== i;
              if (!shown && !faint) return null;
              const frame = { x: 0, y: 0, w: size.w, h: size.h };
              const strokes = markStrokes(frame, m, seedOf(option, index, i));
              if (!strokes.length) return null;
              const swipe = m.kind === 'highlight';
              return (
                <path
                  key={i}
                  d={pathData(strokes)}
                  className={swipe ? 'rp-swipe' : 'rp-line'}
                  stroke={inkOf(m.ink)}
                  style={{ opacity: (swipe ? 0.3 : 1) * (faint ? 0.25 : 1), ...(swipe ? { strokeWidth: Math.abs(part(frame, m.box).h) * 1.05 } : {}) }}
                />
              );
            })}
          </svg>
        ) : null}
      </div>
      {pointing.length || lead ? (
        <div className={`rp-notes${pointing.length ? ' rp-mixed' : ''}`}>
          {pointing.map(({ m, i }) => (
            <div
              key={i}
              className={`rp-note rp-points${hot === i ? ' rp-hot' : ''}`}
              style={{ ['--ink' as string]: inkOf(m.ink) }}
              onPointerEnter={() => setHot(i)}
              onPointerLeave={() => setHot((h) => (h === i ? null : h))}
              title={marksOn ? 'Shows which mark this is' : 'Shows where on the picture this is'}
            >
              <span className="rp-ring" aria-hidden />
              <span>{m.note}</span>
            </div>
          ))}
          {lead ? (
            <div className="rp-note">
              <Note text={lead} />
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l11-6.8a.8.8 0 0 0 0-1.4l-11-6.8A.8.8 0 0 0 8 5.2z" fill="currentColor" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" />
    </svg>
  );
}

function Pane({ state }: { state: PaneSync }) {
  const option: ReviewOption | undefined = state.review.options[state.option];
  const pictures = useMemo(() => new Map(state.pictures.map((p) => [p.src, p])), [state.pictures]);
  const scroller = useRef<HTMLDivElement>(null);
  const at = useRef({ shot: 0, times: new Map<number, number>() });
  const said = useRef('');

  const say = useCallback(() => {
    const { shot, times } = at.current;
    const time = times.get(shot);
    const msg = { type: 'at', option: state.option, shot, ...(time === undefined ? {} : { time: Math.floor(time) }) };
    const json = JSON.stringify(msg);
    if (json === said.current) return;
    said.current = json;
    postToHost(msg);
  }, [state.option]);

  // Another option: back to its top, nothing playing, nothing said yet.
  useLayoutEffect(() => {
    stopPlaying();
    at.current = { shot: 0, times: new Map() };
    scroller.current?.scrollTo({ top: 0 });
    say();
  }, [state.option, say]);

  // The shot whose middle is nearest the upper part of the pane is the one being looked at.
  const look = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const line = el.getBoundingClientRect().top + el.clientHeight * 0.4;
    let best = 0;
    let gap = Infinity;
    el.querySelectorAll<HTMLElement>('.rp-shot').forEach((node) => {
      const r = node.getBoundingClientRect();
      const d = line < r.top ? r.top - line : line > r.bottom ? line - r.bottom : 0;
      if (d < gap) {
        gap = d;
        best = Number(node.dataset.shot ?? 0);
      }
    });
    // A short last one can't get up to that line: at the very end it's the one.
    const shots = el.querySelectorAll('.rp-shot').length;
    if (shots > 0 && el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 2) best = shots - 1;
    if (best !== at.current.shot) {
      at.current.shot = best;
      say();
    }
  }, [say]);

  const onTime = useCallback(
    (shot: number, time: number | undefined) => {
      if (time === undefined) at.current.times.delete(shot);
      else at.current.times.set(shot, time);
      if (shot === at.current.shot) say();
    },
    [say],
  );

  if (!option) return null;
  const shots: ReactNode[] = option.shots.map((shot, i) => (
    <Shot
      key={`${state.option}:${i}:${shot.src}`}
      option={state.option}
      index={i}
      shot={shot}
      count={option.shots.length}
      pictures={pictures}
      marksOn={state.marks}
      liveHtml={state.liveHtml}
      lead={i === 0 ? option.note : undefined}
      onTime={onTime}
    />
  ));
  return (
    <div ref={scroller} className="rp" onScroll={look}>
      {shots}
    </div>
  );
}

function App() {
  const [state, setState] = useState<PaneSync | null>(null);
  useEffect(() => {
    host.__tbCanvas = {
      sync(payload: PaneSync) {
        const root = document.documentElement;
        root.dataset.theme = payload.theme;
        for (const [k, v] of Object.entries(payload.colors ?? {})) if (v) root.style.setProperty(`--rp-${k}`, v);
        setState(payload);
      },
      command(cmd: unknown) {
        if ((cmd as { kind?: string } | null)?.kind === 'pause') stopPlaying();
      },
    };
    postToHost({ type: 'ready' });
    return () => {
      delete host.__tbCanvas;
    };
  }, []);
  return state ? <Pane state={state} /> : null;
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
