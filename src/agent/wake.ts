/**
 * "Hey Mewbit" wake word. While the agent sleeps, a tiny local VAD chops the mic into short
 * utterances; each one (0.35–2.8s) is sent as WAV to a cheap Gemini model that answers yes/no.
 * Nothing is streamed while silent, so it's nearly free.
 */
export const WAKE_PHRASE = "hey mewbit";

function wav(pcm: Int16Array, rate = 16000): string {
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + pcm.length * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, pcm.length * 2, true);
  new Int16Array(buf, 44).set(pcm);
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Loose match so accents / mis-transcriptions still count ("hey mew bit", "hey moo bit", "hi meowbit", "a new bit"…). */
export function isWake(text: string): boolean {
  const t = " " + text.toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim() + " ";
  const flat = t.replace(/ /g, "");
  if (/m(e|i|y)?(e|o|u|w)+(w)?b(i|e|u|y)(t|d)/.test(flat)) return true; // mewbit, meowbit, moobit, mubit
  // common mishearings, only when greeted ("hey you bet", "hi new bit", "hey muted")
  return / (hey|hay|hi|ok|okay|yo) (you bet|new bit|moo bit|mew bit|meow bit|mo bit|muted|mute it|mood bit|nubit|newbit|mobit|move it) /.test(t);
}

/** Transcribe a short clip with a cheap Gemini model. Thinking is disabled so tokens aren't eaten by reasoning. */
async function transcribe(b64wav: string): Promise<string> {
  const key = import.meta.env.VITE_GEMINI_API_KEY as string;
  const model = (import.meta.env.VITE_GEMINI_VISION_MODEL as string) || "gemini-3.5-flash-lite";
  const thinking = /2\.5/.test(model) ? { thinkingBudget: 0 } : { thinkingLevel: "minimal" };
  const body = (gc: object) =>
    JSON.stringify({
      contents: [{ parts: [{ inlineData: { mimeType: "audio/wav", data: b64wav } }, { text: 'Transcribe this clip. Vocabulary note: the speaker may address an assistant named \"Mewbit\" (sounds like mew-bit / moo-bit / you bet); if you hear that name, write it as Mewbit. Output only the words, or - if there is no speech.' }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 40, ...gc },
    });
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
  let r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: body({ thinkingConfig: thinking }) });
  if (r.status === 400) r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: body({}) }); // model rejects thinkingConfig
  if (!r.ok) throw new Error(`wake check ${r.status}: ${(await r.text()).slice(0, 80)}`);
  const j = await r.json();
  return (j?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("").trim();
}

export class WakeWord {
  private ctx?: AudioContext;
  private stream?: MediaStream;
  private node?: AudioWorkletNode;
  private chunks: Int16Array[] = [];
  private speaking = false;
  private silentMs = 0;
  private floor = 0.004;
  private busy = false;
  running = false;
  /** 0..1 for UI */
  level = 0;

  constructor(private onWake: () => void, private onHeard?: (checking: boolean) => void, private onDebug?: (msg: string) => void) {}

  async start() {
    if (this.running) return;
    this.running = true;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    this.ctx = new AudioContext();
    await this.ctx.audioWorklet.addModule("/pcm-recorder.js");
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "pcm-recorder");
    let preroll: Int16Array[] = [];
    this.node.port.onmessage = (e) => {
      const pcm = new Int16Array(e.data as ArrayBuffer); // ~100ms
      let s = 0;
      for (let i = 0; i < pcm.length; i += 4) s += (pcm[i] / 32768) ** 2;
      const rms = Math.sqrt(s / (pcm.length / 4));
      this.level = Math.min(1, rms * 9);
      const loud = rms > Math.max(0.006, this.floor * 1.8);
      if (!this.speaking) {
        this.floor = this.floor * 0.97 + rms * 0.03;
        preroll = [...preroll.slice(-2), pcm];
        if (loud) {
          this.speaking = true;
          this.silentMs = 0;
          this.chunks = [...preroll];
        }
        return;
      }
      this.chunks.push(pcm);
      this.silentMs = loud ? 0 : this.silentMs + 100;
      const dur = this.chunks.length * 100;
      if (this.silentMs >= 500 || dur > 3500) {
        this.speaking = false;
        const utt = this.chunks;
        this.chunks = [];
        if (dur >= 300 && dur <= 3600 && !this.busy) this.check(utt);
      }
    };
    src.connect(this.node);
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    this.node.connect(mute).connect(this.ctx.destination);
  }

  private async check(parts: Int16Array[]) {
    this.busy = true;
    this.onHeard?.(true);
    try {
      const all = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
      let o = 0;
      for (const p of parts) (all.set(p, o), (o += p.length));
      const text = await transcribe(wav(all));
      const hit = isWake(text);
      if (text && text !== "-") this.onDebug?.(`👂 “${text.slice(0, 60)}”${hit ? " ✓" : ""}`);
      if (hit && this.running) this.onWake();
    } catch (e) {
      this.onDebug?.(`⚠ ${String((e as Error)?.message ?? e)}`);
    } finally {
      this.busy = false;
      this.onHeard?.(false);
    }
  }

  stop() {
    this.running = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.node?.disconnect();
    this.ctx?.close();
    this.ctx = undefined;
    this.level = 0;
  }
}
