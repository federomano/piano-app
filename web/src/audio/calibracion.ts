/*
 * Calibración del teclado (PIA-104). El Casio es digital: cada tecla suena siempre igual. Si se toca cada nota sola una vez,
 * se guarda cómo evoluciona su espectro desde el ataque (cuánta energía hay en su fundamental y en sus primeros armónicos,
 * cuadro a cuadro). Con eso se puede saber cuánto «trae de fábrica» una nota grave en las frecuencias de las notas agudas
 * (el Do3 trae un Do5 adentro) y distinguir «Do3 solo» de «Do3 + Do5».
 */
import { HOP, MIN_SCORE, type Espectro, hzDeMidi } from "./detector";

const TOLERANCIA_RIVAL = 0.3;
/** Por debajo de esta nota (Do3) el detector titila, y se acepta algo más flojo. */
const GRAVES_HASTA = 48;

export const CLAVE_CALIBRACION = "piano.calibracion";
/** Armónicos que se guardan por nota (el 1.º es la fundamental). */
export const ARMONICOS_CALIBRADOS = 12;
/** Cuadros que se graban por nota desde el ataque (unos 1,9 s a 44,1 kHz). */
export const CUADROS_POR_NOTA = 40;
/** Cuadros de antes del ataque que se guardan, porque el detector se entera con un poco de retraso. */
const CUADROS_PREVIOS = 2;
/** Do2 y Do6: las 49 teclas del CA-100. */
export const NOTA_DESDE = 36;
export const NOTA_HASTA = 84;

export interface PerfilNota {
  midi: number;
  /** Duración de un cuadro, en milisegundos. */
  cuadroMs: number;
  /** `niveles[cuadro][k-1]`: dB sobre el ruido en el armónico k de la nota. Un cuadro es la ventana de análisis, a `cuadroMs` del anterior. */
  niveles: number[][];
}

export interface Calibracion {
  version: 1;
  /** Cuándo se hizo (ISO). */
  fecha: string;
  notas: Record<string, PerfilNota>;
}

export const calibracionVacia = (): Calibracion => ({ version: 1, fecha: new Date().toISOString(), notas: {} });

export function leerCalibracion(texto: string | null): Calibracion {
  if (!texto) return calibracionVacia();
  try {
    const v = JSON.parse(texto) as Partial<Calibracion>;
    if (v.version !== 1 || typeof v.notas !== "object" || v.notas === null) return calibracionVacia();
    const notas: Record<string, PerfilNota> = {};
    for (const [k, p] of Object.entries(v.notas)) {
      if (p && typeof p.midi === "number" && typeof p.cuadroMs === "number" && Array.isArray(p.niveles) && p.niveles.every((f) => Array.isArray(f) && f.every((n) => typeof n === "number"))) notas[k] = p;
    }
    return { version: 1, fecha: typeof v.fecha === "string" ? v.fecha : new Date().toISOString(), notas };
  } catch {
    return calibracionVacia();
  }
}

export function guardarCalibracion(almacen: Pick<Storage, "setItem"> | null, c: Calibracion): boolean {
  try {
    almacen?.setItem(CLAVE_CALIBRACION, JSON.stringify(c, (_, v: unknown) => (typeof v === "number" ? Math.round(v * 10) / 10 : v)));
    return almacen !== null;
  } catch {
    return false;
  }
}

export type EstadoGrabacion = "esperando" | "grabando" | "lista" | "pronto" | "otra";

/** Qué parte de los cuadros grabados tiene que «sonar» como la nota pedida para darla por buena. */
const MIN_SUENA = 0.3;

/**
 * Graba el perfil de UNA nota: espera a que se la oiga sonar, y guarda los cuadros desde el ataque. Si la tecla se suelta antes
 * de tiempo (la señal se cierra), descarta lo grabado (`pronto`) y vuelve a esperar.
 */
export class GrabadorDeNota {
  estado: EstadoGrabacion = "esperando";
  private previos: number[][] = [];
  private cuadros: number[][] = [];
  private sonabaAntes = false;
  private suenan = 0;
  private tiempos: number[] = [];
  private tPrevios: number[] = [];

  /** `cuadroMs`: separación esperada entre análisis (se usa si no se pasan los instantes). */
  constructor(
    readonly midi: number,
    private readonly cuadroMs: number,
  ) {}

  /** Cuánto lleva grabado (0 a 1). */
  get avance(): number {
    return this.estado === "lista" ? 1 : this.cuadros.length / CUADROS_POR_NOTA;
  }

  /** Un análisis nuevo. `abierta`: la compuerta de ruido deja pasar señal. */
  actualizar(espectro: Espectro, abierta: boolean, tMs?: number): EstadoGrabacion {
    if (this.estado === "lista") return this.estado;
    const fila = Array.from({ length: ARMONICOS_CALIBRADOS }, (_, i) => espectro.nivelDb(hzDeMidi(this.midi) * (i + 1)));
    const t = tMs ?? (this.tiempos.length > 0 ? (this.tiempos.at(-1) as number) + this.cuadroMs : this.tPrevios.length * this.cuadroMs);
    if (this.estado === "pronto" || this.estado === "otra") this.estado = "esperando";
    // «Suena» acá es más flojo que en el detector: un Do2 grave titila (su rival es casi tan fuerte) pero igual es ese Do2.
    const d = espectro.detectar(this.midi);
    const suena = abierta && (this.midi >= GRAVES_HASTA ? d.suena : d.puntaje >= MIN_SCORE && d.puntaje >= d.rival - TOLERANCIA_RIVAL);
    if (this.estado === "esperando") {
      this.previos.push(fila);
      this.tPrevios.push(t);
      if (this.previos.length > CUADROS_PREVIOS) {
        this.previos.shift();
        this.tPrevios.shift();
      }
      // El ataque es cuando la señal se abre (un Do2 grave titila en el detector; la señal no).
      if (abierta && !this.sonabaAntes) {
        this.cuadros = [...this.previos];
        this.tiempos = [...this.tPrevios];
        this.suenan = suena ? 1 : 0;
        this.estado = "grabando";
      }
      this.sonabaAntes = abierta;
      return this.estado;
    }
    // grabando
    if (!abierta) {
      this.cuadros = [];
      this.tiempos = [];
      this.estado = "pronto";
      this.sonabaAntes = false;
      return this.estado;
    }
    this.cuadros.push(fila);
    this.tiempos.push(t);
    if (suena) this.suenan++;
    if (this.cuadros.length >= CUADROS_POR_NOTA) {
      if (this.suenan / this.cuadros.length >= MIN_SUENA) this.estado = "lista";
      else {
        this.cuadros = [];
        this.tiempos = [];
        this.estado = "otra";
        this.sonabaAntes = true; // sigue sonando lo otro: esperar a que se calle
      }
    }
    return this.estado;
  }

  perfil(): PerfilNota | null {
    if (this.estado !== "lista") return null;
    const n = this.cuadros.length;
    const medio = n > 1 ? ((this.tiempos[n - 1] as number) - (this.tiempos[0] as number)) / (n - 1) : this.cuadroMs;
    return { midi: this.midi, cuadroMs: Math.round(medio * 10) / 10, niveles: this.cuadros.slice(0, CUADROS_POR_NOTA) };
  }
}

/** Cuánto dura un cuadro (ms) para una frecuencia de muestreo. */
export const cuadroMsDe = (rate: number): number => (HOP / rate) * 1000;
