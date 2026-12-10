import { FaceLandmarker, FilesetResolver, HandLandmarker, DrawingUtils } from "@mediapipe/tasks-vision";
import { FaceControl } from "./face";
import { HandControl } from "./hands";

const REMOTE = {
  face: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
  hand: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
};

/** Use the vendored model if present, otherwise fall back to Google's CDN. */
async function modelPath(local: string, remote: string) {
  try {
    // Vite answers missing files with index.html (200), so check the content type too.
    const r = await fetch(local, { method: "HEAD" });
    const type = r.headers.get("content-type") ?? "";
    if (r.ok && !type.includes("html") && Number(r.headers.get("content-length") ?? 0) > 100000) return local;
  } catch {}
  return remote;
}

export class HandsFree {
  face: FaceControl;
  hands: HandControl;
  private fl?: FaceLandmarker;
  private hl?: HandLandmarker;
  private stream?: MediaStream;
  private raf = 0;
  running = false;

  constructor(private video: HTMLVideoElement, private canvas: HTMLCanvasElement, onEvent: (name: string) => void) {
    this.face = new FaceControl(onEvent);
    this.hands = new HandControl(onEvent);
  }

  async start() {
    if (this.running) return;
    const fileset = await FilesetResolver.forVisionTasks("/mediapipe-wasm");
    // Try the local model first; if it's corrupt/partial, fall back to Google's CDN.
    const withFallback = async <T,>(local: string, remote: string, mk: (p: string) => Promise<T>) => {
      try {
        return await mk(await modelPath(local, remote));
      } catch (e) {
        console.warn("local model failed, using CDN", local, e);
        return await mk(remote);
      }
    };
    const make = async (delegate: "GPU" | "CPU") => {
      this.fl ??= await withFallback("/models/face_landmarker.task", REMOTE.face, (p) =>
        FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: p, delegate },
          runningMode: "VIDEO",
          numFaces: 1,
          outputFaceBlendshapes: true,
        }),
      );
      this.hl ??= await withFallback("/models/hand_landmarker.task", REMOTE.hand, (p) =>
        HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: p, delegate },
          runningMode: "VIDEO",
          numHands: 1,
        }),
      );
    };
    try {
      await make("GPU");
    } catch (e) {
      console.warn("GPU delegate failed, using CPU", e);
      await make("CPU");
    }
    this.stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: "user" }, audio: false });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.face.recenter();
    this.running = true;
    this.loop();
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.video.srcObject = null;
    const ctx = this.canvas.getContext("2d");
    ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  private lastT = -1;
  private loop = () => {
    if (!this.running) return;
    const now = performance.now();
    if (this.video.readyState >= 2 && this.video.currentTime !== this.lastT && this.fl && this.hl) {
      this.lastT = this.video.currentTime;
      const fr = this.fl.detectForVideo(this.video, now);
      const hr = this.hl.detectForVideo(this.video, now);
      this.hands.process(hr, now);
      this.face.paused = this.hands.pointing;
      this.face.process(fr, now);
      this.draw(fr.faceLandmarks?.[0], hr.landmarks?.[0]);
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  private draw(face?: { x: number; y: number }[], hand?: any[]) {
    const c = this.canvas;
    c.width = this.video.videoWidth || 640;
    c.height = this.video.videoHeight || 480;
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, c.width, c.height);
    if (face) {
      ctx.fillStyle = "#f7a8ee";
      for (let i = 0; i < face.length; i += 4) {
        ctx.fillRect(face[i].x * c.width - 1, face[i].y * c.height - 1, 2, 2);
      }
      ctx.fillStyle = "#39ff88";
      for (const i of [468, 473, 1]) if (face[i]) ctx.fillRect(face[i].x * c.width - 3, face[i].y * c.height - 3, 6, 6);
    }
    if (hand) {
      const du = new DrawingUtils(ctx);
      du.drawConnectors(hand, HandLandmarker.HAND_CONNECTIONS, { color: "#39ff88", lineWidth: 3 });
      du.drawLandmarks(hand, { color: "#fff", radius: 3 });
    }
  }
}
