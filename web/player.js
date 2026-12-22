'use strict';
// Media files: fixed names, all in the media/ folder next to the launchers.
const FILES = { full: 'media/video.mp4', mobile: 'media/video-mobile.mp4', ambi: 'media/ambisonic.wav', head: 'media/headlocked.wav', opus: 'media/audio-mobile.bin' };
const CHUNK = 48000;                                     // samples per chunk (about 1 s)
const q = new URLSearchParams(location.search);
const $ = id => document.getElementById(id);
const canvas = $('view'), video = $('video'), bar = $('bar');
const touch = matchMedia('(pointer:coarse)').matches;
const AHEAD = touch ? 30 : 10;                           // chunks buffered ahead: more on phones, to ride out slow Wi-Fi
const S = { yaw: 0, pitch: 0, fov: 80, gyro: false, card: false, dev: null, devYaw: 0, ipd: +localStorage.ipd || 62,
  want: false, running: false, quality: 'full', drift: 0, hardSyncs: 0, frames: 0 };

let msgT;
function say(t, ms = 5000) { $('msg').textContent = t; $('msg').hidden = !t; clearTimeout(msgT); if (t && ms) msgT = setTimeout(() => say(''), ms); }

/* ---------- Orientation (axes: x right, y up, -z front) ---------- */
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qaxis = (x, y, z, a) => { const s = Math.sin(a / 2); return [x * s, y * s, z * s, Math.cos(a / 2)]; };
const qmat = ([x, y, z, w]) => [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
  2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
const yawOf = m => Math.atan2(m[2], m[8]);               // heading on the horizon

function onDevice(e) {
  if (e.alpha === null) return;
  const d = Math.PI / 180, ang = ((screen.orientation && screen.orientation.angle) || 0) * d;
  let r = qmul(qmul(qaxis(0, 1, 0, e.alpha * d), qaxis(1, 0, 0, e.beta * d)), qaxis(0, 0, 1, -e.gamma * d));
  r = qmul(qmul(r, qaxis(1, 0, 0, -Math.PI / 2)), qaxis(0, 0, 1, -ang));
  const first = !S.dev; S.dev = r;
  if (first) S.devYaw = S.yaw - yawOf(qmat(r));
}
function headMatrix() {
  if (S.gyro && S.dev) return qmat(qmul(qaxis(0, 1, 0, S.devYaw), S.dev));
  return qmat(qmul(qaxis(0, 1, 0, S.yaw), qaxis(1, 0, 0, S.pitch)));
}
// From the view matrix (head -> world) to the world -> head rotation in AmbiX axes.
function ambiRotation(m) {
  const t = [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
  const toView = [[0, -1, 0], [0, 0, 1], [-1, 0, 0]];     // view = toView * ambix
  const R = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    let s = 0;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) s += toView[a][i] * t[a * 3 + b] * toView[b][j];
    R.push(s);
  }
  return R;
}
function recenter() {
  if (S.gyro && S.dev) S.devYaw = -yawOf(qmat(S.dev)); else { S.yaw = 0; S.pitch = 0; }
}
async function setGyro(on) {
  if (on) {
    if (!window.isSecureContext) { say('Motion sensors need the https address.'); return false; }
    const D = window.DeviceOrientationEvent;
    if (D && D.requestPermission) { try { if (await D.requestPermission() !== 'granted') return false; } catch { return false; } }
    S.dev = null; addEventListener('deviceorientation', onDevice);
    setTimeout(() => { if (S.gyro && !S.dev) { setGyro(false); say('No motion sensor data. Drag to look around.'); } }, 1500);
  } else {
    removeEventListener('deviceorientation', onDevice);
    if (S.dev) { const m = headMatrix(); S.yaw = yawOf(m); S.pitch = Math.asin(Math.max(-1, Math.min(1, -m[5]))); }
  }
  S.gyro = on; $('gyro').setAttribute('aria-pressed', on);
  return true;
}

