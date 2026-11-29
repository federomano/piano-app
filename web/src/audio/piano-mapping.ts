/*
 * Qué muestra grabada usar para tocar una nota (PIA-91). Mismo código que app/.../audio/PianoMapping.kt: hay una
 * muestra cada 3 semitonos (de La0 = 21 a Do8 = 108) en dos intensidades; las notas del medio se obtienen cambiando la
 * velocidad de reproducción (como mucho 1,5 semitonos).
 */
export const LOWEST = 21;
export const HIGHEST = 108;
export const STEP = 3;
export const SAMPLE_RATE = 44100;

/** Hasta esta intensidad (0..127) se usa la muestra suave; desde acá, la fuerte. */
const LOUD_FROM = 85;

/** Niveles del control de graves: 0 = completos, 1 = suaves (el de siempre), 2 = mínimos. */
export const BASS_LEVELS = 3;
export const DEFAULT_BASS = 1;

/** Hasta Mi3 (52) las notas se van atenuando hacia abajo; el parlante de un celular no reproduce bien lo más grave. */
const BASS_KNEE = 52;
const BASS_MAX_CUT_DB = [0, 12, 24];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Multiplicador de volumen (0..1) para una nota según el nivel de graves: sin cambio desde Mi3 para arriba, y hasta -12 / -24 dB en La0. */
export function bassFactor(midi: number, level: number): number {
  const cut = BASS_MAX_CUT_DB[clamp(level, 0, BASS_LEVELS - 1)]!;
  const t = clamp((BASS_KNEE - clamp(midi, LOWEST, HIGHEST)) / (BASS_KNEE - LOWEST), 0, 1);
  return Math.pow(10, -(cut * t) / 20);
}

export interface Pick {
  readonly sampleNote: number;
  readonly loud: boolean;
  /** Velocidad de reproducción de la muestra (1 = tal cual se grabó). */
  readonly rate: number;
  readonly gain: number;
  /** Ruta de la muestra, por ejemplo `piano/p060s.pcm`. */
  readonly fileName: string;
}

export const fileNameOf = (sampleNote: number, loud: boolean): string =>
  `piano/p${String(sampleNote).padStart(3, "0")}${loud ? "f" : "s"}.pcm`;

/** Las notas con muestra grabada: La0, Do1, Re#1... hasta Do8. */
export const SAMPLE_NOTES: readonly number[] = Array.from({ length: Math.floor((HIGHEST - LOWEST) / STEP) + 1 }, (_, i) => LOWEST + i * STEP);

export function pick(midi: number, velocity = 90, bass = DEFAULT_BASS): Pick {
  const note = clamp(midi, LOWEST, HIGHEST);
  const v = clamp(velocity, 1, 127);
  const sample = LOWEST + Math.floor((note - LOWEST + 1) / STEP) * STEP;
  const loud = v >= LOUD_FROM;
  // Una sola curva para las dos muestras: así, al cruzar de suave a fuerte (un crescendo) no hay salto de volumen.
  const gain = (0.1 + 0.9 * Math.pow(v / 127, 1.3)) * bassFactor(note, bass);
  return { sampleNote: sample, loud, rate: Math.pow(2, (note - sample) / 12), gain, fileName: fileNameOf(sample, loud) };
}
