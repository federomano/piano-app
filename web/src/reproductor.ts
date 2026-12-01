/*
 * Une la vista con el sonido (PIA-91): botón play/pausa, barra espaciadora, tocar la partitura, y arrastrar (que pausa y,
 * si sonaba, sigue desde donde se soltó). Cada cuadro, la partitura se coloca donde está lo que se está oyendo.
 */
import type { Score } from "./score/model";
import { type Measure, measures as scoreMeasures } from "./score/tools";
import type { Ajustes } from "./ajustes";
import { PianoPlayer } from "./audio/piano-player";
import { Transport } from "./audio/transport";
import type { ScoreLayout } from "./score/layout";
import type { ScoreView } from "./ui/score-view";

/** Cada cuánto se programan las notas que vienen (milisegundos). */
const STEP_MS = 25;

export class Reproductor {
  private transport: Transport | null = null;
  private layout: ScoreLayout | null = null;
  private frame = 0;
  private timer = 0;
  private sonabaAlAgarrar = false;
  private cargando = false;
  private compases: Measure[] = [];
  private ajustes: Readonly<Ajustes> | null = null;
  /** Se llama cuando termina la reproducción por llegar al final. */
  private errorCarga: string | null = null;
  /** Se llama cuando cambia algo que el botón tiene que mostrar. */
  onChange: (() => void) | null = null;

  constructor(
    private readonly view: ScoreView,
    readonly player: PianoPlayer,
  ) {
    view.onGrab = () => {
      this.sonabaAlAgarrar = this.playing;
      if (this.playing) this.pause();
    };
    view.onRelease = () => {
      if (!this.sonabaAlAgarrar) return false;
      this.sonabaAlAgarrar = false;
      view.stopFling();
      void this.play(true);
      return true;
    };
    view.onTap = () => {
      this.sonabaAlAgarrar = false;
      void this.toggle();
    };
  }

  get playing(): boolean {
    return this.transport?.playing ?? false;
  }

  get loading(): boolean {
    return this.cargando;
  }

  get error(): string | null {
    return this.errorCarga;
  }

  /** Cambia de partitura: se detiene lo que sonaba. */
  setScore(score: Score | null, layout: ScoreLayout | null): void {
    this.pause();
    this.layout = layout;
    this.compases = score ? scoreMeasures(score) : [];
    this.transport = score && layout ? new Transport(score, this.player, this.player, layout.endTick) : null;
    if (this.transport) this.transport.onEnd = () => this.stopLoop();
    if (this.ajustes) this.aplicar(this.ajustes);
    this.onChange?.();
  }

  /** Pasa los ajustes al sonido: velocidad, manos, metrónomo, graves y silencio. */
  aplicar(a: Readonly<Ajustes>): void {
    this.ajustes = a;
    this.player.bass = a.bass;
    this.player.muted = a.muted;
    const t = this.transport;
    if (!t) return;
    t.speed = a.speed / 100;
    t.hands = { right: a.right, left: a.left };
    t.metronome = a.metronome;
    t.countIn = a.countIn;
  }

  /** Posición en ticks (la que se ve bajo la línea roja, sonando o parado). */
  get tick(): number {
    const t = this.transport;
    return t?.playing ? t.tick() : this.tickParado();
  }

  /** Número del compás en [tick] y el último número (para "8/24"). */
  compasEn(tick: number): { actual: number; total: number } {
    let actual = this.compases[0]?.number ?? 1;
    for (const m of this.compases) if (m.startTick <= tick + 0.5) actual = m.number;
    return { actual, total: this.compases[this.compases.length - 1]?.number ?? 1 };
  }

  get cuentaPrevia(): number {
    return this.transport?.countInBeat ?? 0;
  }

  get fin(): number {
    return this.transport?.endTick ?? 0;
  }

  /** Salta a [tick]: parado, solo mueve la partitura; sonando, sigue sonando desde ahí. */
  saltar(tick: number): void {
    const t = this.transport;
    const v = this.view.viewport;
    if (!t || !v || !this.layout) return;
    const destino = Math.max(0, Math.min(tick, t.endTick));
    if (t.playing) {
      t.play(destino, true);
    } else {
      this.view.scrollTo(this.layout.scrollForTick(destino, v.playheadSp));
    }
    this.onChange?.();
  }

  /** Salta al principio del compás con ese número (si existe). */
  irACompas(numero: number): void {
    const m = this.compases.find((x) => x.number === numero);
    if (m) this.saltar(m.startTick);
  }

  /** Vuelve al principio y se detiene. */
  reiniciar(): void {
    this.pause();
    this.saltar(0);
  }

  /** Posición en ticks bajo la línea roja cuando está parado. */
  private tickParado(): number {
    const v = this.view.viewport;
    if (!this.layout || !v) return 0;
    return this.layout.tickAtScroll(this.view.position, v.playheadSp);
  }

  async toggle(): Promise<void> {
    if (this.playing) this.pause();
    else await this.play(false);
  }

  async play(conTolerancia: boolean): Promise<void> {
    const t = this.transport;
    if (!t) return;
    try {
      // Dentro del gesto del usuario: sin esto Safari no deja sonar.
      await this.player.unlock();
      if (!this.player.ready) {
        this.cargando = true;
        this.onChange?.();
        await this.player.load(() => this.onChange?.());
      }
    } catch (e) {
      this.errorCarga = e instanceof Error ? e.message : String(e);
      this.cargando = false;
      this.onChange?.();
      return;
    }
    this.cargando = false;
    this.errorCarga = null;
    if (t !== this.transport) return; // mientras cargaba cambió la partitura
    let desde = this.tickParado();
    // Si quedó al final, vuelve a empezar.
    if (desde >= t.endTick - 1) desde = 0;
    t.play(desde, conTolerancia);
    this.startLoop();
    this.onChange?.();
  }

  pause(): void {
    if (!this.transport?.playing) return;
    this.transport.pause();
    this.stopLoop();
    this.onChange?.();
  }

  private startLoop(): void {
    this.stopLoop();
    this.view.stopFling();
    this.timer = window.setInterval(() => this.transport?.step(), STEP_MS);
    const draw = () => {
      const t = this.transport;
      const v = this.view.viewport;
      if (!t || !v || !this.layout) return;
      this.view.scrollTo(this.layout.scrollForTick(t.tick(), v.playheadSp));
      this.view.paint();
      if (t.playing) this.frame = requestAnimationFrame(draw);
      else this.stopLoop();
    };
    this.frame = requestAnimationFrame(draw);
  }

  private stopLoop(): void {
    window.clearInterval(this.timer);
    cancelAnimationFrame(this.frame);
    this.timer = 0;
    this.frame = 0;
    // Último cuadro en la posición final, y el botón vuelve a "play".
    const t = this.transport;
    const v = this.view.viewport;
    if (t && v && this.layout) this.view.scrollTo(this.layout.scrollForTick(t.tick(), v.playheadSp));
    this.onChange?.();
  }
}
