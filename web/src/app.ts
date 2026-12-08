import { abrirPruebaMicrofono } from "./ui/prueba-microfono";
import { abrirCalibracion } from "./ui/calibrar";
import { CLAVE_CALIBRACION, leerCalibracion } from "./audio/calibracion";
import { EntradaCompartida } from "./audio/entrada-compartida";
import { mensajeDeError } from "./audio/entrada";
import { EJEMPLOS, EJEMPLO_INICIAL } from "./ejemplos";
import { readScoreBytes, readScoreText, type ReadResult } from "./score";
import { ScoreLayout } from "./score/layout";
import type { Score } from "./score/model";
import { PianoPlayer } from "./audio/piano-player";
import { Reproductor } from "./reproductor";
import { AjustesStore } from "./ajustes";
import { Controles } from "./ui/controles";
import {
  type Almacen,
  AlmacenIndexedDb,
  AlmacenMemoria,
  type Partitura,
  crearRespaldo,
  guardarAbierta,
  importarPartituras,
  leerRespaldo,
  listar,
  nombreDeArchivo,
  nombreDeRespaldo,
  textoDeBytes,
} from "./biblioteca";
import { registrarServiceWorker } from "./pwa";
import { ScoreView, loadMusicFont } from "./ui/score-view";

export const NOMBRE_APP = "Piano";
/** Clave donde se recuerda la última partitura abierta. */
const ULTIMA = "piano.ultima";

/** «1 partitura», «3 partituras». */
export function plural(n: number, uno: string, varios: string): string {
  return `${n} ${n === 1 ? uno : varios}`;
}

/** Calcula el layout de un texto JSON, o devuelve los avisos en español. */
export type Preparada = { ok: true; layout: ScoreLayout; score: Score } | { ok: false; avisos: readonly string[] };

function preparar(leida: ReadResult): Preparada {
  if (!leida.ok) return { ok: false, avisos: leida.errors };
  return { ok: true, layout: ScoreLayout.build(leida.score), score: leida.score };
}

export function prepararPartitura(texto: string): Preparada {
  return preparar(readScoreText(texto));
}

/** Igual, desde los bytes de un archivo abierto por el usuario. */
export function prepararArchivo(bytes: Uint8Array): Preparada {
  return preparar(readScoreBytes(bytes));
}

