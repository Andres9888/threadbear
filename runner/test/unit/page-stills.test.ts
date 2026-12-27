// The pictures of a review's pages (src/page-stills.ts), drawn for real by
// WebKit on a Mac: nothing but the page's own files loads, and its scripts run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { drawPages, oneColour } from '../../src/page-stills.ts';
import { readImageInfo } from '../../src/media.ts';

// A 32-bit BMP as WebKit's small picture comes: a header, then the pixels.
function bmp(pixels: number[][]): Buffer {
  const head = Buffer.alloc(58);
  head.write('BM', 0, 'latin1');
  head.writeUInt32LE(58, 10);
  return Buffer.concat([head, Buffer.from(pixels.flat())]);
}

// A row of an 8-bit PNG's first channel, by y.
function greys(file: string): (y: number) => number[] {
  const png = fs.readFileSync(file);
  const [width, bpp] = [png.readUInt32BE(16), png[25] === 6 ? 4 : 3];
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  const raw = zlib.inflateSync(Buffer.concat(parts));
  const line = width * bpp;
  const px = Buffer.alloc((raw.length / (line + 1)) * line);
  for (let y = 0; y * (line + 1) < raw.length; y++) {
    const how = raw[y * (line + 1)]!;
    for (let x = 0; x < line; x++) {
      const [a, b, c] = [x < bpp ? 0 : px[y * line + x - bpp]!, y ? px[(y - 1) * line + x]! : 0, x < bpp || !y ? 0 : px[(y - 1) * line + x - bpp]!];
      const near = [a, b, c].reduce((best, v) => (Math.abs(a + b - c - v) < Math.abs(a + b - c - best) ? v : best));
      px[y * line + x] = raw[y * (line + 1) + 1 + x]! + [0, a, b, (a + b) >> 1, near][how]!;
    }
  }
  return (y) => Array.from({ length: width }, (_, x) => px[y * line + x * bpp]!);
}

test('a picture is blank when it is one flat colour', () => {
  const white = [255, 255, 255, 255];
  assert.equal(oneColour(bmp([white, white, white])), true);
  assert.equal(oneColour(bmp([white, [254, 255, 255, 255], white])), true, 'rounding');
  assert.equal(oneColour(bmp([white, white, [240, 240, 240, 255]])), false);
  assert.equal(oneColour(Buffer.from('not a picture')), false);
});

