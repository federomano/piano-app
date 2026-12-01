/*
 * Metrónomo (PIA-93): dónde caen los clics según la firma de compás. Mismo código que Metronome.kt. Va por posición en la
 * partitura (ticks), así sigue solo el tempo y la velocidad elegida.
 *
 * Un clic por tiempo; el primero de cada compás es el acentuado. En compases compuestos (6/8, 9/8, 12/8) el tiempo es la
 * negra con puntillo, y en los demás es la figura de abajo de la firma (2/2 → blanca, 4/4 → negra).
 */
import { type TimeSignatureChange, TICKS_PER_QUARTER } from "../score/model";
import type { Measure } from "../score/tools";

export interface Click {
  readonly tick: number;
  readonly accent: boolean;
}

/** Ticks que dura un tiempo en esa firma. */
export function beatTicks(signature: Pick<TimeSignatureChange, "numerator" | "denominator">): number {
  const compound = signature.denominator >= 8 && signature.numerator % 3 === 0;
  return compound ? (TICKS_PER_QUARTER * 3) / 2 : (4 * TICKS_PER_QUARTER) / signature.denominator;
}

/** Cuántos clics tiene la cuenta de un compás antes de empezar (4 en un 4/4, 3 en un 3/4, 2 en un 6/8). */
export function countInBeats(signature: Pick<TimeSignatureChange, "numerator" | "denominator">): number {
  const measureTicks = (signature.numerator * 4 * TICKS_PER_QUARTER) / signature.denominator;
  return Math.max(1, Math.floor(measureTicks / beatTicks(signature)));
}

export class Metronome {
  readonly clicks: readonly Click[];
  private next = 0;

  constructor(measures: readonly Measure[]) {
    const out: Click[] = [];
    for (const m of measures) {
      const beat = beatTicks(m.timeSignature);
      // La grilla de la anacrusa se alinea con el final del compás, no con el principio.
      let t = m.startTick - m.gridOffset;
      while (t < m.endTick) {
        if (t >= m.startTick) out.push({ tick: t, accent: t === m.startTick && m.gridOffset === 0 });
        t += beat;
      }
    }
    this.clicks = out;
  }

  /** Empieza a mirar desde [tick]: los clics que caen antes no suenan; el que cae justo en [tick] sí. */
  reset(tick: number): void {
    const i = this.clicks.findIndex((c) => c.tick >= tick);
    this.next = i < 0 ? this.clicks.length : i;
  }

  /** La posición llegó a [tick]: avisa de cada clic que cayó hasta ahí. */
  advance(tick: number, onClick: (click: Click) => void): void {
    while (this.next < this.clicks.length && this.clicks[this.next]!.tick <= tick) onClick(this.clicks[this.next++]!);
  }
}
