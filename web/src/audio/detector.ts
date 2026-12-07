/*
 * Detector de la nota esperada (PIA-96). Es el mismo algoritmo que ya se probó en la versión Android (NoteDetector.kt): mira el
 * último tramo de audio (unos 190 ms) y, para la nota esperada, busca energía en su frecuencia y en las de sus armónicos
 * (los pitidos más agudos que acompañan a cada nota de piano). La nota cuenta como «suena» si tiene bastante más energía que el
 * ruido de fondo y más puntaje que sus confusiones típicas: la misma nota una octava arriba o abajo, las vecinas y las quintas.
 *
 * Las muestras son números de -1 a 1 (como las entrega el navegador). No guarda audio: solo la ventana de análisis.
 */

/** Muestras que se miran (unos 186 ms a 44,1 kHz): alcanza para las notas más graves. */
export const WINDOW = 8192;
/** Cada cuántas muestras nuevas conviene volver a analizar (unos 46 ms). */
export const HOP = 2048;
export const TOLERANCE_CENTS = 35;
export const HARMONICS = 6;
export const FUNDAMENTAL_FROM_MIDI = 48;
export const FUNDAMENTAL_WEIGHT = 2;
/** Puntaje mínimo para decir que la nota suena (en «veces sobre el ruido», en logaritmo). */
export const MIN_SCORE = 2;
/** Cuánto más que sus rivales tiene que sacar la nota esperada. */
export const MARGIN = 0.15;
/** Diferencias en semitonos con las notas con las que se confunde: octavas, vecinas, quintas y cuartas. */
export const RIVALS: readonly number[] = [-12, 12, -1, 1, -2, 2, -7, 7, -5, 5];
/** Rango en el que se buscan notas de más (Do3 a Do7). */
export const EXTRAS_DESDE = 48;
export const EXTRAS_HASTA = 96;
/** Cuántos análisis seguidos tiene que aparecer una nota de más para darla por tocada (descarta falsas alarmas sueltas). */
export const EXTRAS_SEGUIDOS = 5;
/** Puntaje mínimo (más exigente que el de las esperadas) para dar una nota de más por tocada: las notas tocadas de verdad sacan 5 o más; los ruidos sueltos, menos. */
export const MIN_SCORE_EXTRAS = 4;
/** Hasta qué armónico de una nota esperada se considera que «explica» la energía de otra nota. */
export const EXPLICADOS = 24;
export const LOWEST_MIDI = 21;
export const HIGHEST_MIDI = 108;

const PADDING = 4;
const NOISE_FROM_HZ = 50;
const NOISE_TO_HZ = 4000;
const N = WINDOW * PADDING;

const hann = Float64Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WINDOW - 1)));
const cosTabla = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos((-2 * Math.PI * i) / N));
const sinTabla = Float64Array.from({ length: N / 2 }, (_, i) => Math.sin((-2 * Math.PI * i) / N));

export interface Deteccion {
  /** ¿Suena la nota esperada? */
  suena: boolean;
  /** Qué tanto suena la nota esperada (0 = nada). Sin unidad: sirve para comparar. */
  puntaje: number;
  /** El mayor puntaje entre las notas con las que se suele confundir. */
  rival: number;
}

export interface ResultadoConjunto {
  notas: number[];
  /** Notas que suenan sin estar esperadas (si se pidió buscarlas). */
  extras?: number[];
  /** Para cada nota esperada (en el mismo orden): ¿suena? */
  suenan: boolean[];
  cuantas: number;
}

/** «exacto»: suenan todas las esperadas y ninguna de más. «mayoria»: alcanza con más de la mitad de las esperadas (y no se mira lo de más). */
export type Criterio = "exacto" | "mayoria";

/** Cuántas notas de un conjunto de `total` hacen falta para darlo por tocado. */
export function necesarias(total: number, criterio: Criterio): number {
  return criterio === "exacto" ? total : Math.floor(total / 2) + 1;
}

/**
 * Sigue un conjunto de notas esperadas a lo largo del tiempo: cada nota que se oye queda «vista» durante `toleranciaMs`, así
 * un acorde arpegiado rápido (notas con un pequeño desfase) también cuenta. El conjunto se da por tocado cuando hay las notas
 * necesarias vistas a la vez.
 */