test('pages are drawn with their scripts run, sealed, each on its own', { skip: process.platform !== 'darwin' && 'only a Mac draws pages', timeout: 60_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-stills-'));
  let reached = 0;
  const server = http.createServer((_q, r) => r.end('x')).on('connection', () => reached++);
  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const page = (name: string, html: string) => {
    const file = path.join(dir, name, 'index.html');
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, `<!doctype html><meta charset="utf-8">${html}`);
    return file;
  };
  // Each paints itself red only if what it's about worked, so an unpainted one is blank.
  const red = "document.body.style.background='red';document.body.append('drawn')";
  const files = {
    script: page('script', `<body><script>${red}</script>`),
    frames: page('frames', `<body><script>requestAnimationFrame(()=>requestAnimationFrame(()=>{${red}}))</script>`),
    fades: page('fades', '<style>@keyframes in{from{opacity:0}to{opacity:1}}h1{opacity:0;animation:in 5s forwards}</style><h1>Here</h1>'),
    beside: page('beside', '<body><script src="draw.js"></script>'),
    // The stripes under clear glass blur to one grey, and stay sharp above it.
    glass: page('glass', '<style>html{height:100%}body{height:100%;margin:0;background:repeating-linear-gradient(90deg,#000 0 10px,#fff 10px 20px)}div{position:fixed;inset:150px 0 0 0;background:linear-gradient(rgba(0,0,0,0),rgba(0,0,0,0)),rgba(0,0,0,0);backdrop-filter:blur(30px)}</style><div></div>'),
    empty: page('empty', '<div></div>'),
    throws: page('throws', '<p>Before</p><script>nope()</script>'),
    loops: page('loops', '<p>Before</p><script>setTimeout(()=>{for(;;);},20)</script>'),
    // Its answer to the renderer isn't JSON, which must not end the others' drawing.
    garbles: page('garbles', `<body><script>JSON.stringify=()=>'{no';${red}</script>`),
    garbles2: page('garbles2', `<body><script>JSON.stringify=()=>'{"error":{"toString":null},"glass":{"valueOf":null}}';${red}</script>`),
    garbles3: page('garbles3', `<body><script>JSON.stringify=()=>({toString:1,valueOf:1});${red}</script>`),
    // A way out that worked would show words, or leave for another page.
    leaves: page('leaves', `<link rel="preconnect" href="${at}"><link rel="stylesheet" href="${at}/a.css"><img src="${at}/a.png"><iframe src="${at}/frame"></iframe><h1>Still here</h1><script>
      fetch('${at}/fetch').catch(()=>{});navigator.sendBeacon('${at}/beacon','x');new WebSocket('${at.replace('http', 'ws')}/ws');window.open('${at}/open');setTimeout(()=>{location='${at}/nav'},50)</script>`),
    // Neither is the page's own mistake.
    offline: page('offline', `<body><script>fetch('${at}/data.json').then((r)=>r.json());${red}</script>`),
    resizes: page('resizes', '<body><p id="p">Here</p><script>let w=300;new ResizeObserver(()=>{p.style.width=(w=w===300?200:300)+"px"}).observe(p)</script>'),
    // An address the Mac opens in an app: Dictionary.
    opens: page('opens', `<body><script>${red};location='dict://threadbear'</script>`),
    // Red if it can reach outside its picture.
    acts: page('acts', `<body><script>const act=()=>{if(navigator.clipboard||'speechSynthesis' in window||'MediaRecorder' in window||'VideoEncoder' in window||'WebTransport' in window||navigator.gpu){${red}}};act()</script>`),
    // The renderer's own call of this counts as a click, so the copy is allowed.
    copies: page('copies', `<body>drawn<script>document.getAnimations=()=>{const t=document.createElement('textarea');t.value='page-stills-copy';document.body.append(t);t.select();document.execCommand('copy');t.remove();return []}</script>`),
    // Stopped before its answer came, so what it would have used is gone.
    stops: page('stops', '<body><p id="p">Here</p><script>let el=p;const o=new ResizeObserver(()=>{el.textContent;o.disconnect()});o.observe(p);requestAnimationFrame(()=>{o.disconnect();el=null})</script>'),
    reads: page('reads', `<body><script>fetch('file:///etc/hosts').then((r)=>r.text()).then(()=>{${red}}).catch(()=>{});const f=new Image();f.onload=()=>{${red}};f.src='../outside.png'</script>`),
  };
  fs.writeFileSync(path.join(dir, 'beside', 'draw.js'), red);
  const { makePng } = await import('../helpers/png.ts');
  fs.writeFileSync(path.join(dir, 'outside.png'), makePng(4, 4));
  const out = fs.mkdtempSync(path.join(dir, 'out-'));
  const dictionary = () => spawnSync('/usr/bin/pgrep', ['-x', 'Dictionary']).status === 0;
  const open = dictionary();
  const drawn = await drawPages(out, Object.values(files).map((file) => ({ file, size: { width: 400, height: 300 } })), 800);
  const said = Object.fromEntries(Object.entries(files).map(([name, file]) => [name, drawn.has(file) ? (drawn.get(file)!.problem ?? 'fine') : 'not drawn']));
  assert.deepEqual(said, { script: 'fine', frames: 'fine', fades: 'fine', beside: 'fine', glass: 'fine', empty: 'blank', throws: 'failed', loops: 'not drawn', garbles: 'fine', garbles2: 'fine', garbles3: 'fine', leaves: 'fine', offline: 'fine', resizes: 'fine', opens: 'fine', acts: 'blank', copies: 'fine', stops: 'fine', reads: 'blank' });
  assert.equal(reached, 0, 'nothing reached the network');
  assert.equal(dictionary(), open, 'no app opened');
  assert.notEqual(spawnSync('/usr/bin/pbpaste').stdout.toString(), 'page-stills-copy', 'the clipboard is left alone');
  const still = readImageInfo(drawn.get(files.script)!.still)!;
  assert.deepEqual([still.width, still.height], [800, 600]);
  const glass = greys(drawn.get(files.glass)!.still);
  const spread = (y: number) => Math.max(...glass(y).slice(200, 600)) - Math.min(...glass(y).slice(200, 600));
  assert.ok(spread(100) > 200, 'sharp above the glass');
  assert.ok(spread(450) < 20, `blurred behind it, not ${spread(450)} apart`);
});
