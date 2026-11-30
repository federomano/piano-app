import { EJEMPLOS, EJEMPLO_INICIAL } from "./ejemplos";
import { readScoreBytes, readScoreText, type ReadResult } from "./score";
import { ScoreLayout } from "./score/layout";
import type { Score } from "./score/model";
import { PianoPlayer } from "./audio/piano-player";
import { Reproductor } from "./reproductor";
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
  const boton = document.createElement("button");
  boton.type = "button";
  boton.className = "play";
  barra.append(titulo, boton, lista, abrir, copiar, entrada);

  const zona = document.createElement("div");
  zona.className = "zona";
  const aviso = document.createElement("p");
  aviso.className = "aviso";
  aviso.hidden = true;
  zona.appendChild(aviso);
  raiz.append(barra, zona);

  const vista = new ScoreView(zona);
  const player = new PianoPlayer(import.meta.env.BASE_URL);
  const repro = new Reproductor(vista, player);
  const refrescarBoton = (): void => {
    if (repro.error) {
      boton.textContent = "▶ Reintentar";
      boton.title = repro.error;
    } else if (repro.loading) {
      boton.textContent = `Cargando sonido ${Math.round((player.loaded / player.total) * 100)}%`;
    } else {
      boton.textContent = repro.playing ? "❚❚ Pausa" : "▶ Play";
      boton.title = "Barra espaciadora, o tocá la partitura";
    }
    boton.setAttribute("aria-pressed", String(repro.playing));
    if (repro.error) {
      aviso.hidden = false;
      aviso.textContent = `No se pudo cargar el sonido:\n${repro.error}`;
    }
  };
  repro.onChange = refrescarBoton;
  boton.addEventListener("click", () => void repro.toggle());
  document.addEventListener("keydown", (e) => {
    if (e.code !== "Space" || e.repeat) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "SELECT" || t.tagName === "BUTTON" || t.tagName === "INPUT")) return;
    e.preventDefault();
    void repro.toggle();
  });
  refrescarBoton();

  const ARCHIVO = "\u0000archivo";
  const mostrarResultado = (r: Preparada, nombreAviso: string): void => {
    if (r.ok) {
      aviso.hidden = true;
      copiar.hidden = true;
      vista.setLayout(r.layout);
      repro.setScore(r.score, r.layout);
    } else {
      aviso.hidden = false;
      aviso.textContent = `No se pudo abrir ${nombreAviso}:\n${r.avisos.join("\n")}`;
      copiar.hidden = false;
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
