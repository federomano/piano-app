/*
 * Entrada de audio (PIA-95): captura del micrófono o del splitter sin que el navegador toque la señal, medidor de nivel
 * y compuerta de ruido. Las cuentas (nivel en dB, compuerta) están separadas del navegador para poder probarlas.
 */

/** Piso del medidor: por debajo de esto se muestra como silencio. */
export const DB_MIN = -90;

import { WINDOW } from "./detector";

/** Nivel de un bloque de muestras (-1 a 1) en dB respecto del máximo posible: valor eficaz (RMS) y pico. */
export function nivelDeBloque(muestras: ArrayLike<number>): { rms: number; pico: number } {
  let suma = 0;
  let max = 0;
  for (let i = 0; i < muestras.length; i++) {
    const v = muestras[i] ?? 0;
    suma += v * v;
    const a = Math.abs(v);
    if (a > max) max = a;
  }
  const rms = muestras.length > 0 ? Math.sqrt(suma / muestras.length) : 0;
  return { rms: aDb(rms), pico: aDb(max) };
}

export function aDb(amplitud: number): number {
  if (!(amplitud > 0)) return DB_MIN;
  return Math.max(DB_MIN, 20 * Math.log10(amplitud));
}

/**
 * Compuerta de ruido: se abre cuando el nivel pasa el umbral y se cierra recién cuando baja `histeresis` dB por debajo,
 * y mantiene `retencionMs` abierta para que no corte la cola de una nota.
 */
export class Compuerta {
  umbralDb: number;
  readonly histeresisDb: number;
  readonly retencionMs: number;
  private abierta = false;
  private ultimoFuerteMs = 0;

  constructor(umbralDb = -23, histeresisDb = 4, retencionMs = 150) {
    this.umbralDb = umbralDb;
    this.histeresisDb = histeresisDb;
    this.retencionMs = retencionMs;
  }

  get estaAbierta(): boolean {
    return this.abierta;
  }

  /** Procesa un nivel (dB) medido en el instante `ahoraMs`; devuelve si la compuerta queda abierta. */
  actualizar(nivelDb: number, ahoraMs: number): boolean {
    if (nivelDb >= this.umbralDb) {
      this.abierta = true;
      this.ultimoFuerteMs = ahoraMs;
    } else if (this.abierta && nivelDb < this.umbralDb - this.histeresisDb && ahoraMs - this.ultimoFuerteMs >= this.retencionMs) {
      this.abierta = false;
    }
    return this.abierta;
  }
}

/** Restricciones para pedir el audio sin procesar. */
export function restriccionesCrudas(deviceId?: string): MediaStreamConstraints {
  const audio: MediaTrackConstraints = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  };
  if (deviceId) audio.deviceId = { exact: deviceId };
  return { audio, video: false };
}

export interface EstadoProcesado {
  /** true si el navegador respetó el pedido de no tocar la señal. */
  sinProcesar: boolean;
  /** Qué quedó activado pese al pedido (en español). */
  activos: string[];
}

/** Mira lo que el navegador realmente aplicó (en Safari algunas opciones no se informan: se toman como apagadas). */
export function estadoProcesado(ajustes: MediaTrackSettings): EstadoProcesado {
  const activos: string[] = [];
  if (ajustes.echoCancellation === true) activos.push("cancelación de eco");
  if (ajustes.noiseSuppression === true) activos.push("reducción de ruido");
  if (ajustes.autoGainControl === true) activos.push("control automático de volumen");
  return { sinProcesar: activos.length === 0, activos };
}

export interface Dispositivo {
  id: string;
  nombre: string;
}

export function entradasDeAudio(lista: MediaDeviceInfo[]): Dispositivo[] {
  return lista
    .filter((d) => d.kind === "audioinput")
    .map((d, i) => ({ id: d.deviceId, nombre: d.label || `Entrada ${i + 1}` }));
}

