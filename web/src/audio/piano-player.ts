/*
 * Piano con muestras grabadas, con Web Audio (PIA-91). Las 61 muestras son las mismas del Pixel (archivos .pcm de 16 bits,
 * 44100 Hz, mono): se cargan una vez y cada nota es una fuente que lee la muestra a cierta velocidad, con volumen propio y
 * un apagado suave al soltar la tecla. Un limitador suave evita que varias notas fuertes juntas distorsionen (como el
 * Mixer.kt de Android).
 *
 * El sonido se programa con la hora del reloj de audio (`when`): así el ritmo es exacto y no depende de cuándo corra el código.
 */
import { SAMPLE_NOTES, SAMPLE_RATE, fileNameOf, pick } from "./piano-mapping";

/** Cuánto tarda en apagarse una nota al soltarla (constante de tiempo, segundos). */
export const RELEASE_SECONDS = 0.18;
/** Pasado este tiempo desde que se suelta, la voz ya no se oye y se descarta (equivale al umbral de silencio de Android). */
const RELEASE_TAIL_SECONDS = 1.3;
/** Apagado rápido para las voces que sobran o las que se cortan al pausar. */
const QUICK_FADE_SECONDS = 0.03;
/** Máximo de notas sonando a la vez; si se pasa, se apaga la más vieja. */
export const MAX_VOICES = 32;
/** Hasta este nivel el sonido pasa sin tocarse; de ahí para arriba se comprime suave y nunca llega al tope. */
export const LIMIT_KNEE = 0.6;
/** Volumen del clic (igual que Android). */
export const CLICK_VOLUME = 0.6;
const CLICK_SECONDS = 0.05;
const CLICK_DECAY = 0.009;
const CLICK_ATTACK = 0.0008;
const CLICK_PEAK = 0.9;

/** Limitador suave: evita el recorte duro cuando suenan varias notas fuertes a la vez. */
export function softLimit(x: number): number {
  const a = Math.abs(x);
  if (a <= LIMIT_KNEE) return x;
  const room = 1 - LIMIT_KNEE;
  const y = LIMIT_KNEE + room * Math.tanh((a - LIMIT_KNEE) / room);
  return x < 0 ? -y : y;
}

/** Lo que el reproductor necesita para sonar (así se puede probar con uno de mentira). */
export interface Sink {
  /** Un clic de metrónomo a la hora [when]; el acentuado es el primero del compás. No lo apaga el silencio de las notas. */
  click(accent: boolean, when: number): void;
  noteOn(midi: number, velocity: number, when: number): number;
  noteOff(id: number, when: number): void;
  allOff(when: number): void;
}

interface Voice {
  readonly id: number;
  readonly source: AudioBufferSourceNode;
  readonly gain: GainNode;
  readonly startTime: number;
  releasedAt: number | null;
}

type ContextConstructor = typeof AudioContext;

export class PianoPlayer implements Sink {
  readonly context: AudioContext;
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly master: GainNode;
  private voices: Voice[] = [];
  private nextId = 1;
  private loading: Promise<void> | null = null;

  /** Silenciado: las notas no suenan (y lo que sonaba se apaga). */
  private mutedNow = false;
  /** Nivel de graves (0 completos, 1 suaves, 2 mínimos); vale para las notas que se toquen de ahora en más. */
  /** Los graves suenan completos (el ajuste de graves del Pixel se sacó en la web). */
  readonly bass = 0;
  loaded = 0;
  readonly total = SAMPLE_NOTES.length * 2;

  constructor(
    private readonly baseUrl: string,
    context?: AudioContext,
  ) {
    const Ctor: ContextConstructor | undefined =
      (globalThis as { AudioContext?: ContextConstructor; webkitAudioContext?: ContextConstructor }).AudioContext ??
      (globalThis as { webkitAudioContext?: ContextConstructor }).webkitAudioContext;
    if (!context && !Ctor) throw new Error("Este navegador no tiene Web Audio.");
    this.context = context ?? new Ctor!({ latencyHint: "interactive" });
    // Cadena: notas → entrada (÷4) → limitador suave → salida. El limitador mira la señal de -4 a 4.
    const input = this.context.createGain();
    input.gain.value = 0.25;
    const shaper = this.context.createWaveShaper();
    const curve = new Float32Array(8193);
    for (let i = 0; i < curve.length; i++) curve[i] = softLimit((i / (curve.length - 1)) * 8 - 4);
    shaper.curve = curve;
    this.master = this.context.createGain();
    input.connect(shaper);
    shaper.connect(this.master);
    this.master.connect(this.context.destination);
    this.input = input;
  }

