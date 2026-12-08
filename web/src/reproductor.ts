/*
 * Une la vista con el sonido (PIA-91): botón play/pausa, barra espaciadora, tocar la partitura, y arrastrar (que pausa y,
 * si sonaba, sigue desde donde se soltó). Cada cuadro, la partitura se coloca donde está lo que se está oyendo.
 */
import type { Score } from "./score/model";
import { type Measure, measures as scoreMeasures } from "./score/tools";
import { TempoMap } from "./score/layout/tempo-map";
import { analizar, nombreDeNota } from "./audio/detector";
import type { Captura } from "./audio/entrada";
import type { Calibracion } from "./audio/calibracion";
import { Esperador, gruposEsperados, indiceDesde } from "./audio/esperar";
import { Juego, LATENCIA_MS, TOLERANCIA_TICKS, textoResultado } from "./audio/juego";
import type { Medida } from "./audio/esperar";
import type { ChordSpan } from "./score/layout";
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
/** Dos posiciones a menos de esto (ticks) cuentan como la misma: se sigue la vuelta en vez de empezar otra. */
const MISMA_POSICION = 4;
/** Colores de las notas en el modo juego. */
const COLOR_VERDE = "#1a8a3c";
const COLOR_ROJO = "#c8281e";
/** Después de la última nota, cuánto se sigue escuchando antes de dar el resultado (ms). */
const GRACIA_FINAL_MS = 700;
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
  /** Modo juego (PIA-98): pide el micrófono al dar play (null = no se pudo: se toca sin juego) y lo suelta al parar. */
  /** La calibración del teclado (PIA-104), si la hay; la usan los jueces de notas que se creen de acá en más. */
  calibracion: Calibracion | null = null;
  pedirEntrada: (() => Promise<Captura | null>) | null = null;
  soltarEntrada: (() => void) | null = null;
  /** Resultado al terminar la pieza (texto null = borrar el cartel). */
  onResultado: ((texto: string | null, aprobo: boolean) => void) | null = null;

  // --- Modo juego (PIA-98) ---
  private juego: Juego | null = null;
  /** Quien oye lo que toca Fede cuando no está «Esperar» (con «Esperar» se usa el mismo que espera). */
  private juez: Esperador | null = null;
  private entradaJuego: Captura | null = null;
  private relojJuego = 0;
  private tickPausa = -1;
  private enGracia = false;
  private relojGracia = 0;
  private spansPorTick = new Map<number, ChordSpan[]>();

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
    if (this.transport)
      this.transport.onEnd = () => {
        this.stopLoop();
        this.alTerminarPlay();
      };
    this.spansPorTick = new Map();
    for (const sp of layout?.chordSpans ?? []) {
      const lista = this.spansPorTick.get(sp.chord.startTick) ?? [];
      lista.push(sp);
      this.spansPorTick.set(sp.chord.startTick, lista);
    }
    this.descartarJuego();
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
      this.descartarJuego();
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
    this.descartarJuego();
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
    await this.prepararJuego(desde);
    if (t !== this.transport || t.playing) return; // mientras se abría el micrófono pasó otra cosa
    t.play(desde, conTolerancia);
    this.startLoop();
    this.onChange?.();
  }

  pause(): void {
    if (this.corriendo) {
      this.tickPausa = this.posEspera ?? this.tickParado();
      this.corriendo = false;
      cancelAnimationFrame(this.cuadroCorrer);
      this.onChange?.();
    }
    if (!this.transport?.playing) return;
    this.tickPausa = this.transport.tick();
    this.transport.pause();
    this.detenerJuego();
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
    this.descartarJuego();
    this.entrada = entrada;
    this.esperador = new Esperador([], this.ajustes?.waitCriterion ?? "mayoria", 0, this.calibracion);
    this.reconstruirEspera();
    this.relojEspera = window.setInterval(() => this.escuchar(), ESCUCHA_MS);
    this.onEspera?.();
  }

  desactivarEspera(): void {
    if (this.esperador) this.descartarJuego();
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
    this.esperador = new Esperador(grupos, this.ajustes?.waitCriterion ?? "mayoria", indiceDesde(grupos, tick), this.calibracion);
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

  /** Un vistazo a lo que entra: con «Esperar» pasa al grupo siguiente si se tocó lo esperado; si no, juzga lo que se toca mientras suena. */
  private escuchar(): void {
    const e = this.esperador;
    const c = this.entrada ?? this.entradaJuego;
    if (!c) return;
    const ahora = performance.now();
    const m = c.medir(ahora);
    if (m) {
      const ventana = c.ventanaLarga();
      const espectro = ventana ? analizar(ventana, c.sampleRate) : null;
      const medida = { t: ahora, espectro, rmsDb: m.rmsDb, abierta: m.abierta };
      if (e) {
        const indice = e.indice;
        if (e.actualizar(medida)) {
          this.acierto();
          // Con el play prendido la partitura ya va andando hasta el grupo que sigue; sin play, se desliza hasta él.
          if (this.corriendo) {
            this.juzgarEsperando(indice, medida.t, e.ataqueDelAcierto);
            this.onEspera?.();
          } else {
            // Sin play: la partitura se desliza al grupo siguiente y la nota tocada se pinta de verde.
            if (!this.juego || indice < this.juego.desde) this.juego = new Juego(e.grupos, indice);
            if (this.juego.tocadoEsperando(indice)) this.pintarJuego();
            this.irAlGrupo();
          }
        }
      } else this.juzgar(medida);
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
    // Modo juego: si se sigue desde donde se frenó, las notas conservan su color; si no, empieza una vuelta nueva.
    const sigue = this.juego !== null && Math.abs(this.tickParado() - this.tickPausa) < MISMA_POSICION;
    if (!sigue) {
      this.descartarJuego();
      this.juego = new Juego(e.grupos, e.indice);
      this.pintarJuego();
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
      // Modo juego: si la partitura llegó a un grupo que todavía no se tocó, se pone en rojo y ahí queda esperando.
      if (this.juego && e.actual && pos >= barrera - 0.5 && this.juego.llegoSinTocar(e.indice)) this.pintarJuego();
      this.view.scrollTo(this.layout.scrollForTick(pos, v.playheadSp));
      this.destinoScroll = this.view.position;
      this.view.paint();
      if (e.terminado && pos >= fin - 0.5) {
        this.corriendo = false;
        this.terminarJuego();
        this.onChange?.();
        this.onEspera?.();
        return;
      }
    }
    this.cuadroCorrer = requestAnimationFrame((t) => this.correr(t));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Modo juego (PIA-98): al dar play se escucha lo que toca Fede y cada nota se pinta de verde o de rojo
  // ---------------------------------------------------------------------------------------------------------------

  /** Antes de sonar (sin «Esperar»): abre el micrófono y arma la vuelta. Si no se puede abrir, se toca sin juego. */
  private async prepararJuego(desde: number): Promise<void> {
    this.detenerJuego();
    const score = this.score;
    const sigue = this.juego !== null && Math.abs(desde - this.tickPausa) < MISMA_POSICION;
    if (!sigue) this.descartarJuego();
    if (!score || !this.pedirEntrada) return;
    const captura = await this.pedirEntrada();
    if (!captura) return;
    const grupos = this.juego?.grupos ?? gruposEsperados(score, { right: this.ajustes?.right ?? true, left: this.ajustes?.left ?? true });
    if (!sigue) {
      this.juego = new Juego(grupos, indiceDesde(grupos, desde));
      this.pintarJuego();
    }
    const juego = this.juego;
    if (!juego) return;
    this.entradaJuego = captura;
    this.juez = new Esperador(grupos, this.ajustes?.waitCriterion ?? "mayoria", juego.primerPendiente(), this.calibracion);
    this.relojJuego = window.setInterval(() => this.escuchar(), ESCUCHA_MS);
  }

  /** Deja de escuchar (se pausó, terminó o se cambió de partitura) y suelta el micrófono. */
  private detenerJuego(): void {
    window.clearInterval(this.relojJuego);
    this.relojJuego = 0;
    this.juez = null;
    if (this.entradaJuego) {
      this.entradaJuego = null;
      this.soltarEntrada?.();
    }
  }

  /** Olvida la vuelta: las notas vuelven a su color normal y se borra el resultado. */
  private descartarJuego(): void {
    this.detenerJuego();
    window.clearTimeout(this.relojGracia);
    this.enGracia = false;
    const habia = this.juego !== null;
    this.juego = null;
    this.tickPausa = -1;
    if (habia) this.view.setMarkColors(null);
    this.onResultado?.(null, false);
  }

  /** Pinta las notas según cómo les fue. */
  private pintarJuego(): void {
    const j = this.juego;
    const layout = this.layout;
    if (!j || !layout) {
      this.view.setMarkColors(null);
      return;
    }
    const colores: Array<string | undefined> = new Array(layout.marks.length).fill(undefined);
    const manos = { right: this.ajustes?.right ?? true, left: this.ajustes?.left ?? true };
    j.grupos.forEach((g, i) => {
      const c = j.color[i];
      if (!c) return;
      for (const sp of this.spansPorTick.get(g.tick) ?? []) {
        if (!manos[sp.chord.hand] || !sp.chord.notes.some((n) => !n.grace && g.midis.includes(n.pitch.midi))) continue;
        for (let k = sp.from; k < sp.to; k++) colores[k] = c === "verde" ? COLOR_VERDE : COLOR_ROJO;
      }
    });
    this.view.setMarkColors(colores);
  }

  /** Cuántos ticks pasan por segundo ahora (con el tempo de la partitura y la velocidad elegida). */
  private ticksPorSegundo(pos: number): number {
    // Con ticks enteros: TempoMap cuenta en 32 bits y con decimales no termina nunca.
    const base = Math.max(0, Math.round(pos));
    const seg = this.tempos?.secondsBetween(base, base + 480) ?? 0;
    return seg > 0 ? (480 / seg) * ((this.ajustes?.speed ?? 100) / 100) : 0;
  }

  /** ¿En qué momento (tick) se tocó una nota que se oyó en [ataqueMs]? Se descuenta lo que tarda el sonido en llegar al detector. */
  private tickDelAtaque(ahoraMs: number, ataqueMs: number, pos: number): number {
    const msAtras = ahoraMs - ataqueMs + LATENCIA_MS;
    return pos - (msAtras / 1000) * this.ticksPorSegundo(pos);
  }

  /** Con «Esperar» y play: se oyó el grupo [indice]. Si se tocó mucho antes de que la partitura llegara, es rojo; si no, verde. */
  private juzgarEsperando(indice: number, ahoraMs: number, ataqueMs: number): void {
    const g = this.juego;
    const grupo = this.esperador?.grupos[indice];
    if (!g || !grupo) return;
    const pos = this.posEspera ?? this.tickParado();
    const temprano = this.tickDelAtaque(ahoraMs, ataqueMs, pos) < grupo.tick - TOLERANCIA_TICKS;
    if (temprano ? g.tocadoTemprano(indice) : g.tocadoEsperando(indice)) this.pintarJuego();
  }

  /** Sin «Esperar»: lo que se oyó, ¿fue lo que tocaba y a tiempo? Lo que ya pasó sin tocarse queda en rojo. */
  private juzgar(medida: Medida): void {
    const j = this.juez;
    const g = this.juego;
    const t = this.transport;
    if (!j || !g || !t) return;
    const pos = this.enGracia ? t.endTick : t.tick();
    const tps = this.ticksPorSegundo(pos);
    let cambio = false;
    const indice = j.indice;
    if (j.actualizar(medida)) {
      // El ataque se oyó un poco antes de que se decidiera (y el sonido tarda en llegar): se descuenta para saber en qué momento se tocó.
      cambio = g.tocado(indice, this.tickDelAtaque(medida.t, j.ataqueDelAcierto, pos)) || cambio;
    }
    cambio = g.vencer(pos - (LATENCIA_MS / 1000) * tps).length > 0 || cambio;
    const sig = g.primerPendiente();
    if (sig > j.indice) j.irA(sig);
    if (cambio) this.pintarJuego();
  }

  /** Terminó la reproducción: se sigue escuchando un momento por si la última nota entra recién ahora, y después se da el resultado. */
  private alTerminarPlay(): void {
    if (!this.juego || !this.juez) {
      this.detenerJuego();
      return;
    }
    this.enGracia = true;
    window.clearTimeout(this.relojGracia);
    this.relojGracia = window.setTimeout(() => {
      this.enGracia = false;
      this.detenerJuego();
      this.terminarJuego();
    }, GRACIA_FINAL_MS);
  }

  /** Cierra la vuelta: lo que quedó sin resolver falla y se muestra si aprobó. */
  private terminarJuego(): void {
    const j = this.juego;
    if (!j) return;
    j.cerrar();
    this.pintarJuego();
    const r = j.resultado();
    this.tickPausa = -1;
    this.onResultado?.(textoResultado(r), r.aprobo);
  }
}