/** Mensaje en español para un error de getUserMedia. */
export function mensajeDeError(e: unknown): string {
  const nombre = e instanceof DOMException ? e.name : "";
  switch (nombre) {
    case "NotAllowedError":
    case "SecurityError":
      return "No hay permiso para usar el micrófono. Habilitalo en los ajustes del navegador para este sitio y probá de nuevo.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No se encontró esa entrada de audio. Revisá que esté conectada y elegí otra de la lista.";
    case "NotReadableError":
      return "No se puede usar esa entrada: la tiene otra aplicación o el sistema.";
    default:
      return "No se pudo abrir el micrófono.";
  }
}

export interface Medicion {
  rmsDb: number;
  picoDb: number;
  abierta: boolean;
}

/** Captura en vivo: abre la entrada, la mide cuadro a cuadro y la cierra. */
export class Captura {
  private flujo: MediaStream | null = null;
  private contexto: AudioContext | null = null;
  private analizador: AnalyserNode | null = null;
  private analizadorLargo: AnalyserNode | null = null;
  private bufferLargo: Float32Array<ArrayBuffer> | null = null;
  private monitor: GainNode | null = null;
  private analizadorSalida: AnalyserNode | null = null;
  private bufferSalida: Float32Array<ArrayBuffer> | null = null;
  private buffer: Float32Array<ArrayBuffer> | null = null;
  readonly compuerta = new Compuerta();
  estado: EstadoProcesado = { sinProcesar: true, activos: [] };

  get activa(): boolean {
    return this.flujo !== null;
  }

  async iniciar(deviceId?: string): Promise<void> {
    this.detener();
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException("sin soporte", "NotFoundError");
    const flujo = await navigator.mediaDevices.getUserMedia(restriccionesCrudas(deviceId));
    const pista = flujo.getAudioTracks()[0];
    this.estado = pista ? estadoProcesado(pista.getSettings()) : { sinProcesar: true, activos: [] };
    const Contexto = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const contexto = new Contexto();
    await contexto.resume();
    const analizador = contexto.createAnalyser();
    analizador.fftSize = 2048;
    analizador.smoothingTimeConstant = 0;
    // Un segundo analizador con la ventana larga que necesita el detector de notas (PIA-96).
    const largo = contexto.createAnalyser();
    largo.fftSize = WINDOW;
    largo.smoothingTimeConstant = 0;
    const fuente = contexto.createMediaStreamSource(flujo);
    fuente.connect(analizador);
    fuente.connect(largo);
    this.analizadorLargo = largo;
    // «Escucharme»: la entrada va directo a la salida, con el volumen en 0 hasta que se pida.
    const monitor = contexto.createGain();
    monitor.gain.value = 0;
    fuente.connect(monitor);
    monitor.connect(contexto.destination);
    // Un tercer analizador mide lo que efectivamente sale hacia la salida (sirve para saber si el problema es de la entrada o de la salida).
    const salida = contexto.createAnalyser();
    salida.fftSize = 2048;
    monitor.connect(salida);
    this.analizadorSalida = salida;
    this.bufferSalida = new Float32Array(salida.fftSize);
    this.monitor = monitor;
    this.bufferLargo = new Float32Array(WINDOW);
    this.flujo = flujo;
    this.contexto = contexto;
    this.analizador = analizador;
    this.buffer = new Float32Array(analizador.fftSize);
  }

  /** Prende o apaga el paso directo de la entrada a la salida; `volumen` va de 0 a 1. */
  escucharme(activo: boolean, volumen: number): void {
    if (!this.monitor) return;
    // Safari solo deja sonar un contexto de audio que se activó con un toque del usuario: se pide acá, que viene de un clic.
    if (activo && this.contexto?.state !== "running") void this.contexto?.resume();
    this.monitor.gain.value = activo ? Math.min(1, Math.max(0, volumen)) : 0;
  }

