/*
 * Pantalla «Probar micrófono» (PIA-95): elegir la entrada, ver el nivel moverse y ajustar la compuerta de ruido.
 */
import { analizar, nombreDeNota, necesarias, SeguidorDeConjunto, type Criterio } from "../audio/detector";
import type { EntradaCompartida } from "../audio/entrada-compartida";
import {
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
export function abrirPruebaMicrofono(raiz: HTMLElement, almacen: Storage | null, compartida: EntradaCompartida): () => void {
  let ajustes: AjustesEntrada = leerAjustesEntrada(almacen?.getItem(CLAVE) ?? null);
  const guardar = (): void => {
    try {
      almacen?.setItem(CLAVE, JSON.stringify(ajustes));
    } catch {
      /* sin almacenamiento */
    }
  };
  const captura = compartida.captura;
  let abierta = false;
  let cerrada = false;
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

  // Detector de notas (PIA-96 y PIA-34): se eligen hasta 6 notas y se ve si el piano las está tocando.
  const etNota = el("div", "mic-etiqueta", "Notas a detectar (una o varias a la vez)");
  const filaNotas = el("div", "mic-notas");
  const listasNota: HTMLSelectElement[] = [];
  for (let i = 0; i < 6; i++) {
    const l = el("select");
    l.setAttribute("aria-label", `Nota ${i + 1}`);
    l.appendChild(Object.assign(document.createElement("option"), { value: "", textContent: "—" }));
    for (let m = 36; m <= 96; m++) l.appendChild(Object.assign(document.createElement("option"), { value: String(m), textContent: nombreDeNota(m) }));
    l.value = i === 0 ? "60" : "";
    listasNota.push(l);
    filaNotas.appendChild(l);
  }
  const listaCriterio = el("select");
  listaCriterio.setAttribute("aria-label", "Criterio");
  listaCriterio.append(
    Object.assign(document.createElement("option"), { value: "exacto", textContent: "Exacto: todas y ninguna de más" }),
    Object.assign(document.createElement("option"), { value: "mayoria", textContent: "Alcanza con la mayoría" }),
  );
  filaNotas.appendChild(listaCriterio);
  etNota.appendChild(filaNotas);
  const luzNota = el("div", "mic-luz", "No suena");
  const detalleNota = el("p", "mic-ayuda");
  let seguidor = new SeguidorDeConjunto([], "exacto");
  const notasElegidas = (): number[] => [...new Set(listasNota.map((l) => l.value).filter((v) => v !== "").map(Number))];
  const alCambiarNotas = (): void => {
    seguidor = new SeguidorDeConjunto(notasElegidas(), listaCriterio.value as Criterio);
  };
  for (const l of [...listasNota, listaCriterio]) l.addEventListener("change", alCambiarNotas);
  alCambiarNotas();
  // «Escucharme» (PIA-97): lo que entra sale directo por la salida de la Mac. Siempre arranca apagado.
  const bEscucharme = el("button", "mic-escucharme", "Escucharme: apagado");
  bEscucharme.type = "button";
  bEscucharme.setAttribute("aria-pressed", "false");
  const bPitido = el("button", "mic-pitido", "Probar la salida (pitido)");
  bPitido.type = "button";
  bPitido.addEventListener("click", () => void captura.pitido());
  const etVolumen = el("label", "mic-etiqueta");
  const textoVolumen = el("span");
  const deslizadorVolumen = el("input");
  deslizadorVolumen.type = "range";
  deslizadorVolumen.min = "0";
  deslizadorVolumen.max = "100";
  deslizadorVolumen.step = "1";
  etVolumen.append(textoVolumen, deslizadorVolumen);
  const estadoSalida = el("p", "mic-ayuda");
  const avisoEscucharme = el("p", "mic-ayuda");
  avisoEscucharme.textContent =
    "Si la entrada es un cable (el Casio), podés usar los parlantes sin problema. Si la entrada es el micrófono de la Mac, usá auriculares: si no, el sonido vuelve a entrar y hace un pitido. Empezá con el volumen bajo.";
  let escuchando = false;
  const pintarEscucharme = (): void => {
    bEscucharme.textContent = escuchando ? "Escucharme: prendido" : "Escucharme: apagado";
    bEscucharme.setAttribute("aria-pressed", String(escuchando));
    bEscucharme.classList.toggle("on", escuchando);
    textoVolumen.textContent = `Volumen de «Escucharme»: ${Math.round(ajustes.volumen * 100)}%${escuchando ? ` · demora estimada ${captura.demoraMs} ms` : ""}`;
    if (!escuchando) estadoSalida.textContent = "";
    deslizadorVolumen.value = String(Math.round(ajustes.volumen * 100));
    captura.escucharme(escuchando, ajustes.volumen);
  };
  bEscucharme.addEventListener("click", () => {
    escuchando = !escuchando;
    pintarEscucharme();
  });
  deslizadorVolumen.addEventListener("input", () => {
    ajustes = { ...ajustes, volumen: Number(deslizadorVolumen.value) / 100 };
    pintarEscucharme();
    guardar();
  });
  pintarEscucharme();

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

  caja.append(cabecera, etEntrada, medidor, escala, lectura, luz, etUmbral, ayuda, bEscucharme, bPitido, etVolumen, estadoSalida, avisoEscucharme, etNota, luzNota, detalleNota, estado, error, bReintentar);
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
    const notas = seguidor.notas;
    if (notas.length === 0) {
      luzNota.textContent = "Elegí al menos una nota";
      luzNota.classList.remove("on");
      detalleNota.textContent = "";
      return;
    }
    // La compuerta también cuenta: con la entrada en silencio no se da nada por detectado.
    const espectro = analizar(ventana, captura.sampleRate);
    const r = espectro.detectarConjunto(notas);
    if (!abierta) r.suenan = r.suenan.map(() => false);
    const extras = abierta && seguidor.criterio === "exacto" ? espectro.extras(notas) : [];
    const tocado = seguidor.actualizar({ ...r, extras, cuantas: r.suenan.filter(Boolean).length }, t);
    const demas = seguidor.deMas(t);
    const vistas = seguidor.vistas(t);
    const nombres = vistas.map(nombreDeNota).join(" ");
    luzNota.textContent = tocado
      ? `Suena ${nombres}`
      : demas.length > 0
        ? `Suenan de más: ${demas.map(nombreDeNota).join(" ")}`
        : vistas.length > 0
          ? `Faltan notas · se oyen ${nombres}`
          : "No suena";
    luzNota.classList.toggle("on", tocado);
    detalleNota.textContent = `${vistas.length} de ${notas.length} notas (hacen falta ${necesarias(notas.length, seguidor.criterio)}). Se cuentan las que sonaron en el último tercio de segundo.`;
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
      if (escuchando) {
        const sale = captura.nivelSalidaDb();
        estadoSalida.textContent = `Audio del navegador: ${captura.estadoAudio} · sale hacia la salida: ${sale <= DB_MIN ? "nada" : `${sale.toFixed(0)} dB`}`;
      }
    }
    cuadro = requestAnimationFrame(bucle);
  };

  const iniciar = async (): Promise<void> => {
    error.hidden = true;
    bReintentar.hidden = true;
    try {
      await captura.iniciar(ajustes.deviceId || undefined);
      if (cerrada) {
        // Se cerró la pantalla mientras se abría el micrófono: no queda nadie para usarlo.
        if (compartida.enUso === 0) captura.detener();
        return;
      }
      if (!abierta) {
        abierta = true;
        await compartida.usar(almacen); // ya está abierta: solo cuenta un uso más
      }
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
    // Cambiar de entrada reabre la captura: el paso directo vuelve a quedar apagado.
    escuchando = false;
    pintarEscucharme();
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
    cerrada = true;
    cancelAnimationFrame(cuadro);
    captura.escucharme(false, 0);
    if (abierta) compartida.soltar();
    else if (compartida.enUso === 0) captura.detener();
    compartida.reaplicarMonitor(almacen); // si «Esperar» sigue prendido, vuelve a oírse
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