/* ---------- Picture ---------- */
const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
let U = {}, haveFrame = false;
function initGL() {
  const vs = `#version 300 es
in vec2 p; out vec2 uv; void main(){ uv=p; gl_Position=vec4(p,0.,1.); }`;
  const fs = `#version 300 es
precision highp float; in vec2 uv; out vec4 o;
uniform sampler2D tex; uniform mat3 head; uniform vec2 tanFov; uniform vec2 mm; uniform float ipd; uniform bool card;
const float PI=3.14159265359;
void main(){
  vec3 ray;
  if(card){                                   // Cardboard v2: 39.3 mm to the lenses, k1 .34, k2 .55
    float side = uv.x<0. ? -1. : 1.;
    vec2 t = (uv*mm*.5 - vec2(side*ipd*.5,0.))/39.3;
    float r2=dot(t,t); t*=1.+r2*(.34+.55*r2);
    float a=length(t); if(a>1.75){o=vec4(0,0,0,1);return;}
    ray=vec3(t,-1.);
  } else ray=vec3(uv*tanFov,-1.);
  vec3 d=normalize(head*ray);
  vec2 st=vec2(.5+atan(d.x,-d.z)/(2.*PI), .5-asin(clamp(d.y,-1.,1.))/PI);
  o=vec4(textureLod(tex,st,0.).rgb,1.);
}`;
  const pr = gl.createProgram();
  for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h);
    if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(h));
    gl.attachShader(pr, h);
  }
  gl.bindAttribLocation(pr, 0, 'p'); gl.linkProgram(pr); gl.useProgram(pr);
  for (const n of ['head', 'tanFov', 'mm', 'ipd', 'card']) U[n] = gl.getUniformLocation(pr, n);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
}
function upload() {
  if (video.readyState < 2) return;
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
  haveFrame = true; S.frames++;
}
const hasVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
let lastMedia = null;
function onFrame(now, meta) {
  upload(); lastMedia = { t: meta.mediaTime, at: meta.expectedDisplayTime };
  sync(); video.requestVideoFrameCallback(onFrame);
}
if (hasVFC) video.requestVideoFrameCallback(onFrame);
// Phones can take the graphics context away, for example while the page is in the background: rebuild it.
canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); haveFrame = false; });
canvas.addEventListener('webglcontextrestored', () => { initGL(); upload(); });

