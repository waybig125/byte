import { invoke } from "@tauri-apps/api/core";
import { IN_TAURI, send } from "../lib/bus";

/** OS actions for hands-free mode. In a plain browser they just drive the preview mascot. */
export const act = {
  move(x: number, y: number) {
    if (IN_TAURI) invoke("mouse_move", { x, y }).catch(() => {});
    else send("cursor-pos", { x, y });
  },
  click(button: "left" | "right" = "left", double = false) {
    if (IN_TAURI) invoke("mouse_click", { button, double }).catch(() => {});
    send("ghost", { x: -999, y: -999, visible: false });
  },
  scroll(dy: number, dx = 0) {
    if (IN_TAURI) invoke("mouse_scroll", { dx, dy }).catch(() => {});
  },
  gesture(kind: string) {
    if (IN_TAURI) invoke("system_gesture", { kind }).catch(() => {});
  },
};
