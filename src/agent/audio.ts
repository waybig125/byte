/** Mic capture (16 kHz Int16 PCM, base64 chunks) + speaker playback (24 kHz) with a mouth analyser. */

export function b64FromBuffer(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function bufferFromB64(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export class Mic {
  private ctx?: AudioContext;
  private stream?: MediaStream;
  private node?: AudioWorkletNode;
  level = 0;
  /** performance.now() of the last audio chunk captured — if this goes stale, the mic is dead */
  lastChunkAt = 0;
  /** Noise gate: learned background level + how far above it speech must be. */
  noiseFloor = 0.004;
  gateRatio = 1.8;
  gateOpen = false;
  /** user toggle — false sends raw audio (Gemini's own VAD still applies) */
  gateEnabled = true;
  private gateUntil = 0;
  /** 200ms pre-roll so the start of the first word isn't clipped when the gate opens */
  private delay: { pcm: Int16Array; open: boolean }[] = [];

  async start(onChunk: (b64: string) => void) {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    this.ctx = new AudioContext();
    await this.ctx.audioWorklet.addModule("/pcm-recorder.js");
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "pcm-recorder");
    this.node.port.onmessage = (e) => {
      const pcm = new Int16Array(e.data as ArrayBuffer);
      let s = 0;
      for (let i = 0; i < pcm.length; i += 4) s += (pcm[i] / 32768) ** 2;
      const rms = Math.sqrt(s / (pcm.length / 4));
      const now = performance.now();
      this.lastChunkAt = now;
      // adaptive noise floor: falls quickly to quiet levels, rises slowly (so speech doesn't raise it)
      this.noiseFloor = rms < this.noiseFloor ? this.noiseFloor * 0.8 + rms * 0.2 : this.noiseFloor * 0.995 + rms * 0.005;
      this.noiseFloor = Math.max(0.002, Math.min(0.05, this.noiseFloor));
      if (rms > Math.max(0.006, this.noiseFloor * this.gateRatio)) this.gateUntil = now + 900; // long hangover keeps soft word endings
      this.gateOpen = !this.gateEnabled || now < this.gateUntil;
      this.level = this.gateOpen ? Math.min(1, rms * 9) : 0;
      if (!this.gateEnabled) {
        this.delay = [];
        onChunk(b64FromBuffer(pcm.buffer as ArrayBuffer));
        return;
      }
      // delay line: emit the chunk from 200ms ago, kept if speech is anywhere in the window (pre-roll)
      this.delay.push({ pcm, open: this.gateOpen });
      if (this.delay.length < 3) return;
      const out = this.delay.shift()!;
      const keep = out.open || this.delay.some((c) => c.open);
      // gate closed -> send digital silence (keeps the stream + Gemini's end-of-speech detection working)
      if (!keep) out.pcm.fill(0);
      onChunk(b64FromBuffer(out.pcm.buffer as ArrayBuffer));
    };
    src.connect(this.node);
    // keep the graph pulling without making noise
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    this.node.connect(mute).connect(this.ctx.destination);
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.node?.disconnect();
    this.ctx?.close();
    this.ctx = undefined;
    this.level = 0;
  }
}

export class Speaker {
  ctx = new AudioContext();
  analyser: AnalyserNode;
  private next = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private time = new Float32Array(1024);
  private freq = new Uint8Array(512);
  private smooth = 0;
  private roundS = 0.5;

  constructor() {
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.3;
    this.analyser.connect(this.ctx.destination);
  }

  play(b64: string, rate = 24000) {
    if (this.ctx.state === "suspended") this.ctx.resume();
    const pcm = new Int16Array(bufferFromB64(b64));
    if (!pcm.length) return;
    const buf = this.ctx.createBuffer(1, pcm.length, rate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.analyser);
    const t = Math.max(this.ctx.currentTime + 0.02, this.next);
    src.start(t);
    this.next = t + buf.duration;
    this.sources.add(src);
    src.onended = () => this.sources.delete(src);
  }

  interrupt() {
    this.sources.forEach((s) => {
      try {
        s.stop();
      } catch {}
    });
    this.sources.clear();
    this.next = 0;
  }

  get speaking() {
    return this.next > this.ctx.currentTime;
  }

  /** Mouth openness (0..1) and roundness (0..1) from the output audio. Call every frame. */
  mouth(): { level: number; round: number } {
    this.analyser.getFloatTimeDomainData(this.time);
    let s = 0;
    for (let i = 0; i < this.time.length; i++) s += this.time[i] * this.time[i];
    const rms = Math.sqrt(s / this.time.length);
    const target = Math.min(1, Math.max(0, (rms - 0.01) * 6));
    // fast attack, slower release
    this.smooth += (target - this.smooth) * (target > this.smooth ? 0.55 : 0.18);
    this.analyser.getByteFrequencyData(this.freq);
    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    let lo = 0, hi = 0;
    for (let i = 0; i < this.freq.length; i++) {
      const hz = i * binHz;
      if (hz > 150 && hz < 900) lo += this.freq[i];
      else if (hz > 1800 && hz < 5000) hi += this.freq[i];
    }
    const round = lo + hi > 0 ? lo / (lo + hi * 1.6) : 0.5;
    this.roundS += (round - this.roundS) * 0.25;
    return { level: this.smooth, round: this.roundS };
  }
}
