/*
 * Los controles del diseño N4 «Brutal» (PIA-93): la barra de abajo (reiniciar, play, contador con línea de progreso,
 * repetir, volumen) y el panel de ajustes a la derecha (Tempo, Manos, Metrónomo, Lectura) con su solapa.
 * Solo arma la pantalla y avisa lo que se toca; lo que hace cada cosa lo decide app.ts.
 */
import { type Ajustes, type AjustesStore, SPEED_MAX, SPEED_MIN, SPEED_STEP } from "../ajustes";
import { Fader } from "./fader";

const SVG = (path: string, fill = false): string =>
  `<svg viewBox="0 0 24 24" width="100%" height="100%" fill="${fill ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true">${path}</svg>`;

const ICONOS = {
  reiniciar: SVG('<path d="M5 4v16M19 5 9 12l10 7z"/>'),
  play: SVG('<path d="M7 4l13 8-13 8z"/>', true),
  pausa: SVG('<path d="M7 4v16M17 4v16"/>'),
  repetir: SVG('<path d="M4 11V9a3 3 0 0 1 3-3h12l-3-3M20 13v2a3 3 0 0 1-3 3H5l3 3"/>'),
  volumen: SVG('<path d="M4 9h4l5-4v14l-5-4H4zM17 8c2 2 2 6 0 8M20 5c4 4 4 10 0 14"/>'),
  silencio: SVG('<path d="M4 9h4l5-4v14l-5-4H4zM17 9l5 6M22 9l-5 6"/>'),
};

export interface Acciones {
  alternar(): void;
  reiniciar(): void;
  /** Salta a una fracción (0 a 1) de la pieza. */
  saltar(fraccion: number): void;
  /** Prende o apaga el modo «Esperar» (PIA-33). Devuelve si quedó prendido (puede fallar: sin permiso de micrófono). */
  esperar(prender: boolean): Promise<boolean>;
}

function boton(clase: string, etiqueta: string, html: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = clase;
  b.setAttribute("aria-label", etiqueta);
  b.title = etiqueta;
  b.innerHTML = html;
  return b;
}

export class Controles {
  readonly barra: HTMLElement;
  readonly panel: HTMLElement;
  /** Solapa y panel juntos: se desplazan a la vez al abrir y cerrar. */
  private readonly conjunto: HTMLElement;
  /** La solapa va dentro del panel pero se ve siempre. */
  private readonly solapa: HTMLButtonElement;
  private readonly bPlay: HTMLButtonElement;
  private readonly bVolumen: HTMLButtonElement;
  private readonly bEsperar: HTMLButtonElement;
  private readonly bMidi: HTMLButtonElement;
  private readonly cartel: HTMLElement;
  private readonly resultado: HTMLButtonElement;
  private readonly opcionesCriterio = new Map<string, HTMLButtonElement>();
  private readonly contador: HTMLElement;
  private readonly relleno: HTMLElement;
  private readonly progreso: HTMLElement;
  private readonly cuenta: HTMLElement;
  private readonly valorTempo: HTMLElement;
  private readonly bpmTempo: HTMLElement;
  private readonly bpmMetro: HTMLElement;
  private readonly fader: Fader;
  private readonly checks = new Map<keyof Ajustes, HTMLButtonElement>();
  private baseBpm = 120;
  private textoContador = "";
  private cargando: string | null = null;