const rotBuf = new Float32Array(83);
function draw() {
  requestAnimationFrame(draw);
  const dpr = Math.min(devicePixelRatio || 1, 2), w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  if (!hasVFC && !video.paused) { upload(); lastMedia = { t: video.currentTime, at: performance.now() }; sync(); }
  const m = headMatrix();
  if (node) node.port.postMessage({ type: 'rot', m: SH.shRotation(ambiRotation(m), rotBuf) });
  gl.viewport(0, 0, w, h);
  if (haveFrame) {
    const t = Math.tan(S.fov * Math.PI / 360), asp = w / h;
    gl.uniformMatrix3fv(U.head, true, m);
    gl.uniform2f(U.tanFov, asp >= 1 ? t : t * asp, asp >= 1 ? t / asp : t);
    gl.uniform2f(U.mm, canvas.clientWidth * 25.4 / 160, canvas.clientHeight * 25.4 / 160);
    gl.uniform1f(U.ipd, S.ipd); gl.uniform1i(U.card, S.card ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  ui();
}

/* ---------- Audio ---------- */
// Reads only the WAV header: PCM 16/24/32 bit or 32-bit float, including EXTENSIBLE, RF64 and BW64.
async function openWav(url) {
  const res = await fetch(url, { headers: { Range: 'bytes=0-1048575' } });
  if (res.status === 404) return null;
  if (res.status !== 206) throw Error('the server does not support Range requests');
  const size = +res.headers.get('Content-Range').split('/')[1], v = new DataView(await res.arrayBuffer());
  const id = p => String.fromCharCode(v.getUint8(p), v.getUint8(p + 1), v.getUint8(p + 2), v.getUint8(p + 3));
  if (v.byteLength < 44 || !['RIFF', 'RF64', 'BW64'].includes(id(0)) || id(8) !== 'WAVE') throw Error(url + ' is not a WAV file');
  let fmt, big = 0;
  for (let p = 12; p + 8 <= v.byteLength;) {
    const k = id(p), b = p + 8; let n = v.getUint32(p + 4, true);
    if (k === 'ds64') big = Number(v.getBigUint64(b + 8, true));
    if (k === 'fmt ') {
      let tag = v.getUint16(b, true); if (tag === 0xFFFE) tag = v.getUint16(b + 24, true);
      fmt = { tag, channels: v.getUint16(b + 2, true), rate: v.getUint32(b + 4, true), block: v.getUint16(b + 12, true), bits: v.getUint16(b + 14, true) };
    }
    if (k === 'data') {
      if (!fmt || !(fmt.tag === 1 && [16, 24, 32].includes(fmt.bits) || fmt.tag === 3 && fmt.bits === 32)) throw Error(url + ': unsupported WAV format (use 16/24/32-bit PCM or 32-bit float)');
      if (n === 0xFFFFFFFF && big) n = big;
      return { url, ...fmt, offset: b, frames: Math.floor(Math.min(n, size - b) / fmt.block) };
    }
    p = b + n + (n & 1);
  }
  throw Error(url + ': audio data not found');
}
async function readWav(w, frame, frames) {
  const a = w.offset + frame * w.block, res = await fetch(w.url, { headers: { Range: `bytes=${a}-${a + frames * w.block - 1}` } });
  if (res.status !== 206) throw Error('Range request failed');
  const buf = await res.arrayBuffer(), n = frames * w.channels;
  if (w.tag === 3) return new Float32Array(buf);
  const out = new Float32Array(n);
  if (w.bits === 16) { const x = new Int16Array(buf); for (let i = 0; i < n; i++) out[i] = x[i] / 32768; }
  else if (w.bits === 32) { const x = new Int32Array(buf); for (let i = 0; i < n; i++) out[i] = x[i] / 2147483648; }
  else { const x = new Uint8Array(buf); for (let i = 0, p = 0; i < n; i++, p += 3) out[i] = (x[p] << 8 | x[p + 1] << 16 | x[p + 2] << 24) / 2147483648; }
  return out;
}

// Compressed audio for phones: Opus packets of 20 ms in a row, all of the same size, with every channel coded on
// its own (ambisonic first, then head-locked). Made by unpack.py; if anything is wrong the WAV files are used.
const OP = { frame: 960, delay: 312, preroll: 8 };       // samples per packet, encoder delay, packets the decoder needs to settle
async function openOpus() {
  if (!('AudioDecoder' in window)) return null;
  const res = await fetch(FILES.opus, { method: 'HEAD' }); if (!res.ok) return null;
  const channels = wavA.channels + (wavH ? 2 : 0), packet = 240 * channels, packets = +res.headers.get('Content-Length') / packet;
  const frames = Math.round(wavA.frames * 48000 / wavA.rate);
  if (!Number.isInteger(packets) || Math.abs(packets - (frames + OP.delay) / OP.frame) > 3) return null;
  const head = new Uint8Array(21 + channels), v = new DataView(head.buffer);
  head.set([...'OpusHead'].map(c => c.charCodeAt())); head[8] = 1; head[9] = channels; v.setUint32(12, 48000, true);
  head[18] = 255; head[19] = channels; for (let i = 0; i < channels; i++) head[21 + i] = i;
  const o = { channels, packet, packets, frames, config: { codec: 'opus', sampleRate: 48000, numberOfChannels: channels, description: head } };
  try { if (!(await AudioDecoder.isConfigSupported(o.config)).supported) return null; await readOpus(o, 0, OP.frame); } catch { return null; }
  return o;
}
async function readOpus(o, frame, frames) {
  const start = frame + OP.delay, p0 = Math.max(0, Math.floor(start / OP.frame) - OP.preroll), p1 = Math.min(o.packets, Math.ceil((start + frames) / OP.frame));
  const res = await fetch(FILES.opus, { headers: { Range: `bytes=${p0 * o.packet}-${p1 * o.packet - 1}` } });
  if (res.status !== 206) throw Error('Range request failed');
  const data = new Uint8Array(await res.arrayBuffer()), A = wavA.channels, ambi = new Float32Array(frames * A), hl = wavH ? new Float32Array(frames * 2) : null;
  let at = p0 * OP.frame - start, plane = new Float32Array(OP.frame), failed = null;      // position of the decoded audio inside this chunk
  const dec = new AudioDecoder({ error: e => failed = e, output: a => {
    const n = a.numberOfFrames, from = Math.max(0, -at), to = Math.min(n, frames - at);
    if (plane.length < n) plane = new Float32Array(n);
    if (to > from) for (let c = 0; c < o.channels; c++) {
      a.copyTo(plane, { planeIndex: c, format: 'f32-planar' });
      const out = c < A ? ambi : hl, w = c < A ? A : 2, k = c < A ? c : c - A;
      for (let i = from; i < to; i++) out[(at + i) * w + k] = plane[i];
    }
    at += n; a.close();
  } });
  dec.configure(o.config);
  for (let i = 0; i < p1 - p0; i++) dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: i * 20000, duration: 20000, data: data.subarray(i * o.packet, (i + 1) * o.packet) }));
  await dec.flush(); if (failed) throw failed;
  dec.close();
  if (at !== p1 * OP.frame - start) throw Error('Unexpected audio length');
  return { ambi, hl };
}

