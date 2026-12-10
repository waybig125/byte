import type { FaceLandmarkerResult } from "@mediapipe/tasks-vision";
import { OneEuro } from "./oneEuro";
import { act } from "./actions";
import { send } from "../lib/bus";

type P = { x: number; y: number; z?: number };

/** MediaPipe blendshape L/R may be mirrored relative to the user; flip if winks feel swapped. */
const SWAP_LR = false;
/** Face cursor / brow / mouth gestures are disabled for now; only wink-click + long-blink exit. */
const FACE_CURSOR = false;
const FACE_EXTRA_GESTURES = false;
export const EXIT_EVENT = "😌 long blink → hands-free off";

const mid = (a: P, b: P) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);

export class FaceControl {
  sensitivity = 1;
  scrollMode = false;
  private neutral: { yaw: number; pitch: number; iris: number } | null = null;
  private fx = new OneEuro(0.8, 0.015);
  private fy = new OneEuro(0.8, 0.015);
  private last = { x: -1, y: -1 };
  private hold = { l: 0, r: 0, brow: 0, jaw: 0, both: 0 };
  private cool = 0;
  private lastScroll = 0;
  private lastT = 0;
  paused = false; // hand pointer takes over

  constructor(private onEvent: (name: string) => void) {}

  recenter() {
    this.neutral = null;
    this.fx.reset();
    this.fy.reset();
  }

  process(res: FaceLandmarkerResult, now: number) {
    const lm = res.faceLandmarks?.[0] as P[] | undefined;
    const bs = res.faceBlendshapes?.[0]?.categories;
    if (!lm || !bs) {
      send("face-expr", { active: false, blinkL: 0, blinkR: 0, jaw: 0, brow: 0, yaw: 0, pitch: 0 });
      return;
    }
    const s = (n: string) => bs.find((c) => c.categoryName === n)?.score ?? 0;
    let blinkL = s("eyeBlinkLeft");
    let blinkR = s("eyeBlinkRight");
    if (SWAP_LR) [blinkL, blinkR] = [blinkR, blinkL];
    const jaw = s("jawOpen");
    const brow = s("browInnerUp");

    // Head pose proxy: nose tip relative to face center, normalized by face size.
    const nose = lm[1];
    const cheekL = lm[234], cheekR = lm[454], top = lm[10], chin = lm[152];
    const c = mid(cheekL, cheekR);
    const fw = dist(cheekL, cheekR) || 1;
    const fh = dist(top, chin) || 1;
    const yaw = (nose.x - c.x) / fw; // + when user turns to their left (camera unmirrored)
    const pitch = (nose.y - mid(top, chin).y) / fh;

    // Iris horizontal ratio within each eye (0..1), averaged.
    const irisRatio = (iris: P, a: P, b: P) => (iris.x - a.x) / ((b.x - a.x) || 1);
    const iris = lm.length > 473 ? (irisRatio(lm[468], lm[33], lm[133]) + irisRatio(lm[473], lm[362], lm[263])) / 2 : 0.5;

    if (!this.neutral) this.neutral = { yaw, pitch, iris };

    // Mascot mirrors your face (mirror-image: your left eye = its right eye on screen).
    send("face-expr", { active: true, blinkL: blinkR, blinkR: blinkL, jaw, brow, yaw, pitch });

    const W = window.screen.width, H = window.screen.height;
    const eyesClosing = blinkL > 0.35 || blinkR > 0.35;

    // ---- gestures ----
    const dt = this.lastT ? Math.min(100, now - this.lastT) : 33;
    this.lastT = now;
    const winkL = blinkL > 0.55 && blinkR < 0.3;
    const winkR = blinkR > 0.55 && blinkL < 0.3;
    this.hold.l = winkL ? this.hold.l + dt : 0;
    this.hold.r = winkR ? this.hold.r + dt : 0;
    this.hold.brow = brow > 0.6 ? this.hold.brow + dt : 0;
    this.hold.jaw = jaw > 0.5 ? this.hold.jaw + dt : 0;
    this.hold.both = blinkL > 0.6 && blinkR > 0.6 ? this.hold.both + dt : 0;
    if (this.hold.both >= 1500) {
      this.fire(now, EXIT_EVENT, () => {});
      return;
    }
    if (now > this.cool) {
      if (this.hold.l >= 120) this.fire(now, "left wink → click", () => act.click("left"));
      else if (this.hold.r >= 120) this.fire(now, "right wink → right click", () => act.click("right"));
      else if (FACE_EXTRA_GESTURES && this.hold.brow >= 300) this.fire(now, "brows → double click", () => act.click("left", true));
      else if (FACE_EXTRA_GESTURES && this.hold.jaw >= 400) {
        this.scrollMode = !this.scrollMode;
        this.fire(now, this.scrollMode ? "mouth → scroll mode ON" : "mouth → scroll mode OFF", () => {});
      }
    }

    // ---- scroll mode: head pitch scrolls ----
    if (this.scrollMode) {
      const dp = pitch - this.neutral.pitch;
      if (Math.abs(dp) > 0.03 && now - this.lastScroll > 80) {
        this.lastScroll = now;
        act.scroll(Math.sign(dp) * Math.min(6, Math.round(Math.abs(dp) * 60)));
      }
      return;
    }

    if (!FACE_CURSOR || this.paused || eyesClosing) return; // freeze while winking so the click lands where you aimed

    // ---- cursor: head pose + iris assist ----
    const g = this.sensitivity;
    const tx = W / 2 - (yaw - this.neutral.yaw) * W * 3.2 * g - (iris - this.neutral.iris) * W * 1.2 * g;
    const ty = H / 2 + (pitch - this.neutral.pitch) * H * 5.0 * g;
    const x = Math.max(0, Math.min(W - 1, this.fx.filter(tx, now)));
    const y = Math.max(0, Math.min(H - 1, this.fy.filter(ty, now)));
    if (Math.hypot(x - this.last.x, y - this.last.y) > 1.5) {
      this.last = { x, y };
      act.move(x, y);
    }
  }

  private fire(now: number, name: string, fn: () => void) {
    this.cool = now + 700;
    this.hold = { l: 0, r: 0, brow: 0, jaw: 0, both: 0 };
    fn();
    this.onEvent(name);
  }
}