  constructor(
    zona: HTMLElement,
    private readonly store: AjustesStore,
    private readonly acciones: Acciones,
  ) {
    // --- Barra de abajo ---
    this.barra = document.createElement("nav");
    this.barra.className = "barra-inferior";
    this.barra.setAttribute("aria-label", "Reproducción");
    const bReiniciar = boton("ctl", "Volver al principio", ICONOS.reiniciar);
    this.bPlay = boton("ctl ctl-play", "Play", ICONOS.play);
    this.contador = document.createElement("span");
    this.contador.className = "contador";
    this.progreso = document.createElement("div");
    this.progreso.className = "progreso";
    this.progreso.setAttribute("role", "slider");
    this.progreso.setAttribute("aria-label", "Posición en la partitura");
    this.progreso.setAttribute("aria-valuemin", "0");
    this.progreso.setAttribute("aria-valuemax", "100");
    this.progreso.tabIndex = 0;
    this.relleno = document.createElement("div");
    this.relleno.className = "progreso-relleno";
    this.progreso.appendChild(this.relleno);
    const centro = document.createElement("div");
    centro.className = "centro";
    centro.append(this.contador, this.progreso);
    const bRepetir = boton("ctl", "Repetir tramo (próximamente)", ICONOS.repetir);
    bRepetir.disabled = true;
    this.bVolumen = boton("ctl", "Silenciar las notas", ICONOS.volumen);
    this.bVolumen.setAttribute("aria-pressed", "false");
    this.barra.append(bReiniciar, this.bPlay, centro, bRepetir, this.bVolumen);

    bReiniciar.addEventListener("click", () => acciones.reiniciar());
    this.bPlay.addEventListener("click", () => acciones.alternar());
    this.bVolumen.addEventListener("click", () => store.set({ muted: !store.get().muted }));
    this.progreso.addEventListener("pointerdown", (e) => {
      this.progreso.setPointerCapture(e.pointerId);
      this.saltarDesde(e);
    });
    this.progreso.addEventListener("pointermove", (e) => {
      if (this.progreso.hasPointerCapture(e.pointerId)) this.saltarDesde(e);
    });
    this.progreso.addEventListener("pointerup", (e) => {
      if (this.progreso.hasPointerCapture(e.pointerId)) this.progreso.releasePointerCapture(e.pointerId);
    });

    // --- Panel de ajustes ---
    this.panel = document.createElement("aside");
    this.panel.className = "panel";
    this.panel.setAttribute("aria-label", "Ajustes");
    this.solapa = boton("solapa", "Abrir ajustes", "");
    this.solapa.addEventListener("click", () => store.set({ panelOpen: !store.get().panelOpen }));
    const columnas = document.createElement("div");
    columnas.className = "columnas";

    // Tempo
    this.valorTempo = document.createElement("div");
    this.valorTempo.className = "valor-tempo";
    this.bpmTempo = document.createElement("div");
    this.bpmTempo.className = "nota-mono";
    this.fader = new Fader({
      min: SPEED_MIN,
      max: SPEED_MAX,
      step: SPEED_STEP,
      value: store.get().speed,
      label: "Velocidad",
      onInput: (v) => store.set({ speed: v }),
    });
    const escala = document.createElement("div");
    escala.className = "fader-escala";
    for (const n of ["200", "100", "10"]) escala.appendChild(Object.assign(document.createElement("span"), { textContent: n }));
    const zonaFader = document.createElement("div");
    zonaFader.className = "fader-zona";
    zonaFader.append(this.fader.element, escala);
    columnas.appendChild(this.columna("tempo", "Tempo", [this.valorTempo, this.bpmTempo, zonaFader]));

    // Manos, Metrónomo, Lectura
    columnas.appendChild(this.columna("manos", "Manos", [this.check("right", "Derecha"), this.check("left", "Izquierda")]));
    this.bpmMetro = document.createElement("div");
    this.bpmMetro.className = "nota-mono";
    columnas.appendChild(this.columna("metro", "Metrónomo", [this.check("metronome", "Activado"), this.check("countIn", "Cuenta"), this.bpmMetro]));
    columnas.appendChild(this.columna("lectura", "Lectura", [this.check("names", "Nombres"), this.check("fingers", "Dedos")]));

    this.bEsperar = this.interruptor("Esperar", "La partitura espera a que toques lo que sigue");
    this.bEsperar.addEventListener("click", () => {
      const prender = this.bEsperar.getAttribute("aria-checked") !== "true";
      this.bEsperar.disabled = true; // mientras el navegador pide el permiso del micrófono
      void acciones.esperar(prender).finally(() => (this.bEsperar.disabled = false));
    });
    this.bMidi = this.interruptor("MIDI", "Que suenen las notas de la app (apagado, se oye solo lo que tocás vos)");
    this.bMidi.addEventListener("click", () => store.set({ muted: !store.get().muted }));

    const criterios: Array<[Ajustes["waitCriterion"], string]> = [
      ["mayoria", "Mayoría"],
      ["exacto", "Exacto"],
    ];
    const ayudaCriterio = document.createElement("div");
    ayudaCriterio.className = "nota-mono";
    ayudaCriterio.textContent = "Mayoría: casi todas las notas. Exacto: todas y ninguna de más.";
    columnas.appendChild(
      this.columna("esperar", "Práctica", [
        this.bEsperar,
        this.bMidi,
        ...criterios.map(([valor, texto]) => this.opcion(valor, texto)),
        this.check("waitMonitor", "Escucharme"),
        ayudaCriterio,
      ]),
    );

    this.panel.appendChild(columnas);
    this.conjunto = document.createElement("div");
    this.conjunto.className = "conjunto";
    this.conjunto.append(this.solapa, this.panel);

    // Cuenta previa: un número grande sobre la partitura.
    this.cuenta = document.createElement("div");
    this.cuenta.className = "cuenta";
    this.cuenta.setAttribute("aria-live", "polite");
    this.cuenta.hidden = true;

    // Cartel de «Esperar»: lo que espera la partitura.
    this.cartel = document.createElement("div");
    this.cartel.className = "cartel-espera";
    this.cartel.setAttribute("aria-live", "polite");
    this.cartel.hidden = true;

    // Resultado del modo juego: «Aprobaste · 92 %». Se cierra con un toque.
    this.resultado = document.createElement("button");
    this.resultado.type = "button";
    this.resultado.className = "cartel-resultado";
    this.resultado.hidden = true;
    this.resultado.title = "Cerrar";
    this.resultado.addEventListener("click", () => this.setResultado(null, false));

    zona.append(this.cartel, this.resultado, this.cuenta, this.conjunto);
    // Tras un clic (no con el teclado) el botón suelta el foco: así la barra espaciadora sigue siendo play/pausa.
    for (const b of [...this.barra.querySelectorAll("button"), ...this.panel.querySelectorAll("button")]) {
      b.addEventListener("click", (e) => {
        if (e.detail > 0) b.blur();
      });
    }
    store.onChange((a) => this.sync(a));
    this.sync(store.get());
  }

