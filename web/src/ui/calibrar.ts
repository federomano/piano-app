/*
 * Pantalla «Calibrar teclado» (PIA-104): pide las notas una por una, de la más grave a la más aguda, y guarda cómo suena cada
 * una sola. Se puede salir en cualquier momento: queda guardado lo que ya se grabó.
 */
import { analizar, nombreDeNota } from "../audio/detector";
import type { EntradaCompartida } from "../audio/entrada-compartida";
import { DB_MIN, mensajeDeError } from "../audio/entrada";
import {
  CLAVE_CALIBRACION,
  GrabadorDeNota,
  guardarCalibracion,
  leerCalibracion,
  NOTA_DESDE,
  SENAL_DB,
  NOTA_HASTA,
  type Calibracion,
} from "../audio/calibracion";

/** Cuánto silencio seguido hace falta, después de una nota, para pedir la siguiente (ms). */
const SILENCIO_MS = 500;
/** Entre análisis (ms): lo que dura un cuadro del detector. */
const PASO_MS = 46;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, clase?: string, texto?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (clase) e.className = clase;
  if (texto !== undefined) e.textContent = texto;
  return e;
}

/** Abre la pantalla sobre `raiz`. Devuelve una función que la cierra. */
export function abrirCalibracion(raiz: HTMLElement, almacen: Storage | null, compartida: EntradaCompartida, avisar: (texto: string) => void, alCerrar?: () => void): () => void {
  const captura = compartida.captura;
  let calibracion: Calibracion = leerCalibracion(almacen?.getItem(CLAVE_CALIBRACION) ?? null);
  const notas: number[] = [];
  for (let m = NOTA_DESDE; m <= NOTA_HASTA; m++) notas.push(m);
  // Retoma donde se dejó: la primera nota todavía sin calibrar.
  let indice = Math.max(0, notas.findIndex((m) => calibracion.notas[String(m)] === undefined));
  if (notas.every((m) => calibracion.notas[String(m)] !== undefined)) indice = 0;
  let grabador: GrabadorDeNota | null = null;
  let esperandoSilencio = false;
  let silencioDesde = 0;
  let ultimoAnalisis = 0;
  let cuadro = 0;
  let cerrada = false;
  let abierta = false;

  const fondo = el("div", "mic");
  fondo.setAttribute("role", "dialog");
  fondo.setAttribute("aria-label", "Calibrar teclado");
  const caja = el("div", "mic-caja");
  const cabecera = el("div", "mic-cabecera");
  const bCerrar = el("button", "mic-cerrar", "Salir y guardar");
  bCerrar.type = "button";
  cabecera.append(el("h2", undefined, "Calibrar teclado"), bCerrar);

  const ayuda = el("p", "mic-ayuda", "Tocá la nota que te pide, UNA sola vez, y mantené la tecla apretada hasta que la barra se llene (unos 2 segundos). Después soltala y esperá la siguiente. Sin tocar nada más y sin que suene otra cosa.");
  const pedida = el("div", "calib-nota", "—");
  const mensaje = el("p", "mic-lectura", "");
  const barraNota = el("div", "mic-medidor");
  const relleno = el("div", "mic-barra");
  barraNota.appendChild(relleno);
  const nivel = el("p", "mic-ayuda", "");
  const total = el("p", "mic-ayuda", "");
  const error = el("p", "mic-error");
  error.hidden = true;
  const botones = el("div", "mic-notas");
  const bSaltar = el("button", undefined, "Saltar esta nota");
  const bAtras = el("button", undefined, "Volver a la anterior");
  const bExportar = el("button", undefined, "Exportar lo medido");
  const bBorrar = el("button", undefined, "Empezar de nuevo (borra todo)");
  for (const b of [bSaltar, bAtras, bExportar, bBorrar]) b.type = "button";
  botones.append(bSaltar, bAtras, bExportar, bBorrar);
  caja.append(cabecera, ayuda, pedida, barraNota, mensaje, nivel, total, error, botones);
  fondo.appendChild(caja);
  raiz.appendChild(fondo);

  const hechas = (): number => Object.keys(calibracion.notas).length;
  const persistir = (): void => {
    calibracion = { ...calibracion, fecha: new Date().toISOString() };
    if (!guardarCalibracion(almacen, calibracion)) avisar("No se pudo guardar la calibración en este navegador.");
  };
  const pintar = (): void => {
    const m = notas[indice];
    if (m === undefined) {
      pedida.textContent = "Listo";
      mensaje.textContent = `Calibraste ${hechas()} de ${notas.length} notas. Ya podés salir.`;
      relleno.style.transform = "scaleX(1)";
    } else {
      pedida.textContent = nombreDeNota(m);
      relleno.style.transform = `scaleX(${grabador?.avance ?? 0})`;
    }
    total.textContent = `Nota ${Math.min(indice + 1, notas.length)} de ${notas.length} · calibradas: ${hechas()}`;
  };
  const siguiente = (delta: number): void => {
    indice = Math.max(0, Math.min(notas.length, indice + delta));
    esperandoSilencio = false;
    const m = notas[indice];
    grabador = m === undefined ? null : new GrabadorDeNota(m, PASO_MS);
    mensaje.textContent = m === undefined ? "" : "Esperando que toques…";
    pintar();
  };

  const bucle = (t: number): void => {
    const medida = captura.medir(t);
    if (medida && t - ultimoAnalisis >= PASO_MS) {
      ultimoAnalisis = t;
      const ventana = captura.ventanaLarga();
      const hayAudio = medida.rmsDb >= SENAL_DB;
      nivel.textContent = `Nivel de entrada: ${medida.rmsDb <= DB_MIN ? "—" : medida.rmsDb.toFixed(0)} dB (se empieza a grabar desde ${SENAL_DB} dB)`;
      if (esperandoSilencio) {
        if (hayAudio) silencioDesde = t;
        else if (t - silencioDesde >= SILENCIO_MS) siguiente(1);
      } else if (grabador && ventana) {
        const previo = grabador.estado;
        const estado = grabador.actualizar(analizar(ventana, captura.sampleRate), medida.rmsDb, t);
        if (estado === "grabando") mensaje.textContent = "Grabando… mantené la tecla apretada";
        else if (estado === "otra") mensaje.textContent = `No sonó como ${nombreDeNota(grabador.midi)}: esperá a que se calle y tocala de nuevo.`;
        else if (estado === "pronto") mensaje.textContent = "Se cortó antes de tiempo: tocala de nuevo y mantené la tecla apretada unos 2 segundos.";
        else if (estado === "esperando" && previo !== "pronto") mensaje.textContent = medida.rmsDb <= DB_MIN ? "Esperando que toques…" : mensaje.textContent;
        if (estado === "lista") {
          const perfil = grabador.perfil();
          if (perfil) {
            calibracion = { ...calibracion, notas: { ...calibracion.notas, [String(perfil.midi)]: perfil } };
            persistir();
          }
          mensaje.textContent = "¡Lista! Soltá la tecla.";
          esperandoSilencio = true;
          silencioDesde = t;
        }
        relleno.style.transform = `scaleX(${grabador.avance})`;
        total.textContent = `Nota ${Math.min(indice + 1, notas.length)} de ${notas.length} · calibradas: ${hechas()}`;
      }
    }
    cuadro = requestAnimationFrame(bucle);
  };

  const cerrar = (): void => {
    if (cerrada) return;
    cerrada = true;
    cancelAnimationFrame(cuadro);
    if (abierta) compartida.soltar();
    compartida.reaplicarMonitor(almacen); // «Escucharme» vuelve a como estaba
    document.removeEventListener("keydown", alTeclear, true);
    fondo.remove();
    alCerrar?.();
  };
  const alTeclear = (e: KeyboardEvent): void => {
    if (e.key === "Escape") cerrar();
  };
  document.addEventListener("keydown", alTeclear, true);
  bCerrar.addEventListener("click", cerrar);
  fondo.addEventListener("click", (e) => {
    if (e.target === fondo) cerrar();
  });
  bSaltar.addEventListener("click", () => siguiente(1));
  bAtras.addEventListener("click", () => siguiente(-1));
  let seguroBorrar = false;
  bBorrar.addEventListener("click", () => {
    if (!seguroBorrar) {
      seguroBorrar = true;
      bBorrar.textContent = "¿Seguro? Tocá de nuevo para borrar todo";
      return;
    }
    seguroBorrar = false;
    bBorrar.textContent = "Empezar de nuevo (borra todo)";
    calibracion = { ...calibracion, notas: {} };
    persistir();
    siguiente(-indice);
  });
  bExportar.addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(calibracion)], { type: "application/json" });
    const a = el("a");
    a.href = URL.createObjectURL(blob);
    a.download = "calibracion-teclado.json";
    a.click();
    URL.revokeObjectURL(a.href);
  });

  void (async () => {
    try {
      await compartida.usar(almacen);
      abierta = true;
      if (cerrada) {
        compartida.soltar();
        return;
      }
      captura.escucharme(false, 0); // para que lo que suena por los parlantes no se meta en la medición
      cuadro = requestAnimationFrame(bucle);
    } catch (e) {
      error.textContent = mensajeDeError(e);
      error.hidden = false;
    }
  })();
  siguiente(0);
  return cerrar;
}