export class SeguidorDeConjunto {
  private readonly vista = new Map<number, number>();
  /** Para cada nota de más: en cuántos análisis seguidos apareció y cuándo fue la última vez. */
  private readonly sobrantes = new Map<number, { seguidos: number; ultimo: number }>();

  constructor(
    readonly notas: readonly number[],
    readonly criterio: Criterio = "exacto",
    readonly toleranciaMs = 350,
  ) {}

  /** Anota lo que se oye en el instante `ahoraMs`. Devuelve si el conjunto está tocado. */
  actualizar(resultado: ResultadoConjunto, ahoraMs: number, mirarDeMas = this.criterio === "exacto"): boolean {
    resultado.notas.forEach((m, i) => {
      if (resultado.suenan[i]) this.vista.set(m, ahoraMs);
    });
    const ahora = new Set(resultado.extras ?? []);
    for (const m of ahora) {
      const previo = this.sobrantes.get(m);
      this.sobrantes.set(m, { seguidos: (previo?.seguidos ?? 0) + 1, ultimo: ahoraMs });
    }
    for (const m of [...this.sobrantes.keys()]) if (!ahora.has(m)) this.sobrantes.delete(m);
    return this.tocado(ahoraMs, mirarDeMas);
  }

  vistas(ahoraMs: number): number[] {
    return this.notas.filter((m) => ahoraMs - (this.vista.get(m) ?? -Infinity) <= this.toleranciaMs);
  }

  /** Notas de más confirmadas (aparecieron en varios análisis seguidos). */
  deMas(ahoraMs: number, mirar = this.criterio === "exacto"): number[] {
    if (!mirar) return [];
    return [...this.sobrantes].filter(([, v]) => v.seguidos >= EXTRAS_SEGUIDOS && ahoraMs - v.ultimo <= this.toleranciaMs).map(([m]) => m);
  }

  tocado(ahoraMs: number, mirarDeMas = this.criterio === "exacto"): boolean {
    if (this.notas.length === 0) return false;
    if (this.vistas(ahoraMs).length < necesarias(this.notas.length, this.criterio)) return false;
    return this.deMas(ahoraMs, mirarDeMas).length === 0;
  }

  reiniciar(): void {
    this.vista.clear();
    this.sobrantes.clear();
  }
}

export const hzDeMidi = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

/** El espectro de un tramo de audio, listo para consultar varias notas sin repetir la cuenta. */
export class Espectro {
  /**
   * Puntaje de una nota «sin contar lo que ya explican las notas esperadas»: se saltean los armónicos de `m` que caen sobre
   * un armónico (hasta el 24.º) de alguna nota esperada, porque esa energía puede venir de ellas. Devuelve 0 si quedan menos
   * de 2 armónicos propios.
   */
  puntajePropio(m: number, esperadas: readonly number[]): number {
    const f0 = hzDeMidi(m);
    const nyquist = this.hzPorBin * (this.magnitud.length - 1);
    const tol = 2 ** (TOLERANCE_CENTS / 1200);
    let suma = 0;
    let pesos = 0;
    let propios = 0;
    for (let h = 1; h <= HARMONICS; h++) {
      const f = f0 * h;
      const explicado = esperadas.some((e) => {
        const r = f / hzDeMidi(e);
        const k = Math.round(r);
        return k >= 1 && k <= EXPLICADOS && r <= k * tol && r >= k / tol;
      });
      if (explicado) continue;
      propios++;
      const l = f > nyquist * 0.9 ? 0 : Math.log(Math.max(this.banda(f) / this.base, 1));
      const w = h === 1 && m >= FUNDAMENTAL_FROM_MIDI ? FUNDAMENTAL_WEIGHT : 1;
      suma += w * l;
      pesos += w;
    }
    return propios >= 2 ? suma / pesos : 0;
  }

