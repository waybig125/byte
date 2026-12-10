/** One Euro filter — low jitter when still, low lag when moving fast. */
class LowPass {
  y: number | null = null;
  filter(x: number, a: number) {
    this.y = this.y === null ? x : a * x + (1 - a) * this.y;
    return this.y;
  }
}

export class OneEuro {
  private x = new LowPass();
  private dx = new LowPass();
  private last: number | null = null;
  constructor(public minCutoff = 1.0, public beta = 0.01, public dCutoff = 1.0) {}
  private alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  filter(v: number, tMs: number) {
    const dt = this.last === null ? 1 / 30 : Math.max(1e-3, (tMs - this.last) / 1000);
    this.last = tMs;
    const prev = this.x.y ?? v;
    const d = this.dx.filter((v - prev) / dt, this.alpha(this.dCutoff, dt));
    return this.x.filter(v, this.alpha(this.minCutoff + this.beta * Math.abs(d), dt));
  }
  reset() {
    this.x = new LowPass();
    this.dx = new LowPass();
    this.last = null;
  }
}