  private readonly input: GainNode;

  get ready(): boolean {
    return this.loaded >= this.total;
  }

  get muted(): boolean {
    return this.mutedNow;
  }

  set muted(value: boolean) {
    this.mutedNow = value;
    if (value) this.allOff(this.context.currentTime);
  }

  private clickBuffers: AudioBuffer[] | null = null;

  /** Un clic: un tono corto que se apaga rápido, más agudo el del primer tiempo (igual que ClickSound de Android). */
  click(accent: boolean, when: number): void {
    if (!this.clickBuffers) {
      const make = (hz: number) => {
        const rate = this.context.sampleRate;
        const count = Math.floor(CLICK_SECONDS * rate);
        const buffer = this.context.createBuffer(1, count, rate);
        const data = buffer.getChannelData(0);
        const attack = Math.max(1, Math.floor(CLICK_ATTACK * rate));
        for (let i = 0; i < count; i++) {
          const t = i / rate;
          data[i] = Math.sin(2 * Math.PI * hz * t) * Math.exp(-t / CLICK_DECAY) * Math.min(1, (i + 1) / attack) * CLICK_PEAK;
        }
        return buffer;
      };
      this.clickBuffers = [make(1100), make(1700)];
    }
    const source = this.context.createBufferSource();
    source.buffer = this.clickBuffers[accent ? 1 : 0]!;
    const gain = this.context.createGain();
    gain.gain.value = CLICK_VOLUME;
    source.connect(gain);
    // El clic va directo a la salida: no pasa por el silencio de las notas ni por el limitador.
    gain.connect(this.context.destination);
    source.onended = () => gain.disconnect();
    source.start(Math.max(when, this.context.currentTime));
  }

  /** Hora actual del reloj de audio, en segundos. */
  now(): number {
    return this.context.currentTime;
  }

  /** Demora entre que se programa un sonido y se oye (segundos): sirve para que la imagen coincida con lo que se oye. */
  get latency(): number {
    const c = this.context as AudioContext & { outputLatency?: number };
    return (c.outputLatency && c.outputLatency > 0 ? c.outputLatency : 0) + (c.baseLatency ?? 0);
  }

  /** Carga las 61 muestras (una sola vez). [onProgress] recibe cuántas van. */
  load(onProgress?: (loaded: number, total: number) => void): Promise<void> {
    // Si falla, se olvida el intento: "Reintentar" tiene que volver a pedir lo que faltó (y solo eso).
    this.loading ??= this.loadAll(onProgress).catch((e) => {
      this.loading = null;
      throw e;
    });
    return this.loading;
  }

  private async loadAll(onProgress?: (loaded: number, total: number) => void): Promise<void> {
    const jobs: Array<{ note: number; loud: boolean }> = [];
    for (const note of SAMPLE_NOTES) for (const loud of [false, true]) jobs.push({ note, loud });
    // De a pocas a la vez: el navegador ya limita las conexiones, pero así las notas del medio llegan primero a las que se usan más.
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const job = jobs[next++]!;
        const name = fileNameOf(job.note, job.loud);
        if (this.buffers.has(name)) continue;
        this.buffers.set(name, this.toBuffer(await this.fetchWithRetries(name)));
        this.loaded = this.buffers.size;
        onProgress?.(this.loaded, this.total);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
  }