let RATE = 48000, wavA, wavH, opus = null;
let ctx, node, renderer, gen = 0, total = 0, rep = { pos: 0, time: 0 }, sent = new Set(), loading = new Set();
async function initAudio() {
  // On Android 'playback' can queue up over a second of sound: the picture cannot follow it, and neither can head turns.
  ctx = new AudioContext({ sampleRate: RATE, latencyHint: touch ? 0.04 : 'playback' });
  const resumed = ctx.resume();
  total = opus ? opus.frames : wavA.frames;
  await ctx.audioWorklet.addModule('audio-worklet.js');
  const n = new AudioWorkletNode(ctx, 'player-360', { numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [16, 2],
    processorOptions: { chunk: CHUNK, total, order: Math.sqrt(wavA.channels) - 1 } });
  n.port.onmessage = e => {
    if (e.data.gen !== gen) return;
    rep = e.data;
    if (rep.starved && S.running) { halt(); play(); }      // the sound ran out of data: the picture waits for it
  };
  n.onprocessorerror = () => say('Audio engine error: reload the page.', 0);
  renderer = Omnitone.createHOARenderer(ctx, { ambisonicOrder: 3 });
  await renderer.initialize();
  // Only Omnitone's HRTF convolver is used. Its rotator adds a built-in 180° turn (swapping left/right
  // and front/back), and the rotation is already done in the worklet.
  const hrtf = renderer._hoaConvolver, out = ctx.createGain();
  n.connect(hrtf.input, 0); hrtf.output.connect(out);
  n.connect(out, 1); out.connect(ctx.destination);
  node = n; await resumed;
}
async function load(idx) {
  const g = gen, f = idx * CHUNK, n = Math.min(CHUNK, total - f);
  loading.add(idx);
  try {
    const part = async w => {                              // a shorter head-locked file is padded with silence
      const have = Math.max(0, Math.min(n, w.frames - f)); if (!have) return null;
      const d = await readWav(w, f, have); if (have === n) return d;
      const full = new Float32Array(n * w.channels); full.set(d); return full;
    };
    const { ambi, hl } = opus ? await readOpus(opus, f, n) : await Promise.all([part(wavA), wavH ? part(wavH) : null]).then(([ambi, hl]) => ({ ambi, hl }));
    if (g !== gen) return;
    sent.add(idx); node.port.postMessage({ type: 'data', gen: g, idx, ambi, hl }, hl ? [ambi.buffer, hl.buffer] : [ambi.buffer]);
  } catch (e) { if (g === gen) await new Promise(r => setTimeout(r, 500)); }
  finally { if (g === gen) loading.delete(idx); }
}
function videoAhead() {
  const t = video.currentTime, r = video.buffered;
  for (let i = 0; i < r.length; i++) if (r.start(i) <= t + 0.1 && r.end(i) > t) return r.end(i) >= video.duration - 0.1 ? Infinity : r.end(i) - t;
  return 0;
}
function pump() {
  if (!node) return;
  const a = Math.floor(rep.pos / CHUNK), b = Math.min(a + AHEAD, Math.ceil(total / CHUNK) - 1);
  // The first few seconds come first. Beyond those, the picture has priority: fill the rest one chunk at a time,
  // and only while the video has enough data, or on slow Wi-Fi the audio would starve it.
  let next = a; while (sent.has(next)) next++;
  const slots = next - a < 4 ? 2 : videoAhead() > 1.5 ? 1 : 0;
  for (let i = next; i <= b && loading.size < slots; i++) if (!sent.has(i) && !loading.has(i)) load(i);
}
setInterval(pump, 100);
const audioReady = () => { const a = Math.floor(rep.pos / CHUNK), z = Math.ceil(total / CHUNK) - 1; return sent.has(a) && (a >= z || sent.has(a + 1)); };
// Soundtrack position audible at time "at" (performance.now() scale).
function audible(at) {
  const lat = ctx.outputLatency || ctx.baseLatency || 0;
  return rep.pos / RATE + (ctx.currentTime - rep.time) - lat + (at - performance.now()) / 1000;
}

