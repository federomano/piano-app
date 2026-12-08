/*
 * Modo esperar (PIA-33): la partitura se queda quieta en lo que hay que tocar y avanza recién cuando se oye que Fede lo tocó.
 *
 * Acá está la parte que decide (sin audio ni pantalla): armar la lista de «qué hay que tocar ahora» a partir de la partitura
 * y, cada vez que se analiza un tramo de audio, decidir si se tocó el grupo esperado y hay que pasar al siguiente.
 */
import type { Hand, Note, Score } from "../score/model";
import { analizar, type Criterio, type Espectro, SeguidorDeConjunto } from "./detector";
import { type Calibracion, refinarGrupo } from "./calibracion";

/** Lo que hay que tocar al mismo tiempo: todas las notas que empiezan en ese instante. */
export interface Grupo {
  tick: number;
  midis: number[];
}

/** Los grupos que hay que tocar, en orden. Las ligaduras no se vuelven a tocar, los adornos no se piden y se respetan las manos activas. */
export function gruposEsperados(score: Pick<Score, "notes">, manos: Readonly<Record<Hand, boolean>> = { right: true, left: true }): Grupo[] {
  const notas = score.notes.filter((n) => manos[n.hand] && !n.grace);
  const prolongan = (b: Note): boolean =>
    notas.some((a) => a.tiedToNext && a.hand === b.hand && a.pitch.midi === b.pitch.midi && a.startTick + a.durationTicks === b.startTick);
  const porTick = new Map<number, Set<number>>();
  for (const n of notas) {
    if (prolongan(n)) continue;
    const set = porTick.get(n.startTick) ?? new Set<number>();
    set.add(n.pitch.midi);
    porTick.set(n.startTick, set);
  }
  return [...porTick.keys()]
    .sort((a, b) => a - b)
    .map((tick) => ({ tick, midis: [...(porTick.get(tick) as Set<number>)].sort((a, b) => a - b) }));
}

/** Índice del primer grupo que empieza en `tick` o después (el que toca esperar si la partitura está parada ahí). */
export function indiceDesde(grupos: readonly Grupo[], tick: number): number {
  const i = grupos.findIndex((g) => g.tick >= tick - 0.5);
  return i < 0 ? grupos.length : i;
}

/** Cuánto tiene que subir el puntaje de una nota esperada (respecto de hace un momento) para contar como un ataque suyo. */
export const ATAQUE_PUNTAJE = 0.8;
/**
 * Si el grupo nuevo comparte notas con el anterior, el ataque del anterior todavía se está «metiendo» en la ventana de análisis
 * (dura unos 190 ms) y haría subir esas notas: se espera este tiempo (ms) antes de creer en un ataque nuevo.
 */
export const REFRACTARIO_MS = 260;
/** Una nota repetida cuenta como golpe nuevo si el volumen general sube al menos esto (dB) respecto de los últimos análisis. */
export const SUBIDA_VOLUMEN_DB = 6;
const HISTORIA_VOLUMEN = 3;
/** Igual, si la nota esperada coincide con un armónico de la que se acaba de tocar. */
export const REFRACTARIO_ECO_MS = 420;
/** Cuántos análisis hacia atrás se mira para saber «lo que venía». */
const HISTORIA = 2;

export interface Medida {
  /** Hora de este análisis (ms). */
  t: number;
  /** El tramo de audio analizado (null = todavía no hay audio). */
  espectro: Espectro | null;
  /** Nivel del último instante (dB); hoy solo informa. */
  rmsDb: number;
  /** ¿La compuerta de ruido está abierta (hay sonido)? */
  abierta: boolean;
}

export class Esperador {
  private i: number;
  private seguidor: SeguidorDeConjunto;
  /** Los últimos puntajes de cada nota del grupo esperado, para notar cuándo una nota recién se ataca. */
  private readonly historia = new Map<number, number[]>();
  private ultimoAtaque = Number.NEGATIVE_INFINITY;
  /** Hora (ms) del ataque que hizo avanzar la última vez. */
  ataqueDelAcierto = Number.NEGATIVE_INFINITY;
  private desde = Number.NEGATIVE_INFINITY;
  /** Los últimos volúmenes generales (dB), para notar un golpe aunque la misma nota siga sonando. */
  private volumenes: number[] = [];
  /** Hasta qué hora (ms) no se acepta un golpe nuevo: después de acertar, el golpe anterior todavía está entrando en la ventana de análisis. */
  private bloqueadoHasta = Number.NEGATIVE_INFINITY;

  constructor(
    readonly grupos: readonly Grupo[],
    readonly criterio: Criterio = "mayoria",
    indice = 0,
    /** La calibración del teclado (PIA-104): con ella se distingue una nota aguda de un armónico de una grave que suena. */
    private readonly calibracion: Calibracion | null = null,
  ) {
    this.i = Math.max(0, Math.min(indice, grupos.length));
    this.seguidor = this.nuevoSeguidor();
  }

  private nuevoSeguidor(): SeguidorDeConjunto {
    return new SeguidorDeConjunto(this.actual?.midis ?? [], this.criterio);
  }

  get indice(): number {
    return this.i;
  }

  /** Lo que se espera ahora (null si ya se tocó todo). */
  get actual(): Grupo | null {
    return this.grupos[this.i] ?? null;
  }

  get terminado(): boolean {
    return this.i >= this.grupos.length;
  }

