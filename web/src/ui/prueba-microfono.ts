/*
 * Pantalla «Probar micrófono» (PIA-95): elegir la entrada, ver el nivel moverse y ajustar la compuerta de ruido.
 */
import { analizar, nombreDeNota } from "../audio/detector";
import {
  Captura,
  DB_MIN,
  entradasDeAudio,
  leerAjustesEntrada,
  mensajeDeError,
  UMBRAL_MAX,
  UMBRAL_MIN,
  type AjustesEntrada,
} from "../audio/entrada";

const CLAVE = "piano.mic";
/** El medidor muestra de -80 dB a 0 dB. */
const ESCALA_MIN = -80;
const aFraccion = (db: number): number => Math.min(1, Math.max(0, (db - ESCALA_MIN) / -ESCALA_MIN));

function el<K extends keyof HTMLElementTagNameMap>(tag: K, clase?: string, texto?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (clase) e.className = clase;
  if (texto !== undefined) e.textContent = texto;
  return e;
}

/** Abre la pantalla de prueba sobre `raiz`. Devuelve una función que la cierra. */
export function abrirPruebaMicrofono(raiz: HTMLElement, almacen: Storage | null): () => void {
  let ajustes: AjustesEntrada = leerAjustesEntrada(almacen?.getItem(CLAVE) ?? null);
  const guardar = (): void => {
    try {
      almacen?.setItem(CLAVE, JSON.stringify(ajustes));
    } catch {
      /* sin almacenamiento */
    }
  };
  const captura = new Captura();
  captura.compuerta.umbralDb = ajustes.umbralDb;
  let cuadro = 0;

  const fondo = el("div", "mic");
  fondo.setAttribute("role", "dialog");
  fondo.setAttribute("aria-label", "Probar micrófono");
  const caja = el("div", "mic-caja");
  const cabecera = el("div", "mic-cabecera");
  const bCerrar = el("button", "mic-cerrar", "Cerrar");
  bCerrar.type = "button";
  cabecera.append(el("h2", undefined, "Probar micrófono"), bCerrar);

  const etEntrada = el("label", "mic-etiqueta", "Entrada");
  const lista = el("select");
  etEntrada.appendChild(lista);

  const medidor = el("div", "mic-medidor");
  const barra = el("div", "mic-barra");
  const pico = el("div", "mic-pico");
  const linea = el("div", "mic-umbral");
  medidor.append(barra, pico, linea);
  const escala = el("div", "mic-escala");
  for (const d of [-80, -60, -40, -20, 0]) escala.appendChild(el("span", undefined, String(d)));
  const lectura = el("p", "mic-lectura", "—");
  const luz = el("div", "mic-luz", "Silencio");

  // Detector de la nota esperada (PIA-96): se elige una nota y se ve si el piano la está tocando.
  const etNota = el("label", "mic-etiqueta", "Nota a detectar");
  const listaNota = el("select");
  for (let m = 36; m <= 96; m++) listaNota.appendChild(Object.assign(document.createElement("option"), { value: String(m), textContent: nombreDeNota(m) }));
  listaNota.value = "60";
  etNota.appendChild(listaNota);
  const luzNota = el("div", "mic-luz", "No suena");
  const detalleNota = el("p", "mic-ayuda");
  const etUmbral = el("label", "mic-etiqueta");
  const textoUmbral = el("span");
  const deslizador = el("input");
  deslizador.type = "range";
  deslizador.min = String(UMBRAL_MIN);
  deslizador.max = String(UMBRAL_MAX);
  deslizador.step = "1";
  etUmbral.append(textoUmbral, deslizador);
  const ayuda = el(
    "p",
    "mic-ayuda",
    "Compuerta de ruido: subí el deslizador hasta que la luz quede en «Silencio» sin tocar, y se prenda al tocar una tecla suave.",
  );
  const estado = el("p", "mic-estado");
  const error = el("p", "mic-error");
  error.hidden = true;
  const bReintentar = el("button", "mic-reintentar", "Probar de nuevo");
  bReintentar.type = "button";
  bReintentar.hidden = true;

  caja.append(cabecera, etEntrada, medidor, escala, lectura, luz, etUmbral, ayuda, etNota, luzNota, detalleNota, estado, error, bReintentar);
  fondo.appendChild(caja);
  raiz.appendChild(fondo);

  const pintarUmbral = (): void => {
    textoUmbral.textContent = `Umbral de la compuerta: ${ajustes.umbralDb} dB`;
    deslizador.value = String(ajustes.umbralDb);
    linea.style.left = `${aFraccion(ajustes.umbralDb) * 100}%`;
  };
  pintarUmbral();
  deslizador.addEventListener("input", () => {
    ajustes = { ...ajustes, umbralDb: Number(deslizador.value) };
    captura.compuerta.umbralDb = ajustes.umbralDb;
    pintarUmbral();
    guardar();
  });

  let ultimoAnalisis = 0;
  const detectarNota = (t: number, abierta: boolean): void => {
    if (t - ultimoAnalisis < 60) return;
    ultimoAnalisis = t;
    const ventana = captura.ventanaLarga();
    if (!ventana) return;
    const midi = Number(listaNota.value);
    const d = analizar(ventana, captura.sampleRate).detectar(midi);
    // La compuerta también cuenta: con la entrada en silencio no se da nada por detectado.
    const suena = d.suena && abierta;
    luzNota.textContent = suena ? `Suena ${nombreDeNota(midi)}` : "No suena";
    luzNota.classList.toggle("on", suena);
    detalleNota.textContent = `Puntaje ${d.puntaje.toFixed(1)} (hace falta 2,0 y que supere a las notas parecidas, que sacan ${d.rival.toFixed(1)}).`;
  };

  let picoRetenido = DB_MIN;
  let picoDesde = 0;
  const bucle = (t: number): void => {
    const m = captura.medir(t);
    if (m) {
      barra.style.transform = `scaleX(${aFraccion(m.rmsDb)})`;
      barra.classList.toggle("sat", m.picoDb >= -1);
      if (m.picoDb >= picoRetenido || t - picoDesde > 1200) {
        picoRetenido = m.picoDb;
        picoDesde = t;
      }
      pico.style.left = `${aFraccion(picoRetenido) * 100}%`;
      lectura.textContent = `Nivel ${m.rmsDb <= DB_MIN ? "—" : m.rmsDb.toFixed(0)} dB · pico ${picoRetenido <= DB_MIN ? "—" : picoRetenido.toFixed(0)} dB${m.picoDb >= -1 ? " · ¡saturando! bajá el volumen de la entrada" : ""}`;
      luz.textContent = m.abierta ? "Sonido" : "Silencio";
      luz.classList.toggle("on", m.abierta);
      detectarNota(t, m.abierta);
    }
    cuadro = requestAnimationFrame(bucle);
  };

  const iniciar = async (): Promise<void> => {
    error.hidden = true;
    bReintentar.hidden = true;
    try {
      await captura.iniciar(ajustes.deviceId || undefined);
    } catch (e) {
      if (ajustes.deviceId && e instanceof DOMException && e.name === "OverconstrainedError") {
        // La entrada guardada ya no está: se vuelve a la predeterminada.
        ajustes = { ...ajustes, deviceId: "" };
        guardar();
        return iniciar();
      }
      error.textContent = mensajeDeError(e);
      error.hidden = false;
      bReintentar.hidden = false;
      return;
    }
    // Con permiso concedido recién ahora el navegador muestra los nombres de las entradas.
    const entradas = entradasDeAudio(await navigator.mediaDevices.enumerateDevices());
    lista.replaceChildren(...entradas.map((d) => Object.assign(document.createElement("option"), { value: d.id, textContent: d.nombre })));
    const actual = captura.entradaActual();
    if (actual && entradas.some((d) => d.id === actual)) lista.value = actual;
    estado.textContent = captura.estado.sinProcesar
      ? "Señal sin procesar: el navegador no aplica cancelación de eco, reducción de ruido ni control de volumen."
      : `Ojo: el navegador mantiene activo ${captura.estado.activos.join(", ")}. Puede alterar la señal.`;
    estado.classList.toggle("ojo", !captura.estado.sinProcesar);
    cancelAnimationFrame(cuadro);
    cuadro = requestAnimationFrame(bucle);
  };

  lista.addEventListener("change", () => {
    ajustes = { ...ajustes, deviceId: lista.value };
    guardar();
    void iniciar();
  });
  bReintentar.addEventListener("click", () => void iniciar());

  const cerrar = (): void => {
    cancelAnimationFrame(cuadro);
    captura.detener();
    document.removeEventListener("keydown", alTeclear, true);
    fondo.remove();
  };
  const alTeclear = (e: KeyboardEvent): void => {
    if (e.key === "Escape") cerrar();
    // Con la pantalla abierta, las teclas de la app (espacio, flechas, P…) no deben llegar a la partitura.
    else e.stopPropagation();
  };
  document.addEventListener("keydown", alTeclear, true);
  bCerrar.addEventListener("click", cerrar);
  fondo.addEventListener("click", (e) => {
    if (e.target === fondo) cerrar();
  });
  void iniciar();
  return cerrar;
}