/* ---------- Transport: audio is the clock, video follows ---------- */
let settle = 0;
function sync() {
  if (!S.running || !lastMedia || video.seeking || !rep.moving || rep.starved || rep.pos >= total) return;
  const d = lastMedia.t - audible(lastMedia.at);
  S.drift += (d - S.drift) * 0.15;
  if (performance.now() < settle) return;
  if (Math.abs(S.drift) > 0.3) {
    S.hardSyncs++; settle = performance.now() + 1500; video.currentTime = audible(performance.now()) + 0.15; video.playbackRate = 1; S.drift = 0;
  } else video.playbackRate = Math.abs(S.drift) < 0.012 ? 1 : 1 - Math.max(-0.08, Math.min(0.08, S.drift * 0.8));
}
let ticket = 0;
async function play() {
  S.want = true; const t = ++ticket;
  if (video.error) return setQuality(S.quality);           // after a lost connection: load again, then continue
  if (video.currentTime >= video.duration - 0.05) return seek(0);
  await ctx.resume();
  const t0 = performance.now();
  while (video.readyState < 3 || video.seeking || !(audioReady() || rep.pos >= total)) {
    if (performance.now() - t0 > 700) say('Loading…', 0);
    await new Promise(r => setTimeout(r, 40));
    if (t !== ticket) return;
  }
  say('');
  // Sound reaches the ears after the output latency (long on Bluetooth): start the picture that much later.
  node.port.postMessage({ type: 'play', frame: Math.round(video.currentTime * RATE) });
  await new Promise(r => setTimeout(r, Math.max(0, (ctx.outputLatency || ctx.baseLatency || 0) * 1000 - 30)));
  if (t !== ticket) return;
  try { await video.play(); } catch (e) { if (t === ticket) { pause(); say('The video does not start: ' + e.message); } return; }
  if (t !== ticket) return;
  S.drift = 0; settle = performance.now() + 400; S.running = true; wake();
}
function halt() { ticket++; S.running = false; if (node) node.port.postMessage({ type: 'pause' }); video.pause(); video.playbackRate = 1; }
function pause() { S.want = false; halt(); if (lock) { lock.release().catch(() => {}); lock = null; } }
function seek(sec) {
  const go = S.want; halt();
  sec = Math.max(0, Math.min(sec, (video.duration || 1e9) - 0.04));
  gen++; sent.clear(); loading.clear(); rep = { pos: Math.min(total, Math.round(sec * RATE)), time: ctx.currentTime };
  node.port.postMessage({ type: 'seek', frame: rep.pos, gen }); lastMedia = null;
  video.currentTime = sec; pump();
  if (go) play();
}
// If the video runs out of data, stop the audio too and restart them together. Phones also report "waiting" for an
// instant after every seek, so check again shortly after: stopping for those would cause a stutter.
let waitT;
function stalled() {
  if (!S.running || video.readyState >= 3) return;
  if (video.seeking) { waitT = setTimeout(stalled, 100); return; }
  halt(); play();
}
video.addEventListener('waiting', () => { clearTimeout(waitT); waitT = setTimeout(stalled, 120); });
video.addEventListener('ended', pause);
let lock;
async function wake() {
  if (lock && !lock.released) return;
  try { const l = await navigator.wakeLock.request('screen'); if (S.want && (!lock || lock.released)) lock = l; else l.release(); } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (S.want) pause(); } else if (S.want) wake();
});

