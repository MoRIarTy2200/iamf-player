// Plays the PCM chunks, rotates the ambisonic field with the head and acts as the clock for the video.
// Output 0: 16 AmbiX channels, already rotated (unused orders stay silent). Output 1: head-locked stereo, never rotated.
class Player extends AudioWorkletProcessor {
  constructor(o) {
    super();
    this.N = o.processorOptions.chunk;
    this.total = o.processorOptions.total;
    this.order = o.processorOptions.order;
    this.chunks = new Map(); this.pos = 0; this.playing = false; this.gain = 0; this.gen = 0;
    this.cur = new Float32Array(83); this.tgt = new Float32Array(83); this.nxt = new Float32Array(83);
    let p = 0;
    for (const n of [3, 5, 7]) { for (let i = 0; i < n; i++) this.cur[p + i * n + i] = 1; p += n * n; }
    this.tgt.set(this.cur); this.count = 0; this.starved = false;
    this.port.onmessage = e => {
      const m = e.data;
      if (m.type === 'data') { if (m.gen === this.gen) this.chunks.set(m.idx, m); }
      else if (m.type === 'rot') this.tgt.set(m.m);
      else if (m.type === 'play') {
        // Restart from the picture: what was already on its way to the ears when the sound stopped is played again.
        if (this.chunks.has(Math.floor(m.frame / this.N))) { this.pos = m.frame; this.gain = 0; this.starved = false; this.report(); }
        this.playing = true; this.starved = false;
      }
      else if (m.type === 'pause') this.playing = false;
      else if (m.type === 'seek') { this.pos = m.frame; this.gen = m.gen; this.chunks.clear(); this.gain = 0; this.starved = false; this.report(); }
    };
  }
  report() {
    this.port.postMessage({ pos: this.pos, time: currentTime, gen: this.gen, starved: this.starved, moving: this.gain > 0 });
  }
  process(_, outputs) {
    const A = outputs[0], H = outputs[1], L = A[0].length, step = 1 / 240;
    const { cur, tgt, nxt, order } = this, nch = (order + 1) ** 2;
    for (let i = 0; i < 83; i++) nxt[i] = cur[i] + (tgt[i] - cur[i]) * 0.3;
    for (let s = 0; s < L; s++) {
      const goal = this.playing ? 1 : 0;
      if (goal === 0 && this.gain === 0) break;
      if (this.pos >= this.total) { this.playing = false; this.gain = 0; break; }
      const idx = Math.floor(this.pos / this.N), c = this.chunks.get(idx);
      this.starved = !c;
      if (!c) { this.gain = 0; break; }
      this.gain = goal > this.gain ? Math.min(1, this.gain + step) : Math.max(0, this.gain - step * (goal < this.gain));
      const f = this.pos - idx * this.N, a = c.ambi, b = f * nch, k = this.gain, t = s / L;
      A[0][s] = a[b] * k;
      let p = 0;
      for (let l = 1; l <= order; l++) {
        const n = 2 * l + 1, o = l * l;
        for (let i = 0; i < n; i++) {
          let v = 0;
          for (let j = 0; j < n; j++, p++) v += (cur[p] + (nxt[p] - cur[p]) * t) * a[b + o + j];
          A[o + i][s] = v * k;
        }
      }
      if (c.hl) { H[0][s] = c.hl[f * 2] * k; H[1][s] = c.hl[f * 2 + 1] * k; }
      this.pos++;
    }
    cur.set(nxt);
    if (++this.count % 8 === 0) {
      const keep = Math.floor(this.pos / this.N) - 2;
      for (const i of this.chunks.keys()) if (i < keep) this.chunks.delete(i);
      this.report();
    }
    return true;
  }
}
registerProcessor('player-360', Player);
