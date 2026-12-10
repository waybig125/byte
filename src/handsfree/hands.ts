import type { HandLandmarkerResult } from "@mediapipe/tasks-vision";
import { act } from "./actions";

type P = { x: number; y: number };
const d = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);

interface Sample {
  t: number;
  cx: number;
  cy: number;
  count: number;
  spread: number;
}

/**
 * Trackpad-style hand gestures:
 *  4-5 fingers swipe ←/→  → switch Space        4-5 fingers swipe ↑/↓ → Mission Control / App Exposé
 *  open → fist (pinch-in) → Apps launcher       fist → open (spread)  → Show Desktop
 *  index only             → move cursor          thumb+index pinch     → click
 *  index+middle up/down   → scroll
 */
export class HandControl {
  pointing = false;
  private hist: Sample[] = [];
  private cool = 0;
  private pinched = false;
  private lastTip: P | null = null;
  private lastTwo: number | null = null;
  private handSince = 0;
  /** true while Mission Control / Exposé / Show Desktop / Apps is open — next swipe closes it */
  private overview = false;
  private overviewAt = 0;
  private cursor = { x: window.screen.width / 2, y: window.screen.height / 2 };

  constructor(private onEvent: (name: string) => void) {}

  process(res: HandLandmarkerResult, now: number) {
    const lm = res.landmarks?.[0] as P[] | undefined;
    if (!lm) {
      this.handSince = 0;
      this.hist = [];
      this.pointing = false;
      this.lastTip = null;
      this.lastTwo = null;
      return;
    }
    if (!this.handSince) this.handSince = now;
    if (this.overview && now - this.overviewAt > 20000) this.overview = false;
    const wrist = lm[0];
    const palm = d(lm[0], lm[9]) || 1;
    const ext = (tip: number, pip: number) => d(lm[tip], wrist) > d(lm[pip], wrist) * 1.12;
    const idx = ext(8, 6), mid = ext(12, 10), ring = ext(16, 14), pinky = ext(20, 18);
    const thumb = d(lm[4], lm[5]) > palm * 0.55;
    const count = [idx, mid, ring, pinky, thumb].filter(Boolean).length;
    const center = { x: (lm[0].x + lm[5].x + lm[9].x + lm[13].x + lm[17].x) / 5, y: (lm[0].y + lm[5].y + lm[9].y + lm[13].y + lm[17].y) / 5 };
    const spread = [4, 8, 12, 16, 20].reduce((s, i) => s + d(lm[i], center), 0) / 5 / palm;

    this.hist.push({ t: now, cx: center.x, cy: center.y, count, spread });
    this.hist = this.hist.filter((s) => now - s.t < 900);

    if (now < this.cool) return;
    // ignore the first moments after the hand enters the frame (raising it is not a swipe)
    const settled = now - this.handSince > 700;

    // ---- 4/5-finger swipes ----
    // "armed" = open hand held fairly still for ~200ms right BEFORE the swipe window
    const win = this.hist.filter((s) => now - s.t < 350 && s.count >= 4);
    const pre = this.hist.filter((s) => now - s.t >= 350 && now - s.t < 600);
    const preStill =
      pre.length >= 3 &&
      pre.every((s) => s.count >= 4) &&
      Math.max(...pre.map((s) => s.cx)) - Math.min(...pre.map((s) => s.cx)) < 0.05 &&
      Math.max(...pre.map((s) => s.cy)) - Math.min(...pre.map((s) => s.cy)) < 0.05;
    if (settled && preStill && win.length >= 4 && count >= 4) {
      const dx = win[win.length - 1].cx - win[0].cx;
      const dy = win[win.length - 1].cy - win[0].cy;
      // camera is unmirrored: image dx > 0 means the hand moved to the user's left (= trackpad swipe left)
      const moved = Math.abs(dx) > 0.16 || Math.abs(dy) > 0.12;
      // while an overview is open, ANY swipe closes it
      if (this.overview && moved) {
        this.overview = false;
        return this.fire(now, "✕ close overview", "close_overview");
      }
      if (Math.abs(dx) > 0.16 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        return this.fire(now, dx > 0 ? "⇢ next desktop" : "⇠ previous desktop", dx > 0 ? "space_right" : "space_left");
      }
      // vertical range in the camera frame is smaller, so a lower threshold than horizontal
      if (Math.abs(dy) > 0.12 && Math.abs(dy) > Math.abs(dx) * 1.5) {
        return this.fire(now, dy < 0 ? "⇡ mission control" : "⇣ app exposé", dy < 0 ? "mission_control" : "app_expose");
      }
    }

    // ---- pinch-in / spread (whole-hand shape change, little movement) ----
    const old = this.hist.find((s) => now - s.t > 250);
    if (settled && old && Math.hypot(center.x - old.cx, center.y - old.cy) < 0.08) {
      if (old.count >= 4 && old.spread > 1.05 && count <= 1 && spread < 0.75) return this.fire(now, "🤏 apps", "apps");
      if (old.count <= 1 && old.spread < 0.75 && count >= 4 && spread > 1.05) return this.fire(now, "🖐 show desktop", "show_desktop");
    }

    // ---- index pointer (hand as trackpad) + pinch click ----
    const pinchD = d(lm[4], lm[8]) / palm;
    const pointLike = idx && !ring && !pinky;
    this.pointing = pointLike && !mid;
    if (this.pointing || (this.pinched && pointLike)) {
      const tip = lm[8];
      if (this.lastTip && !this.pinched) {
        const g = 2.6;
        this.cursor.x = Math.max(0, Math.min(window.screen.width - 1, this.cursor.x - (tip.x - this.lastTip.x) * window.screen.width * g));
        this.cursor.y = Math.max(0, Math.min(window.screen.height - 1, this.cursor.y + (tip.y - this.lastTip.y) * window.screen.height * g));
        act.move(this.cursor.x, this.cursor.y);
      }
      this.lastTip = tip;
    } else this.lastTip = null;

    if (!this.pinched && pinchD < 0.28 && !ring && !pinky) {
      this.pinched = true;
      act.click("left");
      this.overview = false; // clicking a window in Mission Control/Exposé exits it
      this.onEvent("👌 pinch → click");
    } else if (this.pinched && pinchD > 0.45) this.pinched = false;

    // ---- two-finger scroll ----
    if (idx && mid && !ring && !pinky) {
      const y = (lm[8].y + lm[12].y) / 2;
      if (this.lastTwo !== null) {
        const dy = (y - this.lastTwo) * 120;
        if (Math.abs(dy) > 0.6) act.scroll(Math.round(-dy));
      }
      this.lastTwo = y;
    } else this.lastTwo = null;
  }

  private fire(now: number, label: string, kind: string) {
    this.cool = now + 1100;
    this.hist = [];
    if (["mission_control", "app_expose", "show_desktop", "apps"].includes(kind)) {
      this.overview = true;
      this.overviewAt = now;
    }
    act.gesture(kind);
    this.onEvent(label);
  }
}