const has = {};
let resumeAt = null;                                       // where to continue once the video being loaded is ready
function setQuality(k) {
  if (node) { halt(); resumeAt ??= video.currentTime; }
  S.quality = k; video.src = FILES[k]; video.load();
  $('quality').textContent = k === 'full' ? 'Mobile version' : 'Full version';
}
function videoFailed(why) {
  $('quality').hidden = true;
  if (S.quality === 'full' && has.mobile) { setQuality('mobile'); say(why + ' Using video-mobile.mp4.'); }
  else { if (node) pause(); say(why, 0); }
}
video.addEventListener('error', () => {
  if (node && video.error.code === MediaError.MEDIA_ERR_NETWORK) { resumeAt ??= video.currentTime; pause(); say('Connection lost. Press Play to try again.', 0); }
  else videoFailed('This browser cannot play the video.');
});
video.addEventListener('loadedmetadata', () => {
  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  if (Math.max(video.videoWidth, video.videoHeight) > max) videoFailed(`The video is too large for this device (limit ${max} px).`);
  else if (resumeAt !== null) { const at = resumeAt; resumeAt = null; seek(at); }
});

/* ---------- Controls ---------- */
const fmt = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
let shown = 0, scrub = false;
function poke() { shown = performance.now(); }
function ui() {
  const off = S.want && performance.now() - shown > 3000 && !scrub && !bar.contains(document.activeElement && document.activeElement.matches(':focus-visible') ? document.activeElement : null);
  bar.classList.toggle('off', off || S.card); $('cb').classList.toggle('off', off);
  $('play').textContent = S.want ? 'Pause' : 'Play';
  const d = video.duration || 0; $('seek').max = d;
  if (!scrub) $('seek').value = video.currentTime;
  $('time').textContent = `${fmt(scrub ? +$('seek').value : video.currentTime)} / ${fmt(d)}`;
}
const toggle = () => S.want ? pause() : play();
$('play').onclick = toggle;
$('seek').oninput = () => { scrub = true; poke(); };
$('seek').onchange = () => { scrub = false; seek(+$('seek').value); };
$('center').onclick = $('cbr').onclick = recenter;
$('gyro').onclick = () => setGyro(!S.gyro);
$('quality').onclick = () => setQuality(S.quality === 'full' ? 'mobile' : 'full');
$('full').onclick = () => document.fullscreenElement ? document.exitFullscreen() : $('stage').requestFullscreen().catch(() => {});
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && S.card) setCard(false); });
async function setCard(on) {
  if (on) {
    if (!S.gyro && !await setGyro(true)) return;
    try { await $('stage').requestFullscreen({ navigationUI: 'hide' }); await screen.orientation.lock('landscape'); } catch { if (innerHeight > innerWidth) say('Turn the phone sideways.'); }
  } else { try { screen.orientation.unlock(); if (document.fullscreenElement) await document.exitFullscreen(); } catch {} }
  S.card = on; $('cb').hidden = !on; poke();
}
$('card').onclick = () => setCard(true); $('cbx').onclick = () => setCard(false);
const ipd = d => { S.ipd = Math.max(50, Math.min(76, S.ipd + d)); localStorage.ipd = S.ipd; $('cbv').textContent = S.ipd + ' mm'; };
$('cbm').onclick = () => ipd(-1); $('cbp').onclick = () => ipd(1); ipd(0);

const pts = new Map(); let moved = 0, pinch = 0;
canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); pts.set(e.pointerId, e); moved = 0; canvas.classList.add('drag'); });
canvas.addEventListener('pointermove', e => {
  if (e.pointerType === 'mouse') poke();
  const p = pts.get(e.pointerId); if (!p) return;
  const dx = e.clientX - p.clientX, dy = e.clientY - p.clientY; pts.set(e.pointerId, e); moved += Math.abs(dx) + Math.abs(dy);
  if (pts.size === 2) {
    const [a, b] = [...pts.values()], d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (pinch) zoom(pinch / d); pinch = d; return;
  }
  const k = S.fov * Math.PI / 180 / Math.max(canvas.clientWidth, canvas.clientHeight);
  if (S.gyro) S.devYaw += dx * k; else { S.yaw += dx * k; S.pitch = Math.max(-1.55, Math.min(1.55, S.pitch + dy * k)); }
});
const up = e => { pts.delete(e.pointerId); pinch = 0; if (!pts.size) canvas.classList.remove('drag'); if (e.type === 'pointerup' && moved < 6) { const vis = performance.now() - shown < 3000; if (e.pointerType === 'mouse') { poke(); toggle(); } else if (vis && S.want) shown = 0; else poke(); } };
canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
const zoom = f => { S.fov = Math.max(35, Math.min(110, S.fov * f)); };
canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.001)); }, { passive: false });
addEventListener('keydown', e => {
  if (!node || e.ctrlKey || e.metaKey || e.altKey || e.target.tagName === 'BUTTON' && e.key === ' ') return;
  const s = 0.08;
  if (e.key === ' ') toggle(); else if (e.key === 'ArrowLeft') S.yaw += s; else if (e.key === 'ArrowRight') S.yaw -= s;
  else if (e.key === 'ArrowUp') S.pitch = Math.min(1.55, S.pitch + s); else if (e.key === 'ArrowDown') S.pitch = Math.max(-1.55, S.pitch - s);
  else if (e.key === 'f') $('full').click(); else return;
  e.preventDefault(); poke();
});

