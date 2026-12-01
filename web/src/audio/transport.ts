/*
 * Reproducción de la partitura (PIA-91): el reloj que une el sonido con la imagen.
 *
 * El tiempo musical sale del reloj de audio (no de los cuadros de la pantalla): la posición en ticks que se ve en cada cuadro
 * es la que corresponde al sonido que se está oyendo en ese momento. Las notas se programan un poquito antes (unos 150 ms)
 * con la hora exacta en que tienen que sonar, así el ritmo no depende de cuándo corra el código ni de cuántos cuadros se pierdan.
 */
import { type Score, lengthTicks, type Note } from "../score/model";
import { TempoMap } from "../score/layout/tempo-map";
import { type Measure, measures as scoreMeasures, playedNotes, velocityOf } from "../score/tools";
import { Metronome, beatTicks, countInBeats } from "./metronome";
import { NoteTrigger } from "./note-trigger";
import type { Sink } from "./piano-player";

/** El reloj de audio: hora actual y demora entre programar un sonido y oírlo (segundos). */
export interface Clock {
  now(): number;
  readonly latency: number;
}

/** Con cuánta anticipación se programan las notas (segundos). */
export const LOOKAHEAD_SECONDS = 0.15;
/** Pausa antes del primer sonido al darle play, para que nada llegue tarde (segundos). */
export const START_DELAY_SECONDS = 0.06;
/** Al saltar o soltar el arrastre justo sobre una nota, cuántos ticks hacia atrás se mira para no perderla. */
export const START_TOLERANCE_TICKS = 24;

export class Transport {
  private readonly played: Note[];
  private readonly trigger: NoteTrigger;
  private readonly tempo: TempoMap;
  private isPlaying = false;
  private t0 = 0;
  private fromTick = 0;
  private stoppedAt = 0;
  private readonly metro: Metronome;
  private readonly measureList: Measure[];
  private rate = 1;
  /** Qué manos suenan. */
  hands = { right: true, left: true };
  /** Clic del metrónomo durante la reproducción. */
  metronome = false;
  /** Un compás de clics antes de empezar. */
  countIn = false;
  private countStart = 0;
  private countBeats = 0;
  private countBeatSeconds = 1;
  /** Se llama cuando la reproducción llega al final. */
  onEnd: (() => void) | null = null;

  constructor(
    private readonly score: Score,
    private readonly sink: Sink,
    private readonly clock: Clock,
    /** Fin de la pieza, en ticks. */
    readonly endTick: number = lengthTicks(score),
  ) {
    this.played = playedNotes(score);
    this.trigger = new NoteTrigger(this.played, score.pedals);
    this.tempo = new TempoMap(score.tempos);
    this.measureList = scoreMeasures(score);
    this.metro = new Metronome(this.measureList);
  }

  /** Velocidad de reproducción (1 = el tempo de la partitura). */
  get speed(): number {
    return this.rate;
  }

  /** Cambia la velocidad; si está sonando, sigue desde donde está sin saltos. */
  set speed(value: number) {
    if (value === this.rate) return;
    if (this.isPlaying && this.countInBeat === 0) {
      const now = this.clock.now();
      const heard = this.tick();
      // La imagen sigue exactamente donde estaba; lo que viene se programa con la velocidad nueva.
      this.fromTick = heard;
      this.t0 = now - this.clock.latency;
      this.rate = value;
    } else {
      this.rate = value;
    }
  }

  /** Qué número de la cuenta previa se está oyendo (1, 2, 3...), o 0 si no hay cuenta en curso. */
  get countInBeat(): number {
    if (!this.isPlaying || this.countBeats === 0) return 0;
    const heard = this.clock.now() - this.clock.latency - this.countStart;
    if (heard < 0 || heard >= this.countBeats * this.countBeatSeconds) return 0;
    return Math.floor(heard / this.countBeatSeconds) + 1;
  }

  get playing(): boolean {
    return this.isPlaying;
  }

  private timeOfTick(tick: number): number {
    if (tick <= this.fromTick) return this.t0;
    return this.t0 + this.tempo.secondsBetween(this.fromTick, tick) / this.speed;
  }

  private tickAtTime(time: number): number {
    if (time <= this.t0) return this.fromTick;
    return this.tempo.advance(this.fromTick, (time - this.t0) * this.speed);
  }

  /** La posición que se está oyendo ahora (en ticks). Parada, la última en que quedó. */
  tick(): number {
    if (!this.isPlaying) return this.stoppedAt;
    return Math.min(this.endTick, this.tickAtTime(this.clock.now() - this.clock.latency));
  }

  /** Empieza a sonar desde [fromTick]. [tolerance]: no perder la nota que está justo ahí (saltos y arrastres). */
  play(fromTick: number, tolerance = false): void {
    if (this.isPlaying) this.pause();
    this.fromTick = Math.max(0, Math.min(fromTick, this.endTick));
    const now = this.clock.now();
    this.countBeats = 0;
    this.t0 = now + START_DELAY_SECONDS;
    if (this.countIn) {
      // Un compás de clics, a la velocidad elegida; la partitura espera quieta.
      let m = this.measureList[0]!;
      for (const x of this.measureList) if (x.startTick <= this.fromTick) m = x;
      const beats = countInBeats(m.timeSignature);
      const seconds = this.tempo.secondsBetween(this.fromTick, this.fromTick + beatTicks(m.timeSignature)) / this.rate;
      this.countStart = this.t0;
      this.countBeats = beats;
      this.countBeatSeconds = seconds;
      for (let i = 0; i < beats; i++) this.sink.click(i === 0, this.countStart + i * seconds);
      this.t0 += beats * seconds;
    }
    this.metro.reset(this.fromTick);
    this.trigger.reset(tolerance ? this.fromTick - START_TOLERANCE_TICKS : this.fromTick);
    this.isPlaying = true;
    this.stoppedAt = this.fromTick;
    this.step();
  }

  /** Para el sonido y deja la posición donde estaba. */
  pause(): void {
    if (!this.isPlaying) return;
    this.stoppedAt = this.tick();
    this.isPlaying = false;
    this.trigger.releaseAll(() => {}, this.stoppedAt);
    this.sink.allOff(this.clock.now());
  }

  /** Se llama seguido (varias veces por segundo): programa las notas que vienen y avisa si llegó al final. */
  step(): void {
    if (!this.isPlaying) return;
    const now = this.clock.now();
    const horizon = this.tickAtTime(now + LOOKAHEAD_SECONDS);
    const reachesEnd = horizon >= this.endTick;
    this.trigger.advance(
      reachesEnd ? Number.POSITIVE_INFINITY : horizon,
      (note) =>
        this.hands[note.hand]
          ? this.sink.noteOn(note.pitch.midi, velocityOf(this.score, note), Math.max(now, this.timeOfTick(note.startTick)))
          : -1,
      (id, tick) => {
        if (id >= 0) this.sink.noteOff(id, Math.max(now, this.timeOfTick(tick)));
      },
    );
    // El metrónomo siempre avanza (para no atrasarse); solo suena si está activado.
    this.metro.advance(reachesEnd ? this.endTick : horizon, (click) => {
      if (this.metronome && click.tick < this.endTick) this.sink.click(click.accent, Math.max(now, this.timeOfTick(click.tick)));
    });
    if (this.tickAtTime(now - this.clock.latency) >= this.endTick) {
      this.isPlaying = false;
      this.stoppedAt = this.endTick;
      this.onEnd?.();
    }
  }
}