  /** Pide un archivo; si falla (red o un 404 pasajero del servidor) reintenta un par de veces antes de rendirse. */
  private async fetchWithRetries(name: string): Promise<ArrayBuffer> {
    const url = new URL(this.baseUrl + name, document.baseURI).href;
    let last = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 400 * attempt));
      try {
        const response = await fetch(url, { cache: attempt === 0 ? "default" : "reload" });
        // Un servidor que devuelve la página de inicio en vez del archivo (200 pero HTML) también es un error.
        if (response.ok && !(response.headers.get("content-type") ?? "").includes("text/html")) return await response.arrayBuffer();
        last = response.ok ? "(no es un archivo de sonido)" : `(${response.status})`;
      } catch {
        last = "(sin conexión)";
      }
    }
    throw new Error(`No se pudo cargar ${url} ${last}.`);
  }

  /** De bytes (16 bits con signo, little-endian) a un buffer de audio. */
  private toBuffer(bytes: ArrayBuffer): AudioBuffer {
    const count = Math.floor(bytes.byteLength / 2);
    const view = new DataView(bytes);
    const buffer = this.context.createBuffer(1, count, SAMPLE_RATE);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < count; i++) data[i] = view.getInt16(i * 2, true) / 32768;
    return buffer;
  }

  /** Hay que llamarlo dentro de un toque o clic del usuario: Safari y los iPhone no dejan sonar antes. */
  async unlock(): Promise<void> {
    // En iPhone y iPad el interruptor de silencio apaga el audio de la web, salvo que se pida "reproducción".
    const session = (navigator as { audioSession?: { type: string } }).audioSession;
    if (session) {
      try {
        session.type = "playback";
      } catch {
        /* no pasa nada: queda como estaba */
      }
    }
    if (this.context.state !== "running") await this.context.resume();
  }

  /** Toca una nota (número MIDI, 60 = Do central) con intensidad 1..127 a la hora [when] del reloj de audio. Devuelve un número para soltarla. */
  noteOn(midi: number, velocity: number, when: number): number {
    if (this.mutedNow) return -1;
    const p = pick(midi, velocity, this.bass);
    const buffer = this.buffers.get(p.fileName);
    if (!buffer) return -1;
    const start = Math.max(when, this.context.currentTime);
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = p.rate;
    const gain = this.context.createGain();
    gain.gain.value = p.gain;
    source.connect(gain);
    gain.connect(this.input);
    source.start(start);
    const voice: Voice = { id: this.nextId++, source, gain, startTime: start, releasedAt: null };
    source.onended = () => {
      gain.disconnect();
      this.voices = this.voices.filter((v) => v !== voice);
    };
    this.voices.push(voice);
    // Si hay demasiadas, se apaga rápido la más vieja que siga sonando.
    const live = this.voices.filter((v) => v.releasedAt === null);
    if (live.length > MAX_VOICES) this.fadeOut(live[0]!, this.context.currentTime, QUICK_FADE_SECONDS);
    return voice.id;
  }

  /** Suelta una nota a la hora [when]: se apaga suave. */
  noteOff(id: number, when: number): void {
    const voice = this.voices.find((v) => v.id === id);
    if (!voice || voice.releasedAt !== null) return;
    this.release(voice, Math.max(when, voice.startTime), RELEASE_SECONDS, RELEASE_TAIL_SECONDS);
  }

  /** Suelta todo lo que suena; lo que estaba programado y todavía no sonó se cancela. */
  allOff(when: number): void {
    for (const voice of [...this.voices]) {
      if (voice.releasedAt !== null && voice.releasedAt <= when) continue;
      this.fadeOut(voice, when, QUICK_FADE_SECONDS);
    }
  }

  private fadeOut(voice: Voice, when: number, seconds: number): void {
    if (voice.startTime >= when) {
      // Todavía no empezó: se cancela.
      voice.releasedAt = when;
      try {
        voice.source.stop(0);
      } catch {
        /* ya estaba parada */
      }
      voice.source.disconnect();
      voice.gain.disconnect();
      this.voices = this.voices.filter((v) => v !== voice);
      return;
    }
    this.release(voice, when, seconds / 4, seconds * 2);
  }

  private release(voice: Voice, when: number, timeConstant: number, tail: number): void {
    voice.releasedAt = when;
    const g = voice.gain.gain;
    g.cancelScheduledValues(when);
    g.setValueAtTime(g.value, when);
    g.setTargetAtTime(0, when, timeConstant);
    try {
      voice.source.stop(when + tail);
    } catch {
      /* ya estaba parada */
    }
  }

  /** Cantidad de notas sonando o por sonar (para pruebas y diagnóstico). */
  get activeVoices(): number {
    return this.voices.length;
  }
}