async function begin(card) {
  $('go').disabled = $('goCard').disabled = true;
  try {
    if (touch) { if (card) await setCard(true); else await setGyro(true); }
    await initAudio();
    $('start').hidden = true; bar.hidden = false; poke(); await play();
  } catch (e) { console.error(e); say('Could not start: ' + e.message, 0); $('go').disabled = $('goCard').disabled = false; }
}
$('go').onclick = () => begin(false); $('goCard').onclick = () => begin(true);

(async () => {
  if (!gl) return say('This browser does not support WebGL 2.', 0);
  initGL(); requestAnimationFrame(draw);
  $('go').disabled = $('goCard').disabled = true;
  if (touch) for (const i of ['gyro', 'card', 'goCard']) $(i).hidden = false;
  if (!window.isSecureContext) return say('Open the https address shown by the server: audio and motion sensors do not work over plain http.', 0);
  try {
    const there = async u => (await fetch(u, { method: 'HEAD' })).ok;
    [has.full, has.mobile, wavA, wavH] = await Promise.all([there(FILES.full), there(FILES.mobile), openWav(FILES.ambi), openWav(FILES.head)]);
    const missing = [...(has.full || has.mobile ? [] : [FILES.full]), ...(wavA ? [] : [FILES.ambi])];
    if (missing.length && await there('media/iamf.mp4')) { $('intro').textContent = 'media/iamf.mp4 could not be unpacked. The reason is in the player window (the one with the address). Fix it, then start the player again.'; return; }
    if (missing.length) { $('intro').textContent = `Missing: ${missing.join(' and ')}. Put iamf.mp4 (the output of your IAMF muxer) into the media folder next to the launcher and start the player again, or copy the separate files there with these exact names and reload this page.`; return; }
    if (![4, 9, 16].includes(wavA.channels)) throw Error(`${FILES.ambi} has ${wavA.channels} channels. It must have 4, 9 or 16 (AmbiX, 1st to 3rd order).`);
    if (wavH && wavH.channels !== 2) throw Error(`${FILES.head} has ${wavH.channels} channels. It must be stereo.`);
    if (wavH && wavH.rate !== wavA.rate) throw Error('The two WAV files must have the same sample rate.');
  } catch (e) { return say(e.message, 0); }
  RATE = wavA.rate;
  if (touch) {                                             // the server may still be making the copies for phones
    const there = async u => (await fetch(u, { method: 'HEAD' })).ok;
    for (let idle = 0; ;) {
      const busy = (await Promise.all(['media/part-video-mobile.mp4', 'media/part-audio-mobile.bin'].map(u => there(u).catch(() => true)))).some(Boolean);
      const audio = await there(FILES.opus).catch(() => false); has.mobile = await there(FILES.mobile).catch(() => false);
      if (audio && has.mobile || !busy && ++idle > 2) break;
      if (busy) { idle = 0; say('Preparing a lighter copy for phones. This page continues by itself when it is ready.', 0); }
      await new Promise(r => setTimeout(r, busy ? 3000 : 700));
    }
    say('');
  }
  if (touch || q.has('mobile')) opus = await openOpus().catch(() => null);
  if (opus) RATE = 48000;
  $('quality').hidden = !(has.full && has.mobile);
  setQuality(has.mobile && (touch || !has.full || q.has('mobile')) ? 'mobile' : 'full');
  $('go').disabled = $('goCard').disabled = false;
})();