  /** Estado del audio del navegador («running» = andando; «suspended» = frenado y no suena nada). */
  get estadoAudio(): string {
    return this.contexto?.state ?? "sin audio";
  }

  /** Nivel (dB) de lo que sale por el paso directo, ya con el volumen aplicado. */
  nivelSalidaDb(): number {
    if (!this.analizadorSalida || !this.bufferSalida) return DB_MIN;
    this.analizadorSalida.getFloatTimeDomainData(this.bufferSalida);
    return nivelDeBloque(this.bufferSalida).rms;
  }

  /** Un pitido corto por la misma salida, para probar que el navegador puede sonar. */
  async pitido(): Promise<void> {
    const c = this.contexto;
    if (!c) return;
    await c.resume();
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.frequency.value = 440;
    g.gain.value = 0.15;
    osc.connect(g);
    g.connect(c.destination);
    osc.start();
    osc.stop(c.currentTime + 0.4);
  }

  /** Demora estimada del paso directo (entrada → salida), en milisegundos. */
  get demoraMs(): number {
    const c = this.contexto;
    if (!c) return 0;
    return Math.round((c.baseLatency + (c.outputLatency || 0)) * 1000);
  }

  get sampleRate(): number {
    return this.contexto?.sampleRate ?? 44100;
  }

  /** Los últimos WINDOW datos de audio, para el detector de notas (null si no está capturando). */
  ventanaLarga(): Float32Array | null {
    if (!this.analizadorLargo || !this.bufferLargo) return null;
    this.analizadorLargo.getFloatTimeDomainData(this.bufferLargo);
    return this.bufferLargo;
  }

  /** Identificador de la entrada que quedó en uso. */
  entradaActual(): string | undefined {
    return this.flujo?.getAudioTracks()[0]?.getSettings().deviceId;
  }

  /** Nivel del último bloque (null si no está capturando). */
  medir(ahoraMs: number): Medicion | null {
    if (!this.analizador || !this.buffer) return null;
    this.analizador.getFloatTimeDomainData(this.buffer);
    const { rms, pico } = nivelDeBloque(this.buffer);
    return { rmsDb: rms, picoDb: pico, abierta: this.compuerta.actualizar(rms, ahoraMs) };
  }

  detener(): void {
    this.flujo?.getTracks().forEach((p) => p.stop());
    void this.contexto?.close();
    this.flujo = null;
    this.contexto = null;
    this.analizador = null;
    this.analizadorLargo = null;
    this.bufferLargo = null;
    this.monitor = null;
    this.analizadorSalida = null;
    this.bufferSalida = null;
    this.buffer = null;
  }
}

export const UMBRAL_MIN = -80;
export const UMBRAL_MAX = -10;
export const UMBRAL_INICIAL = -23;
export const VOLUMEN_INICIAL = 0.5;

export interface AjustesEntrada {
  deviceId: string;
  umbralDb: number;
  /** Volumen del paso directo «Escucharme» (0 a 1). El paso directo siempre arranca apagado. */
  volumen: number;
}

/** Ajustes guardados de la entrada; cualquier cosa rara vuelve a los valores de fábrica. */
export function leerAjustesEntrada(texto: string | null): AjustesEntrada {
  const base: AjustesEntrada = { deviceId: "", umbralDb: UMBRAL_INICIAL, volumen: VOLUMEN_INICIAL };
  if (!texto) return base;
  try {
    const o = JSON.parse(texto) as Partial<AjustesEntrada> | null;
    const u = Number(o?.umbralDb);
    const v = o?.volumen === undefined || o.volumen === null ? NaN : Number(o.volumen);
    return {
      deviceId: typeof o?.deviceId === "string" ? o.deviceId : "",
      umbralDb: Number.isFinite(u) ? Math.min(UMBRAL_MAX, Math.max(UMBRAL_MIN, Math.round(u))) : UMBRAL_INICIAL,
      volumen: Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : VOLUMEN_INICIAL,
    };
  } catch {
    return base;
  }
}