  /**
   * Notas que suenan sin estar entre las esperadas (para el criterio exacto). Mira de Do3 a Do7. Una suena de más si, sin
   * contar lo que explican las esperadas, tiene puntaje suficiente y le gana a las notas parecidas que no son esperadas.
   */
  extras(esperadas: readonly number[]): number[] {
    const propias = new Set(esperadas);
    const sobran: number[] = [];
    for (let m = EXTRAS_DESDE; m <= EXTRAS_HASTA; m++) {
      // Las notas a un semitono de una esperada no se juzgan: con un piano apenas desafinado se confunden con ella.
      if (propias.has(m) || propias.has(m - 1) || propias.has(m + 1)) continue;
      const puntaje = this.puntajePropio(m, esperadas);
      if (puntaje < MIN_SCORE_EXTRAS) continue;
      let rival = 0;
      for (const d of RIVALS) {
        const r = m + d;
        if (propias.has(r) || r < LOWEST_MIDI || r > HIGHEST_MIDI) continue;
        rival = Math.max(rival, this.puntajePropio(r, esperadas));
      }
      if (puntaje >= rival + MARGIN) sobran.push(m);
    }
    return sobran;
  }

  /** Verifica a la vez un conjunto de notas esperadas (un acorde, o las dos manos). */
  detectarConjunto(notas: readonly number[]): ResultadoConjunto {
    const todas = new Set(notas);
    const suenan = notas.map((m) => this.detectar(m, todas).suena);
    return { notas: [...notas], suenan, cuantas: suenan.filter(Boolean).length };
  }

  constructor(
    private readonly magnitud: Float32Array,
    private readonly hzPorBin: number,
    private readonly base: number,
  ) {}

  /** Cuánto sobresale del ruido de fondo la energía en `frecuencia`, en dB (puede ser negativo). Lo usa la calibración. */
  nivelDb(frecuencia: number): number {
    return 20 * Math.log10(Math.max(this.banda(frecuencia), 1e-12) / this.base);
  }

  private banda(frecuencia: number): number {
    const lo = Math.max(0, Math.trunc((frecuencia * 2 ** (-TOLERANCE_CENTS / 1200)) / this.hzPorBin));
    const hi = Math.min(this.magnitud.length - 1, Math.trunc((frecuencia * 2 ** (TOLERANCE_CENTS / 1200)) / this.hzPorBin));
    let mejor = 0;
    for (let k = lo; k <= hi; k++) {
      const v = this.magnitud[k] ?? 0;
      if (v > mejor) mejor = v;
    }
    return mejor;
  }

  /** Puntaje de una nota: promedio de cuánto sobresale de la base de ruido cada uno de sus primeros armónicos. */
  puntaje(midi: number): number {
    const f0 = hzDeMidi(midi);
    const nyquist = this.hzPorBin * (this.magnitud.length - 1);
    let suma = 0;
    let pesos = 0;
    for (let h = 1; h <= HARMONICS; h++) {
      const frecuencia = f0 * h;
      const l = frecuencia > nyquist * 0.9 ? 0 : Math.log(Math.max(this.banda(frecuencia) / this.base, 1));
      const w = h === 1 && midi >= FUNDAMENTAL_FROM_MIDI ? FUNDAMENTAL_WEIGHT : 1;
      suma += w * l;
      pesos += w;
    }
    return suma / pesos;
  }

  /**
   * `tambienEsperadas`: otras notas que también se esperan a la vez (un acorde). No cuentan como rivales de ésta, porque
   * van a sonar juntas y es lo normal que haya energía en sus frecuencias.
   */
  detectar(midiEsperada: number, tambienEsperadas: ReadonlySet<number> = new Set()): Deteccion {
    const propio = this.puntaje(midiEsperada);
    // Con varias notas esperadas a la vez (ej. Do3 + Do5), los rivales no cuentan lo que ya explican esas notas: si no, el
    // Do4 «le gana» al Do5 con los armónicos del Do3 (PIA-102).
    const conjunto = tambienEsperadas.size > 0 ? [...tambienEsperadas, midiEsperada] : null;
    let rival = 0;
    for (const d of RIVALS) {
      const m = midiEsperada + d;
      if (tambienEsperadas.has(m)) continue;
      if (m >= LOWEST_MIDI && m <= HIGHEST_MIDI) rival = Math.max(rival, conjunto ? this.puntajePropio(m, conjunto) : this.puntaje(m));
    }
    return { suena: propio >= MIN_SCORE && propio >= rival + MARGIN, puntaje: propio, rival };
  }
}