/** Arma la pantalla: una barra con el nombre y la lista de ejemplos, y debajo la partitura. */
export function montar(raiz: HTMLElement): { vista: ScoreView; mostrar: (nombre: string) => void } {
  const mostrar = (nombre: string): void => void abrirValor(`e:${nombre}`);
  raiz.textContent = "";
  raiz.setAttribute("role", "main");

  const barra = document.createElement("header");
  barra.className = "barra";
  const titulo = document.createElement("h1");
  titulo.textContent = NOMBRE_APP;
  const lista = document.createElement("select");
  lista.setAttribute("aria-label", "Partitura");
  const abrir = document.createElement("button");
  abrir.type = "button";
  abrir.className = "secundario";
  abrir.textContent = "Abrir archivo…";
  const entrada = document.createElement("input");
  entrada.type = "file";
  entrada.accept = ".json,application/json";
  entrada.hidden = true;
  const copiar = document.createElement("button");
  copiar.type = "button";
  copiar.className = "secundario";
  copiar.textContent = "Copiar aviso";
  copiar.hidden = true;
  // Menú «Más»: respaldo, borrar, instalar.
  const mas = document.createElement("details");
  mas.className = "mas";
  const masResumen = document.createElement("summary");
  masResumen.className = "secundario";
  masResumen.textContent = "Más";
  const masPanel = document.createElement("div");
  masPanel.className = "mas-panel";
  const itemMenu = (texto: string): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = texto;
    return b;
  };
  const bExportar = itemMenu("Exportar todo (partituras y ajustes)");
  const bImportar = itemMenu("Importar respaldo…");
  const bMicrofono = itemMenu("Probar micrófono…");
  const bCalibrar = itemMenu("Calibrar teclado…");
  const bBorrar = itemMenu("Borrar esta partitura");
  const bInstalar = itemMenu("Instalar la app");
  bInstalar.hidden = true;
  const ayudaInstalar = document.createElement("p");
  ayudaInstalar.className = "mas-ayuda";
  ayudaInstalar.textContent = "En iPad y iPhone: Compartir → Agregar a inicio. En Safari de Mac: Archivo → Agregar al Dock.";
  const entradaRespaldo = document.createElement("input");
  entradaRespaldo.type = "file";
  entradaRespaldo.accept = ".json,application/json";
  entradaRespaldo.hidden = true;
  masPanel.append(bExportar, bImportar, bMicrofono, bCalibrar, bBorrar, bInstalar, ayudaInstalar, entradaRespaldo);
  mas.append(masResumen, masPanel);
  barra.append(titulo, lista, abrir, mas, copiar, entrada);

  const zona = document.createElement("div");
  zona.className = "zona";
  const aviso = document.createElement("p");
  aviso.className = "aviso";
  aviso.hidden = true;
  zona.appendChild(aviso);
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.setAttribute("role", "status");
  toast.hidden = true;
  const actualizacion = document.createElement("div");
  actualizacion.className = "actualizacion";
  actualizacion.hidden = true;
  const textoActualizacion = document.createElement("span");
  textoActualizacion.textContent = "Hay una versión nueva de la app.";
  const bActualizar = document.createElement("button");
  bActualizar.type = "button";
  bActualizar.textContent = "Actualizar";
  actualizacion.append(textoActualizacion, bActualizar);
  zona.appendChild(toast);
  raiz.append(actualizacion, barra, zona);

  const vista = new ScoreView(zona);
  let almacenLocal: Storage | null = null;
  try {
    almacenLocal = window.localStorage;
  } catch {
    /* sin almacenamiento (modo privado): los ajustes valen solo para esta sesión */
  }
  const ajustes = new AjustesStore(almacenLocal);
  const player = new PianoPlayer(import.meta.env.BASE_URL);
  const repro = new Reproductor(vista, player);
  const micro = new EntradaCompartida();
  let microEnUso = false;
  repro.aplicar(ajustes.get());
  // La calibración del teclado (PIA-104): si hay, el detector la usa para no confundir un armónico con la nota aguda.
  const cargarCalibracion = (): void => {
    let texto: string | null = null;
    try {
      texto = almacenLocal?.getItem(CLAVE_CALIBRACION) ?? null;
    } catch {
      /* sin almacenamiento */
    }
    const c = leerCalibracion(texto);
    repro.calibracion = Object.keys(c.notas).length > 0 ? c : null;
  };
  cargarCalibracion();
  // «Escucharme» (PIA-103): mientras el ajuste esté prendido, el micrófono queda abierto y se oye lo que se toca, siempre,
  // con o sin «Esperar» y con o sin play.
  let microMonitor = false;
  const aplicarMonitor = async (avisarSiFalla: boolean): Promise<void> => {
    if (ajustes.get().waitMonitor) {
      if (!microMonitor) {
        try {
          await micro.usar(almacenLocal); // la primera vez el navegador pide permiso para el micrófono
          microMonitor = true;
        } catch (e) {
          if (avisarSiFalla) avisar(`${mensajeDeError(e)} «Escucharme» no va a sonar.`, true);
          return;
        }
      }
      micro.fijarMonitor(ajustes.get().waitMonitor, almacenLocal);
    } else if (microMonitor) {
      micro.fijarMonitor(false, almacenLocal);
      microMonitor = false;
      micro.soltar();
    }
  };
  let layoutActual: ScoreLayout | null = null;
  const controles = new Controles(zona, ajustes, {
    alternar: () => void repro.toggle(),
    reiniciar: () => repro.reiniciar(),
    saltar: (f) => repro.saltar(f * repro.fin),
    esperar: async (prender) => {
      if (!prender) {
        repro.desactivarEspera();
        if (microEnUso) micro.soltar();
        microEnUso = false;
        return false;
      }
      try {
        const captura = await micro.usar(almacenLocal); // la primera vez el navegador pide permiso para el micrófono
        microEnUso = true;
        repro.activarEspera(captura);
        return true;
      } catch (e) {
        avisar(mensajeDeError(e), true);
        return false;
      }
    },
  });
  raiz.appendChild(controles.barra);

  const refrescar = (): void => {
    controles.setPlaying(repro.playing);
    if (repro.error) {
      aviso.hidden = false;
      aviso.textContent = `No se pudo cargar el sonido:\n${repro.error}`;
      controles.setLoading("Sin sonido");
    } else if (repro.loading) {
      controles.setLoading(`Cargando sonido ${Math.round((player.loaded / player.total) * 100)}%`);
    } else {
      controles.setLoading(null);
    }
  };
  repro.onChange = refrescar;
  repro.onResultado = (texto, aprobo) => controles.setResultado(texto, aprobo);
  // Modo juego (PIA-98): al dar play se abre el micrófono para oír lo que se toca; al parar, se suelta.
  let microJuego = false;
  repro.pedirEntrada = async () => {
    try {
      const captura = await micro.usar(almacenLocal);
      microJuego = true;
      return captura;
    } catch (e) {
      avisar(`${mensajeDeError(e)} Se toca sin juego.`, true);
      return null;
    }
  };
  repro.soltarEntrada = () => {
    if (!microJuego) return;
    microJuego = false;
    micro.soltar();
  };
  repro.onEspera = () => controles.setEspera(repro.esperando, repro.textoEspera);
  // Cada cuadro: contador, línea de progreso y cuenta previa.
  vista.onPaint = () => {
    if (!layoutActual) return;
    const tick = repro.tick;
    const { actual, total } = repro.compasEn(tick);
    controles.setProgress(actual, total, repro.fin > 0 ? tick / repro.fin : 0);
    controles.setCountIn(repro.cuentaPrevia);
  };
  ajustes.onChange((a, cambios) => {
    repro.aplicar(a);
    if (cambios.includes("waitMonitor")) void aplicarMonitor(true);
    if ((cambios.includes("names") || cambios.includes("fingers")) && layoutActual) vista.setLabels(layoutActual.labels(a.names, a.fingers));
  });

  document.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement | null;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Con un campo de texto, la lista o un fader en foco, las teclas son de ese control.
    if (t && (t.tagName === "SELECT" || t.tagName === "INPUT" || t.getAttribute("role") === "slider")) return;
    const a = ajustes.get();
    if (e.code === "Space") {
      if (t && t.tagName === "BUTTON") return; // un botón enfocado usa el espacio para activarse
      if (e.repeat) return;
      void repro.toggle();
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const { actual } = repro.compasEn(repro.tick);
      repro.irACompas(actual + (e.key === "ArrowRight" ? 1 : -1));
    } else if (e.key === "ArrowUp") ajustes.set({ speed: a.speed + 5 });
    else if (e.key === "ArrowDown") ajustes.set({ speed: a.speed - 5 });
    else if (e.key === "m" || e.key === "M") ajustes.set({ muted: !a.muted });
    else if (e.key === "p" || e.key === "P") ajustes.set({ panelOpen: !a.panelOpen });
    else return;
    e.preventDefault();
  });
  refrescar();

  // --- Biblioteca ---
  let almacen: Almacen = new AlmacenMemoria();
  if (typeof indexedDB !== "undefined") almacen = new AlmacenIndexedDb();
  /** Lo que se ve en la lista: «e:nombre» (ejemplo), «b:nombre» (biblioteca) o «t:nombre» (abierto pero con errores). */
  let actual = "";
  const AVISO_TOAST_MS = 4500;
  let relojToast = 0;
  const avisar = (texto: string, largo = false): void => {
    toast.textContent = texto;
    toast.hidden = false;
    clearTimeout(relojToast);
    relojToast = window.setTimeout(() => (toast.hidden = true), largo ? AVISO_TOAST_MS * 2 : AVISO_TOAST_MS);
  };
  // «Escucharme» desde que se abre la app. Si el navegador deja el audio frenado hasta el primer toque, se reintenta ahí.
  void aplicarMonitor(true);
  const alPrimerToque = (): void => {
    document.removeEventListener("pointerdown", alPrimerToque, true);
    document.removeEventListener("keydown", alPrimerToque, true);
    void aplicarMonitor(false);
  };
  document.addEventListener("pointerdown", alPrimerToque, true);
  document.addEventListener("keydown", alPrimerToque, true);

  const poblarLista = async (): Promise<Partitura[]> => {
    let propias: Partitura[] = [];
    try {
      propias = await listar(almacen);
    } catch {
      /* la biblioteca no está disponible (modo privado): quedan los ejemplos */
    }
    lista.textContent = "";
    if (actual.startsWith("t:")) lista.add(new Option(`📄 ${actual.slice(2)} (con errores)`, actual));
    if (propias.length > 0) {
      const grupo = document.createElement("optgroup");
      grupo.label = "Mis partituras";
      for (const p of propias) grupo.appendChild(new Option(p.nombre, `b:${p.nombre}`));
      lista.appendChild(grupo);
    }
    const ejemplos = document.createElement("optgroup");
    ejemplos.label = "Ejemplos";
    for (const e of EJEMPLOS) ejemplos.appendChild(new Option(e.nombre, `e:${e.nombre}`));
    lista.appendChild(ejemplos);
    lista.value = actual;
    bBorrar.hidden = !actual.startsWith("b:");
    return propias;
  };

  const mostrarResultado = (r: Preparada, nombreAviso: string): void => {
    if (r.ok) {
      aviso.hidden = true;
      copiar.hidden = true;
      layoutActual = r.layout;
      vista.setLabels(r.layout.labels(ajustes.get().names, ajustes.get().fingers));
      vista.setLayout(r.layout);
      repro.setScore(r.score, r.layout);
      controles.setBaseBpm(r.score.tempos[0]?.bpm ?? 120);
    } else {
      aviso.hidden = false;
      aviso.textContent = `No se pudo abrir ${nombreAviso}:\n${r.avisos.join("\n")}`;
      copiar.hidden = false;
      layoutActual = null;
      vista.setLayout(null);
      repro.setScore(null, null);
    }
  };

  const recordar = (valor: string): void => {
    try {
      if (valor.startsWith("t:")) return;
      almacenLocal?.setItem(ULTIMA, valor);
    } catch {
      /* no se pudo recordar: no pasa nada */
    }
  };

  /** Muestra lo que dice [valor] de la lista y lo deja seleccionado. */
  const abrirValor = async (valor: string): Promise<void> => {
    actual = valor;
    if (valor.startsWith("e:")) {
      const ejemplo = EJEMPLOS.find((e) => e.nombre === valor.slice(2)) ?? EJEMPLOS[0];
      if (!ejemplo) return;
      actual = `e:${ejemplo.nombre}`;
      history.replaceState(null, "", `#${ejemplo.nombre}`);
      mostrarResultado(prepararPartitura(ejemplo.texto), ejemplo.nombre);
    } else if (valor.startsWith("b:")) {
      const propias = await poblarLista().catch(() => []);
      const p = propias.find((x) => `b:${x.nombre}` === valor);
      history.replaceState(null, "", location.pathname + location.search);
      if (p) mostrarResultado(prepararPartitura(p.texto), p.nombre);
      else return abrirValor(`e:${EJEMPLO_INICIAL}`);
    }
    recordar(actual);
    await poblarLista();
  };

  /** Abre un archivo elegido o arrastrado por el usuario; si está bien, queda en la biblioteca. */
  const abrirArchivo = async (archivo: File): Promise<void> => {
    const nombre = nombreDeArchivo(archivo.name);
    let texto = "";
    try {
      texto = textoDeBytes(new Uint8Array(await archivo.arrayBuffer()));
    } catch {
      mostrarResultado({ ok: false, avisos: ["No se pudo leer el archivo."] }, archivo.name);
      return;
    }
    const r = prepararPartitura(texto);
    if (!r.ok) {
      actual = `t:${nombre}`;
      history.replaceState(null, "", location.pathname + location.search);
      mostrarResultado(r, archivo.name);
      await poblarLista();
      return;
    }
    try {
      await guardarAbierta(almacen, nombre, texto);
    } catch {
      avisar("No se pudo guardar en la biblioteca de este navegador; se abre igual.", true);
    }
    await abrirValor(`b:${nombre}`);
  };
  abrir.addEventListener("click", () => entrada.click());
  entrada.addEventListener("change", () => {
    const f = entrada.files?.[0];
    entrada.value = ""; // para poder abrir de nuevo el mismo archivo
    if (f) void abrirArchivo(f);
  });
  copiar.addEventListener("click", () => {
    void navigator.clipboard?.writeText(aviso.textContent ?? "").then(
      () => {
        copiar.textContent = "¡Copiado!";
        setTimeout(() => (copiar.textContent = "Copiar aviso"), 1500);
      },
      () => {
        // Sin permiso para copiar: se deja el texto seleccionado.
        getSelection()?.selectAllChildren(aviso);
      },
    );
  });

  // --- Menú «Más» ---
  const cerrarMas = (): void => {
    mas.open = false;
  };
  document.addEventListener("pointerdown", (e) => {
    if (mas.open && !mas.contains(e.target as Node)) cerrarMas();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") cerrarMas();
  });
  bExportar.addEventListener("click", () => {
    cerrarMas();
    void (async () => {
      try {
        const respaldo = crearRespaldo(ajustes.get(), await listar(almacen));
        const blob = new Blob([JSON.stringify(respaldo, null, 1)], { type: "application/json" });
        const enlace = document.createElement("a");
        enlace.href = URL.createObjectURL(blob);
        enlace.download = nombreDeRespaldo();
        document.body.appendChild(enlace);
        enlace.click();
        enlace.remove();
        setTimeout(() => URL.revokeObjectURL(enlace.href), 10_000);
        avisar(`Se exportaron ${plural(respaldo.partituras.length, "partitura", "partituras")} y los ajustes.`);
      } catch {
        avisar("No se pudo exportar.", true);
      }
    })();
  });
  bImportar.addEventListener("click", () => {
    cerrarMas();
    entradaRespaldo.click();
  });
  entradaRespaldo.addEventListener("change", () => {
    const f = entradaRespaldo.files?.[0];
    entradaRespaldo.value = "";
    if (!f) return;
    void (async () => {
      const lectura = leerRespaldo(textoDeBytes(new Uint8Array(await f.arrayBuffer())));
      if (!lectura.ok) {
        avisar(lectura.aviso, true);
        return;
      }
      try {
        const entraron = await importarPartituras(almacen, lectura.partituras);
        ajustes.set({ ...lectura.ajustes, panelOpen: ajustes.get().panelOpen });
        await poblarLista();
        avisar(`Se importaron ${plural(entraron, "partitura nueva", "partituras nuevas")} y los ajustes.`);
      } catch {
        avisar("No se pudo importar el respaldo.", true);
      }
    })();
  });
  let confirmaBorrar = 0;
  bBorrar.addEventListener("click", () => {
    if (!actual.startsWith("b:")) return;
    if (!confirmaBorrar) {
      bBorrar.textContent = "¿Seguro? Tocá de nuevo para borrar";
      confirmaBorrar = window.setTimeout(() => {
        confirmaBorrar = 0;
        bBorrar.textContent = "Borrar esta partitura";
      }, 3000);
      return;
    }
    clearTimeout(confirmaBorrar);
    confirmaBorrar = 0;
    bBorrar.textContent = "Borrar esta partitura";
    cerrarMas();
    const nombre = actual.slice(2);
    void almacen.borrar(nombre).then(async () => {
      avisar(`Se borró «${nombre}».`);
      await abrirValor(`e:${EJEMPLO_INICIAL}`);
    });
  });
  bMicrofono.addEventListener("click", () => {
    cerrarMas();
    repro.pause();
    abrirPruebaMicrofono(raiz, almacenLocal, micro);
  });
  bCalibrar.addEventListener("click", () => {
    cerrarMas();
    repro.pause();
    abrirCalibracion(raiz, almacenLocal, micro, (t) => avisar(t, true), cargarCalibracion);
  });
  // Instalar (Chrome y Edge ofrecen el aviso; Safari se hace desde su menú).
  let ofertaInstalar: (Event & { prompt(): Promise<unknown> }) | null = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    ofertaInstalar = e as Event & { prompt(): Promise<unknown> };
    bInstalar.hidden = false;
  });
  window.addEventListener("appinstalled", () => {
    bInstalar.hidden = true;
    avisar("La app quedó instalada.");
  });
  bInstalar.addEventListener("click", () => {
    cerrarMas();
    void ofertaInstalar?.prompt();
  });
  // Arrastrar un archivo a cualquier parte de la ventana.
  const tieneArchivos = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  window.addEventListener("dragover", (e) => {
    if (!tieneArchivos(e)) return;
    e.preventDefault();
    zona.classList.add("soltar");
  });
  window.addEventListener("dragleave", (e) => {
    if (e.relatedTarget === null) zona.classList.remove("soltar");
  });
  window.addEventListener("drop", (e) => {
    if (!tieneArchivos(e)) return;
    e.preventDefault();
    zona.classList.remove("soltar");
    const f = e.dataTransfer?.files[0];
    if (f) void abrirArchivo(f);
  });
  lista.addEventListener("change", () => {
    if (lista.value !== actual) void abrirValor(lista.value);
  });
  registrarServiceWorker((aplicar) => {
    actualizacion.hidden = false;
    bActualizar.onclick = () => {
      bActualizar.disabled = true;
      bActualizar.textContent = "Actualizando…";
      aplicar();
    };
  });

  // La fuente de música tiene que estar cargada antes de dibujar.
  loadMusicFont()
    .catch(() => {
      aviso.hidden = false;
      aviso.textContent = "No se pudo cargar la fuente de música; los símbolos no se van a ver bien.";
    })
    .finally(() => {
      const pedido = decodeURIComponent(location.hash.replace(/^#/, ""));
      let inicial = `e:${EJEMPLO_INICIAL}`;
      if (EJEMPLOS.some((e) => e.nombre === pedido)) inicial = `e:${pedido}`;
      else {
        try {
          inicial = almacenLocal?.getItem(ULTIMA) ?? inicial;
        } catch {
          /* sin almacenamiento */
        }
      }
      void abrirValor(inicial);
    });

  return { vista, mostrar };
}
