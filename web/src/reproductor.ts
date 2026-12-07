/*
 * Une la vista con el sonido (PIA-91): botón play/pausa, barra espaciadora, tocar la partitura, y arrastrar (que pausa y,
 * si sonaba, sigue desde donde se soltó). Cada cuadro, la partitura se coloca donde está lo que se está oyendo.
 */
import type { Score } from "./score/model";
import { type Measure, measures as scoreMeasures } from "./score/tools";
import { TempoMap } from "./score/layout/tempo-map";
import { analizar, nombreDeNota } from "./audio/detector";
import type { Captura } from "./audio/entrada";
import { Esperador, gruposEsperados, indiceDesde } from "./audio/esperar";
import type { Ajustes } from "./ajustes";
import { PianoPlayer } from "./audio/piano-player";
import { Transport } from "./audio/transport";
import type { ScoreLayout } from "./score/layout";
import type { ScoreView } from "./ui/score-view";

/** Cada cuánto se programan las notas que vienen (milisegundos). */
const STEP_MS = 25;
/** Modo «Esperar»: cada cuánto se escucha lo que entra (ms). */
const ESCUCHA_MS = 60;
/** Cuánto tarda la partitura en deslizarse al grupo que sigue (ms). */
const DESLIZAR_MS = 180;
/** Cuánto queda verde la línea después de un acierto (ms). */
const VERDE_MS = 260;
const COLOR_ACIERTO = "rgba(30, 150, 60, 0.9)";
/** Si la partitura queda quieta (movida a mano) este tiempo, se vuelve a esperar desde ahí (ms). */
const QUIETA_MS = 150;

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
  /** Se llama cuando cambia lo que muestra el modo «Esperar» (el cartel o el puntito del micrófono). */
  onEspera: (() => void) | null = null;

  // --- Modo «Esperar» (PIA-33) ---
  private score: Score | null = null;
  private tempos: TempoMap | null = null;
  private esperador: Esperador | null = null;
  private entrada: Captura | null = null;
  private relojEspera = 0;
  private deslizar = 0;
  private destinoScroll: number | null = null;
  private agarrado = false;
  private posAnterior = Number.NaN;
  private quietaDesde = 0;
  private relojVerde = 0;
  private oye = false;
  private claveEspera = "";
  /** Con «Esperar» y el play prendidos: la partitura avanza al tempo hasta el próximo grupo y ahí espera. */
  private corriendo = false;
  private posEspera: number | null = null;
  private cuadroCorrer = 0;
  private ultimoCuadro = 0;

  constructor(
    private readonly view: ScoreView,
    readonly player: PianoPlayer,
  ) {
    view.onGrab = () => {
      this.agarrado = true;
      this.frenarDeslizar();
      if (this.corriendo) this.pause();
      this.sonabaAlAgarrar = this.playing;
      if (this.playing) this.pause();
    };
    view.onRelease = () => {
      this.agarrado = false;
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
    return (this.transport?.playing ?? false) || this.corriendo;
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
    this.score = score;
    this.tempos = score ? new TempoMap(score.tempos) : null;
    this.compases = score ? scoreMeasures(score) : [];
    this.transport = score && layout ? new Transport(score, this.player, this.player, layout.endTick) : null;
    if (this.transport) this.transport.onEnd = () => this.stopLoop();
    if (this.ajustes) this.aplicar(this.ajustes);
    this.reconstruirEspera();
    this.onChange?.();
  }

  /** Pasa los ajustes al sonido: velocidad, manos, metrónomo y silencio. */
  aplicar(a: Readonly<Ajustes>): void {
    this.ajustes = a;
    this.player.muted = a.muted;
    const t = this.transport;
    const clave = `${a.right}${a.left}${a.waitCriterion}`;
    if (clave !== this.claveEspera) {
      this.claveEspera = clave;
      this.reconstruirEspera();
    }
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
    if (this.esperador) {
      // Esperando: se cae en el grupo que toca desde ahí y la partitura se desliza hasta él.
      this.esperador.irA(indiceDesde(this.esperador.grupos, destino));
      this.posEspera = null;
      this.irAlGrupo();
      return;
    }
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
    if (this.esperador) {
      this.alternarCorrer();
      return;
    }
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
    if (this.corriendo) {
      this.corriendo = false;
      cancelAnimationFrame(this.cuadroCorrer);
      this.onChange?.();
    }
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

  // ---------------------------------------------------------------------------------------------------------------
  // Modo «Esperar» (PIA-33)
  // ---------------------------------------------------------------------------------------------------------------

  get esperando(): boolean {
    return this.esperador !== null;
  }

  /** El micrófono está abierto escuchando. */
  get escuchando(): boolean {
    return this.esperador !== null && this.entrada?.activa === true;
  }

  /** Hay sonido entrando ahora (la compuerta de ruido está abierta). */
  get oyeSonido(): boolean {
    return this.oye;
  }

  /** Lo que dice el cartel de arriba: «Esperando: Do4 Mi4» (vacío si no se está en este modo). */
  get textoEspera(): string {
    const e = this.esperador;
    if (!e) return "";
    const g = e.actual;
    if (!g) return e.grupos.length === 0 ? "No hay notas para esperar" : "Terminaste: no queda nada por tocar";
    return `Esperando: ${g.midis.map(nombreDeNota).join(" ")}`;
  }

  /** Prende el modo: la partitura se frena en lo que sigue y avanza cuando se oye que se tocó. [entrada] es el micrófono ya abierto. */
  activarEspera(entrada: Captura): void {
    this.desactivarEspera();
    this.pause();
    this.entrada = entrada;
    this.esperador = new Esperador([], this.ajustes?.waitCriterion ?? "mayoria");
    this.reconstruirEspera();
    this.relojEspera = window.setInterval(() => this.escuchar(), ESCUCHA_MS);
    this.onEspera?.();
  }

  desactivarEspera(): void {
    window.clearInterval(this.relojEspera);
    window.clearTimeout(this.relojVerde);
    const corria = this.corriendo;
    this.corriendo = false;
    cancelAnimationFrame(this.cuadroCorrer);
    if (corria) this.onChange?.();
    this.relojEspera = 0;
    this.frenarDeslizar();
    this.esperador = null;
    this.entrada = null;
    this.destinoScroll = null;
    this.oye = false;
    this.view.playheadColor = undefined;
    this.view.paint();
    this.onEspera?.();
  }

  /** Arma de nuevo la lista de lo que hay que tocar (otra partitura, otras manos u otro criterio), parado donde está la partitura. */
  private reconstruirEspera(): void {
    const anterior = this.esperador;
    if (!anterior) return;
    const v = this.view.viewport;
    const tick = anterior.actual?.tick ?? (v && this.layout ? this.tickParado() : 0);
    const grupos = this.score ? gruposEsperados(this.score, { right: this.ajustes?.right ?? true, left: this.ajustes?.left ?? true }) : [];
    this.esperador = new Esperador(grupos, this.ajustes?.waitCriterion ?? "mayoria", indiceDesde(grupos, tick));
    this.irAlGrupo(false);
  }

  /** Coloca la partitura con el grupo esperado bajo la línea roja (deslizando, o de golpe si [animado] es false). */
  private irAlGrupo(animado = true): void {
    const v = this.view.viewport;
    const e = this.esperador;
    if (!v || !this.layout || !e) {
      this.onEspera?.();
      return;
    }
    const tick = e.actual?.tick ?? this.layout.endTick;
    this.deslizarA(this.layout.scrollForTick(tick, v.playheadSp), animado);
    this.onEspera?.();
  }

  private deslizarA(destino: number, animado: boolean): void {
    this.frenarDeslizar();
    const desde = this.view.position;
    // Se anima siempre, aunque el sistema pida «reducir movimiento»: acá el deslizamiento es parte de cómo se lee la partitura.
    if (!animado || Math.abs(destino - desde) < 0.001) {
      this.view.scrollTo(destino);
      this.destinoScroll = this.view.position;
      return;
    }
    this.destinoScroll = destino;
    const t0 = performance.now();
    const cuadro = (ahora: number): void => {
      const f = Math.min(1, (ahora - t0) / DESLIZAR_MS);
      const suave = 1 - (1 - f) ** 3;
      this.view.scrollTo(desde + (destino - desde) * suave);
      this.view.paint();
      if (f < 1) this.deslizar = requestAnimationFrame(cuadro);
      else {
        this.deslizar = 0;
        this.destinoScroll = this.view.position;
      }
    };
    this.deslizar = requestAnimationFrame(cuadro);
  }

  private frenarDeslizar(): void {
    if (this.deslizar) cancelAnimationFrame(this.deslizar);
    this.deslizar = 0;
  }

  /** Un vistazo a lo que entra: si se tocó lo esperado, pasa al grupo siguiente. */
  private escuchar(): void {
    const e = this.esperador;
    const c = this.entrada;
    if (!e || !c) return;
    const ahora = performance.now();
    const m = c.medir(ahora);
    if (m) {
      const ventana = c.ventanaLarga();
      const espectro = ventana ? analizar(ventana, c.sampleRate) : null;
      if (e.actualizar({ t: ahora, espectro, rmsDb: m.rmsDb, abierta: m.abierta })) {
        this.acierto();
        // Con el play prendido la partitura ya va andando hasta el grupo que sigue; sin play, se desliza hasta él.
        if (this.corriendo) this.onEspera?.();
        else this.irAlGrupo();
      }
      if (m.abierta !== this.oye) {
        this.oye = m.abierta;
        this.onEspera?.();
      }
    }
    this.seguirSiMovieronLaPartitura(ahora);
  }

  /** Si se movió la partitura a mano, al quedar quieta se espera lo que viene desde ese lugar. */
  private seguirSiMovieronLaPartitura(ahora: number): void {
    const e = this.esperador;
    if (!e || this.corriendo || this.agarrado || this.deslizar || this.destinoScroll === null) return;
    const pos = this.view.position;
    if (pos !== this.posAnterior) {
      this.posAnterior = pos;
      this.quietaDesde = ahora;
      return;
    }
    if (ahora - this.quietaDesde < QUIETA_MS || Math.abs(pos - this.destinoScroll) <= 0.05) return;
    e.irA(indiceDesde(e.grupos, this.tickParado()));
    this.irAlGrupo();
  }

  /** La línea de reproducción se pone verde un instante. */
  private acierto(): void {
    window.clearTimeout(this.relojVerde);
    this.view.playheadColor = COLOR_ACIERTO;
    this.view.paint();
    this.relojVerde = window.setTimeout(() => {
      this.view.playheadColor = undefined;
      this.view.paint();
    }, VERDE_MS);
  }

  /** Play con «Esperar» prendido: no suena nada de la app; la partitura avanza al tempo, pero solo hasta lo que todavía no tocaste. */
  private alternarCorrer(): void {
    const e = this.esperador;
    if (!e) return;
    if (this.corriendo) {
      this.pause();
      return;
    }
    if (e.terminado || e.grupos.length === 0) {
      e.irA(0); // al final, el play vuelve a empezar
      this.irAlGrupo(false);
    }
    this.corriendo = true;
    this.posEspera = null;
    this.ultimoCuadro = performance.now();
    cancelAnimationFrame(this.cuadroCorrer);
    this.cuadroCorrer = requestAnimationFrame((t) => this.correr(t));
    this.onChange?.();
  }

  private correr(ahora: number): void {
    const e = this.esperador;
    if (!this.corriendo || !e) return;
    const segundos = Math.max(0, (ahora - this.ultimoCuadro) / 1000);
    this.ultimoCuadro = ahora;
    const v = this.view.viewport;
    if (v && this.layout && this.tempos && !this.deslizar && !this.agarrado) {
      const fin = this.layout.endTick;
      const barrera = e.actual?.tick ?? fin;
      const desde = this.posEspera ?? this.tickParado();
      let pos = desde;
      if (desde < barrera) pos = Math.min(barrera, this.tempos.advance(desde, (segundos * (this.ajustes?.speed ?? 100)) / 100));
      this.posEspera = pos;
      this.view.scrollTo(this.layout.scrollForTick(pos, v.playheadSp));
      this.destinoScroll = this.view.position;
      this.view.paint();
      if (e.terminado && pos >= fin - 0.5) {
        this.corriendo = false;
        this.onChange?.();
        this.onEspera?.();
        return;
      }
    }
    this.cuadroCorrer = requestAnimationFrame((t) => this.correr(t));
  }
}
