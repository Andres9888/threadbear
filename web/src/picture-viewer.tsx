// One picture over the whole window, to look closely: a pinch, the wheel or a
// double-tap zooms it about that point, and a drag moves it once it's zoomed
// (picture-zoom.ts, the rules the desktop app's viewer has). What opened it
// closes it on Escape.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import * as Icon from './icons';
import { FITTED, isZoomed, panBy, place, step, toggleAt, zoomAt, type Space, type Zoom } from './picture-zoom';
import { wheelAction, type Point } from './review-model';
import { SteadyPicture } from './steady-picture';

const TAP_SLOP = 8;
const DOUBLE_TAP_MS = 350;

export function PictureViewer({ url, label, width, height, onClose }: { url: string; label: string; width?: number; height?: number; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ w: 0, h: 0 });
  const [natural, setNatural] = useState({ w: width ?? 0, h: height ?? 0 });
  const [zoom, setZoom] = useState<Zoom>(FITTED);
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const read = () => setView({ w: el.clientWidth, h: el.clientHeight });
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    const before = document.activeElement;
    el.focus({ preventScroll: true });
    return () => {
      watch.disconnect();
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, []);

  const { w: viewW, h: viewH } = view;
  const { w: pictureW, h: pictureH } = natural;
  const space = useCallback((): Space => ({ natural: { w: pictureW, h: pictureH }, view: { w: viewW, h: viewH }, upscale: true }), [pictureW, pictureH, viewW, viewH]);
  const local = (e: { clientX: number; clientY: number }): Point => {
    const r = box.current?.getBoundingClientRect();
    return { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) };
  };

  // The wheel and Safari's trackpad pinch: React's own listeners are passive, so they can't hold the page still.
  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const { wheelDeltaY } = e as WheelEvent & { wheelDeltaY?: number };
      const a = wheelAction({ deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, ctrlKey: e.ctrlKey, metaKey: e.metaKey, wheelDeltaY });
      setZoom((z) => (a.kind === 'zoom' ? zoomAt(z, space(), a.factor, local(e)) : panBy(z, space(), a.dx, a.dy)));
    };
    let last = 1;
    const gesture = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { scale: number; clientX: number; clientY: number };
      // A touch pinch comes as pointers too.
      if (pointers.current.size) return;
      const factor = e.type === 'gesturestart' ? 1 : g.scale / last;
      last = e.type === 'gesturestart' ? 1 : g.scale;
      setZoom((z) => zoomAt(z, space(), factor, local(g)));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('gesturestart', gesture);
    el.addEventListener('gesturechange', gesture);
    return () => {
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('gesturestart', gesture);
      el.removeEventListener('gesturechange', gesture);
    };
  }, [space]);

  const pointers = useRef(new Map<number, Point>());
  const moved = useRef(0);
  const lastTap = useRef<{ at: number; p: Point } | undefined>(undefined);
  const spread = () => {
    const [a, b] = [...pointers.current.values()];
    return a && b ? { dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } } : undefined;
  };
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    moved.current = pointers.current.size > 1 ? Infinity : 0;
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const was = pointers.current.get(e.pointerId);
    if (!was) return;
    const p = local(e);
    const before = spread();
    pointers.current.set(e.pointerId, p);
    const after = spread();
    if (before && after) {
      setZoom((z) => panBy(zoomAt(z, space(), after.dist / before.dist, before.mid), space(), after.mid.x - before.mid.x, after.mid.y - before.mid.y));
      return;
    }
    moved.current += Math.hypot(p.x - was.x, p.y - was.y);
    setZoom((z) => panBy(z, space(), p.x - was.x, p.y - was.y));
  };
  const onPointerUp = (e: ReactPointerEvent) => {
    if (!pointers.current.delete(e.pointerId) || e.type === 'pointercancel' || moved.current > TAP_SLOP) return;
    const p = local(e);
    const now = performance.now();
    const last = lastTap.current;
    if (last && now - last.at < DOUBLE_TAP_MS && Math.hypot(p.x - last.p.x, p.y - last.p.y) < 30) {
      lastTap.current = undefined;
      setZoom((z) => toggleAt(z, space(), p));
    } else lastTap.current = { at: now, p };
  };

  const at = place(zoom, space());
  return (
    <div className="rb-viewer" role="dialog" aria-modal="true" aria-label={label}>
      <div
        ref={box}
        className={`rb-viewer-box${isZoomed(zoom) ? ' zoomed' : ''}`}
        tabIndex={-1}
        title="Pinch, scroll or double-click to zoom"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={(e) => {
          const how = e.key === '=' || e.key === '+' ? 'closer' : e.key === '-' ? 'further' : e.key === '0' ? 'fit' : undefined;
          if (!how) return;
          e.preventDefault();
          setZoom((z) => step(z, space(), how));
        }}
      >
        {state === 'failed' ? (
          <p className="rb-viewer-note">Couldn’t load this picture.</p>
        ) : (
          <SteadyPicture
            src={url}
            style={{ position: 'absolute', maxWidth: 'none', ...at }}
            onGiveUp={() => setState('failed')}
            onLoad={(e) => {
              setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
              setState('shown');
            }}
          />
        )}
        {state === 'loading' ? <span className="spinner rb-big-spin" /> : null}
      </div>
      <button className="rb-round rb-viewer-close" onClick={onClose} aria-label="Close the picture" title="Close (Esc)">
        <Icon.Close />
      </button>
    </div>
  );
}