  /** Salta a otro grupo (por ejemplo, si se mueve la partitura a mano). */
  irA(indice: number): void {
    this.i = Math.max(0, Math.min(indice, this.grupos.length));
    this.reiniciar();
  }

  /** Vuelve a esperar el grupo actual desde cero (la hora a partir de la cual cuenta un ataque la fija la próxima medida). */
  reiniciar(): void {
    this.seguidor = this.nuevoSeguidor();
    this.historia.clear();
    this.ultimoAtaque = Number.NEGATIVE_INFINITY;
    this.desde = Number.NEGATIVE_INFINITY;
    this.bloqueadoHasta = Number.NEGATIVE_INFINITY;
    this.volumenes = [];
  }

  /** Procesa un análisis. Devuelve true si se tocó el grupo esperado y ya se pasó al siguiente. */
  actualizar(m: Medida): boolean {
    const grupo = this.actual;
    if (!grupo) return false;
    if (this.desde === Number.NEGATIVE_INFINITY) this.desde = m.t;
    const subidaDeVolumen = this.volumenes.length > 0 ? m.rmsDb - Math.min(...this.volumenes) : 0;
    this.volumenes = [...this.volumenes, m.rmsDb].slice(-HISTORIA_VOLUMEN);
    if (!m.espectro || !m.abierta) return false;
    // Un ataque es una subida del puntaje de alguna nota esperada (así el ataque de otra nota, o una nota que sigue sonando, no cuentan).
    // Si la nota se repite, la anterior sigue sonando y casi no «sube» al volver a tocarla: ahí se mira el volumen general.
    const repetida = (this.grupos[this.i - 1]?.midis ?? []).some((x) => grupo.midis.includes(x));
    const golpeDeNota = this.huboAtaque(m.espectro, grupo.midis);
    if ((golpeDeNota || (repetida && subidaDeVolumen >= SUBIDA_VOLUMEN_DB)) && m.t >= this.bloqueadoHasta) this.ultimoAtaque = m.t;

    const r = m.espectro.detectarConjunto(grupo.midis);
    if (this.calibracion) {
      r.suenan = refinarGrupo(m.espectro, grupo.midis, r.suenan, this.calibracion);
      r.cuantas = r.suenan.filter(Boolean).length;
    }
    // En «exacto» se descartan como «de más» las notas del grupo anterior, que pueden seguir sonando.
    const anterior = new Set(this.grupos[this.i - 1]?.midis ?? []);
    // Si la nota se repite (todo lo que se pide ya sonaba en el grupo anterior), se mira siempre que no suene otra: si no, el
    // ataque de una nota equivocada pasaría por «nota repetida» porque la anterior todavía suena.
    const repetido = anterior.size > 0 && grupo.midis.every((x) => anterior.has(x));
    const mirarDeMas = this.criterio === "exacto" || repetido;
    const extras = mirarDeMas ? m.espectro.extras(grupo.midis).filter((x) => !anterior.has(x)) : [];
    const tocado = this.seguidor.actualizar({ ...r, extras }, m.t, mirarDeMas);
    if (tocado && this.ultimoAtaque > this.desde && m.t - this.ultimoAtaque <= 700) {
      this.ataqueDelAcierto = this.ultimoAtaque;
      const tocadas = grupo.midis;
      this.i++;
      this.seguidor = this.nuevoSeguidor();
      this.desde = m.t;
      // Un golpe que llega justo después de acertar es casi seguro el eco del anterior: el ataque de una nota que suena sola o los armónicos
      // de lo recién tocado (el quinto armónico de un Do3 cae sobre un Mi5). Los que coinciden con un armónico esperan un poco más.
      const eco = this.actual !== null && this.actual.midis.some((n) => tocadas.some((p) => esArmonico(p, n)));
      this.bloqueadoHasta = m.t + (eco ? REFRACTARIO_ECO_MS : REFRACTARIO_MS);
      this.historia.clear();
      if (this.actual) this.huboAtaque(m.espectro, this.actual.midis); // deja anotado cómo sonaba el grupo nuevo en este instante
      return true;
    }
    return false;
  }

  private huboAtaque(espectro: Espectro, midis: readonly number[]): boolean {
    let ataque = false;
    for (const midi of midis) {
      const ahora = espectro.puntaje(midi);
      const antes = this.historia.get(midi) ?? [];
      if (antes.length > 0 && ahora - Math.min(...antes) >= ATAQUE_PUNTAJE) ataque = true;
      this.historia.set(midi, [...antes, ahora].slice(-HISTORIA));
    }
    return ataque;
  }

  /** Cuántas de las notas del grupo actual se oyen ahora (para mostrarlo). */
  vistas(t: number): number[] {
    return this.seguidor.vistas(t);
  }

  deMas(t: number): number[] {
    return this.seguidor.deMas(t);
  }
}

/** ¿La nota [n] cae sobre uno de los primeros armónicos (del 2º al 8º) de la nota [p]? (la misma nota, o más grave, no) */
export function esArmonico(p: number, n: number): boolean {
  const d = n - p;
  for (let k = 2; k <= 8; k++) if (Math.abs(12 * Math.log2(k) - d) <= 0.45) return true;
  return false;
}

/** Atajo para probar: arma la Medida a partir de un tramo de audio. */
export function medidaDe(t: number, ventana: ArrayLike<number>, sampleRate: number, rmsDb: number, abierta: boolean): Medida {
  return { t, espectro: analizar(ventana, sampleRate), rmsDb, abierta };
}