/** FFT en el lugar (Cooley-Tukey, tamaño N, potencia de 2). */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j] as number, re[i] as number];
      [im[i], im[j]] = [im[j] as number, im[i] as number];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const medio = len >> 1;
    const paso = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < medio; k++) {
        const cr = cosTabla[k * paso] as number;
        const ci = sinTabla[k * paso] as number;
        const a = i + k;
        const b = a + medio;
        const xr = (re[b] as number) * cr - (im[b] as number) * ci;
        const xi = (re[b] as number) * ci + (im[b] as number) * cr;
        re[b] = (re[a] as number) - xr;
        im[b] = (im[a] as number) - xi;
        re[a] = (re[a] as number) + xr;
        im[a] = (im[a] as number) + xi;
      }
    }
  }
}

/** Analiza un tramo de exactamente WINDOW muestras (de -1 a 1). */
export function analizar(muestras: ArrayLike<number>, sampleRate: number): Espectro {
  if (muestras.length !== WINDOW) throw new Error(`el tramo tiene que tener ${WINDOW} muestras`);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let i = 0; i < WINDOW; i++) re[i] = (muestras[i] ?? 0) * (hann[i] as number);
  fft(re, im);
  const bins = N / 2 + 1;
  const magnitud = new Float32Array(bins);
  for (let k = 0; k < bins; k++) magnitud[k] = Math.sqrt((re[k] as number) ** 2 + (im[k] as number) ** 2) / WINDOW;
  const hzPorBin = sampleRate / N;
  const desde = Math.trunc(NOISE_FROM_HZ / hzPorBin) + 1;
  const hasta = Math.trunc(NOISE_TO_HZ / hzPorBin);
  const ordenado = magnitud.slice(desde, hasta).sort();
  const base = (ordenado[Math.floor(ordenado.length / 2)] ?? 0) + 1e-6;
  return new Espectro(magnitud, hzPorBin, base);
}

/** Detector en vivo: va recibiendo audio y se queda con los últimos WINDOW datos. */
export class Detector {
  private readonly ventana = new Float32Array(WINDOW);
  private siguiente = 0;
  private llenas = 0;
  private nuevas = 0;

  constructor(readonly sampleRate = 44100) {}

  procesar(muestras: ArrayLike<number>): void {
    for (let i = 0; i < muestras.length; i++) {
      this.ventana[this.siguiente] = muestras[i] ?? 0;
      this.siguiente = (this.siguiente + 1) % WINDOW;
    }
    this.llenas = Math.min(WINDOW, this.llenas + muestras.length);
    this.nuevas += muestras.length;
  }

  /** ¿Ya hay suficiente audio acumulado como para analizar? */
  get listo(): boolean {
    return this.llenas >= WINDOW;
  }

  /** true si entró audio nuevo suficiente (un HOP) como para volver a analizar; lo marca como usado. */
  consumirNuevo(): boolean {
    if (!this.listo || this.nuevas < HOP) return false;
    this.nuevas = 0;
    return true;
  }

  reiniciar(): void {
    this.llenas = 0;
    this.siguiente = 0;
    this.nuevas = 0;
  }

  /** Espectro de la ventana actual (null si todavía no hay ventana completa). */
  espectro(): Espectro | null {
    if (!this.listo) return null;
    const ordenada = new Float32Array(WINDOW);
    for (let i = 0; i < WINDOW; i++) ordenada[i] = this.ventana[(this.siguiente + i) % WINDOW] as number;
    return analizar(ordenada, this.sampleRate);
  }

  detectar(midiEsperada: number): Deteccion {
    return this.espectro()?.detectar(midiEsperada) ?? { suena: false, puntaje: 0, rival: 0 };
  }
}

const NOMBRES = ["Do", "Do#", "Re", "Re#", "Mi", "Fa", "Fa#", "Sol", "Sol#", "La", "La#", "Si"];
/** «Do4», «Sol#3»… (Do central = Do4 = MIDI 60). */
export const nombreDeNota = (midi: number): string => `${NOMBRES[midi % 12]}${Math.floor(midi / 12) - 1}`;