  private columna(clase: string, titulo: string, hijos: HTMLElement[]): HTMLElement {
    const c = document.createElement("section");
    c.className = `columna c-${clase}`;
    const h = document.createElement("h2");
    h.textContent = titulo;
    c.append(h, ...hijos);
    return c;
  }

  /** Un interruptor del panel que no es un ajuste guardado sin más (lo maneja el código). */
  private interruptor(texto: string, ayuda: string): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "check";
    b.title = ayuda;
    b.setAttribute("role", "checkbox");
    b.setAttribute("aria-checked", "false");
    b.innerHTML = `<span class="caja" aria-hidden="true"></span><span>${texto}</span>`;
    return b;
  }

  private check(clave: keyof Ajustes, texto: string): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "check";
    b.setAttribute("role", "checkbox");
    b.innerHTML = `<span class="caja" aria-hidden="true"></span><span>${texto}</span>`;
    if (clave === "waitMonitor") b.title = "Con «Esperar», se oye lo que entra por la entrada de audio (el Casio por cable). Con el micrófono de la Mac, usá auriculares.";
    b.addEventListener("click", () => this.store.set({ [clave]: !this.store.get()[clave] } as Partial<Ajustes>));
    this.checks.set(clave, b);
    return b;
  }

  /** Una opción de «elegir una»: marca la que está en los ajustes. */
  private opcion(valor: Ajustes["waitCriterion"], texto: string): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "check";
    b.setAttribute("role", "radio");
    b.innerHTML = `<span class="caja redonda" aria-hidden="true"></span><span>${texto}</span>`;
    b.addEventListener("click", () => this.store.set({ waitCriterion: valor }));
    this.opcionesCriterio.set(valor, b);
    return b;
  }

  private saltarDesde(e: PointerEvent): void {
    const r = this.progreso.getBoundingClientRect();
    this.acciones.saltar(Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width))));
  }

  /** Pone en pantalla los ajustes. */
  sync(a: Readonly<Ajustes>): void {
    for (const [k, b] of this.checks) b.setAttribute("aria-checked", String(a[k]));
    for (const [valor, b] of this.opcionesCriterio) b.setAttribute("aria-checked", String(a.waitCriterion === valor));
    this.bMidi.setAttribute("aria-checked", String(!a.muted));
    this.fader.set(a.speed);
    this.valorTempo.textContent = `${a.speed}%`;
    this.bVolumen.innerHTML = a.muted ? ICONOS.silencio : ICONOS.volumen;
    this.bVolumen.setAttribute("aria-pressed", String(a.muted));
    this.bVolumen.title = this.bVolumen.ariaLabel = a.muted ? "Activar las notas" : "Silenciar las notas";
    this.conjunto.classList.toggle("abierto", a.panelOpen);
    this.panel.inert = !a.panelOpen;
    this.solapa.textContent = a.panelOpen ? ">" : "<";
    this.solapa.title = this.solapa.ariaLabel = a.panelOpen ? "Cerrar ajustes" : "Abrir ajustes";
    this.solapa.setAttribute("aria-expanded", String(a.panelOpen));
    this.mostrarBpm(a.speed);
  }

  private mostrarBpm(speed: number): void {
    const bpm = Math.round((this.baseBpm * speed) / 100);
    this.bpmTempo.textContent = `${bpm} BPM`;
    this.bpmMetro.textContent = `♩ = ${bpm}`;
  }

  /** El tempo de la partitura (negras por minuto) al principio, para mostrar los BPM reales. */
  setBaseBpm(bpm: number): void {
    this.baseBpm = bpm;
    this.mostrarBpm(this.store.get().speed);
  }

  setPlaying(sonando: boolean): void {
    this.bPlay.innerHTML = sonando ? ICONOS.pausa : ICONOS.play;
    this.bPlay.title = this.bPlay.ariaLabel = sonando ? "Pausa" : "Play";
    this.bPlay.setAttribute("aria-pressed", String(sonando));
  }

  /** Compás actual / total y la fracción recorrida (0 a 1). */
  setProgress(actual: number, total: number, fraccion: number): void {
    this.textoContador = `${actual}/${total}`;
    if (this.cargando === null) this.contador.textContent = this.textoContador;
    const pct = Math.round(Math.min(1, Math.max(0, fraccion)) * 100);
    this.relleno.style.width = `${pct}%`;
    this.progreso.setAttribute("aria-valuenow", String(pct));
  }

  /** Mientras se baja el sonido, el contador muestra el avance; null lo devuelve a la normalidad. */
  setLoading(texto: string | null): void {
    this.cargando = texto;
    this.contador.textContent = texto ?? this.textoContador;
  }

  /** Muestra el modo «Esperar»: el interruptor del panel y el cartel con lo que espera. */
  setEspera(prendido: boolean, texto: string): void {
    this.bEsperar.setAttribute("aria-checked", String(prendido));
    this.cartel.hidden = !prendido;
    this.cartel.textContent = texto;
  }

  /** Cartel con el resultado del modo juego (texto null = esconderlo). */
  setResultado(texto: string | null, aprobo: boolean): void {
    this.resultado.hidden = texto === null;
    this.resultado.textContent = texto ?? "";
    this.resultado.classList.toggle("aprobo", aprobo);
  }

  /** Número de la cuenta previa (0 = oculto). */
  setCountIn(beat: number): void {
    this.cuenta.hidden = beat === 0;
    this.cuenta.textContent = beat === 0 ? "" : String(beat);
  }
}
