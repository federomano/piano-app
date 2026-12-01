import { EJEMPLOS, EJEMPLO_INICIAL } from "./ejemplos";
import { readScoreBytes, readScoreText, type ReadResult } from "./score";
import { ScoreLayout } from "./score/layout";
import type { Score } from "./score/model";
import { PianoPlayer } from "./audio/piano-player";
import { Reproductor } from "./reproductor";
import { AjustesStore } from "./ajustes";
import { Controles } from "./ui/controles";
import { ScoreView, loadMusicFont } from "./ui/score-view";

export const NOMBRE_APP = "Piano";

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
  raiz.textContent = "";
  raiz.setAttribute("role", "main");

  const barra = document.createElement("header");
  barra.className = "barra";
  const titulo = document.createElement("h1");
  titulo.textContent = NOMBRE_APP;
  const lista = document.createElement("select");
  lista.setAttribute("aria-label", "Partitura de ejemplo");
  for (const e of EJEMPLOS) lista.add(new Option(e.nombre, e.nombre));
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
  barra.append(titulo, lista, abrir, copiar, entrada);

  const zona = document.createElement("div");
  zona.className = "zona";
  const aviso = document.createElement("p");
  aviso.className = "aviso";
  aviso.hidden = true;
  zona.appendChild(aviso);
  raiz.append(barra, zona);

  const vista = new ScoreView(zona);
  let almacen: Storage | null = null;
  try {
    almacen = window.localStorage;
  } catch {
    /* sin almacenamiento (modo privado): los ajustes valen solo para esta sesión */
  }
  const ajustes = new AjustesStore(almacen);
  const player = new PianoPlayer(import.meta.env.BASE_URL);
  const repro = new Reproductor(vista, player);
  repro.aplicar(ajustes.get());
  let layoutActual: ScoreLayout | null = null;
  const controles = new Controles(zona, ajustes, {
    alternar: () => void repro.toggle(),
    reiniciar: () => repro.reiniciar(),
    saltar: (f) => repro.saltar(f * repro.fin),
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
    else if (e.key === "a" || e.key === "A") ajustes.set({ panelOpen: !a.panelOpen });
    else return;
    e.preventDefault();
  });
  refrescar();

  const ARCHIVO = "\u0000archivo";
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

  const mostrar = (nombre: string): void => {
    const ejemplo = EJEMPLOS.find((e) => e.nombre === nombre) ?? EJEMPLOS[0];
    if (!ejemplo) return;
    lista.querySelector(`option[value="${ARCHIVO}"]`)?.remove();
    lista.value = ejemplo.nombre;
    history.replaceState(null, "", `#${ejemplo.nombre}`);
    mostrarResultado(prepararPartitura(ejemplo.texto), ejemplo.nombre);
  };

  /** Abre un archivo elegido o arrastrado por el usuario. */
  const abrirArchivo = async (archivo: File): Promise<void> => {
    let r: Preparada;
    try {
      r = prepararArchivo(new Uint8Array(await archivo.arrayBuffer()));
    } catch {
      r = { ok: false, avisos: ["No se pudo leer el archivo."] };
    }
    // El archivo abierto aparece arriba en la lista, con su nombre.
    lista.querySelector(`option[value="${ARCHIVO}"]`)?.remove();
    const opcion = new Option(`📄 ${archivo.name}`, ARCHIVO);
    lista.add(opcion, 0);
    lista.value = ARCHIVO;
    history.replaceState(null, "", location.pathname + location.search);
    mostrarResultado(r, archivo.name);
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
    if (lista.value !== ARCHIVO) mostrar(lista.value);
  });

  // La fuente de música tiene que estar cargada antes de dibujar.
  loadMusicFont()
    .catch(() => {
      aviso.hidden = false;
      aviso.textContent = "No se pudo cargar la fuente de música; los símbolos no se van a ver bien.";
    })
    .finally(() => {
      const pedido = decodeURIComponent(location.hash.replace(/^#/, ""));
      mostrar(EJEMPLOS.some((e) => e.nombre === pedido) ? pedido : EJEMPLO_INICIAL);
    });

  return { vista, mostrar };
}
