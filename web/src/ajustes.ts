/*
 * Los ajustes de la app (PIA-93): velocidad, manos, metrónomo, lectura, silencio y si el panel está abierto.
 * Se guardan en este dispositivo (cada dispositivo tiene los suyos) y se recuerdan al volver a abrir.
 */
export interface Ajustes {
  /** Velocidad en porcentaje (10 a 200, de a 5). */
  speed: number;
  right: boolean;
  left: boolean;
  metronome: boolean;
  countIn: boolean;
  names: boolean;
  fingers: boolean;
  /** Notas silenciadas (el metrónomo sigue). */
  muted: boolean;
  panelOpen: boolean;
  /** Cómo se decide que se tocó lo que espera el modo «Esperar» (PIA-33). */
  waitCriterion: "exacto" | "mayoria";
  /** Con «Esperar» prendido, se oye lo que entra (el Casio por cable) a través de la app. */
  waitMonitor: boolean;
}

export const SPEED_MIN = 10;
export const SPEED_MAX = 200;
export const SPEED_STEP = 5;

export const DEFAULTS: Readonly<Ajustes> = {
  speed: 100,
  right: true,
  left: true,
  metronome: false,
  countIn: false,
  names: false,
  fingers: false,
  muted: false,
  panelOpen: false,
  waitCriterion: "mayoria",
  waitMonitor: true,
};

/** Velocidad válida más cercana: de 10 a 200, en pasos de 5. */
export function normalizeSpeed(value: number): number {
  if (!Number.isFinite(value)) return DEFAULTS.speed;
  const stepped = Math.round(value / SPEED_STEP) * SPEED_STEP;
  return Math.min(SPEED_MAX, Math.max(SPEED_MIN, stepped));
}

const KEY = "piano.ajustes";

/** Lo que usa para guardar (localStorage o uno de mentira en las pruebas). */
export interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Lee lo guardado; todo lo que falte o venga raro vuelve al valor de fábrica. */
export function parseAjustes(text: string | null): Ajustes {
  const out: Ajustes = { ...DEFAULTS };
  if (!text) return out;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return out;
  }
  if (typeof raw !== "object" || raw === null) return out;
  const o = raw as Record<string, unknown>;
  if (typeof o.speed === "number") out.speed = normalizeSpeed(o.speed);
  for (const k of ["right", "left", "metronome", "countIn", "names", "fingers", "muted", "panelOpen", "waitMonitor"] as const) {
    if (typeof o[k] === "boolean") out[k] = o[k];
  }
  if (o.waitCriterion === "exacto" || o.waitCriterion === "mayoria") out.waitCriterion = o.waitCriterion;
  return out;
}

export class AjustesStore {
  private value: Ajustes;
  private listeners: Array<(a: Ajustes, changed: ReadonlyArray<keyof Ajustes>) => void> = [];

  constructor(private readonly storage: Storage | null) {
    let text: string | null = null;
    try {
      text = storage?.getItem(KEY) ?? null;
    } catch {
      /* sin acceso al almacenamiento: se usan los valores de fábrica */
    }
    this.value = parseAjustes(text);
  }

  get(): Readonly<Ajustes> {
    return this.value;
  }

  /** Cambia uno o varios ajustes, los guarda y avisa a quien escucha (solo si algo cambió de verdad). */
  set(patch: Partial<Ajustes>): void {
    const next: Ajustes = { ...this.value, ...patch };
    next.speed = normalizeSpeed(next.speed);
    const changed = (Object.keys(next) as Array<keyof Ajustes>).filter((k) => next[k] !== this.value[k]);
    if (changed.length === 0) return;
    this.value = next;
    try {
      this.storage?.setItem(KEY, JSON.stringify(next));
    } catch {
      /* no se pudo guardar: sigue funcionando en esta sesión */
    }
    for (const l of this.listeners) l(next, changed);
  }

  onChange(listener: (a: Ajustes, changed: ReadonlyArray<keyof Ajustes>) => void): void {
    this.listeners.push(listener);
  }
}
