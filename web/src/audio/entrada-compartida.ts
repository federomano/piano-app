/*
 * La entrada de audio compartida (PIA-33): la pantalla «Probar micrófono» y el modo «Esperar» usan la misma captura.
 * Se abre cuando alguien la pide y se cierra recién cuando ya nadie la usa.
 */
import { Captura, leerAjustesEntrada, type AjustesEntrada } from "./entrada";

/** Clave donde se guardan la entrada elegida, el umbral y el volumen de «Escucharme». */
export const CLAVE_ENTRADA = "piano.mic";

export class EntradaCompartida {
  readonly captura = new Captura();
  private usos = 0;
  /** El paso directo (oírse a uno mismo) lo pidió el modo «Esperar», no la pantalla de prueba. */
  private monitor = false;

  /** Cuántos la están usando ahora. */
  get enUso(): number {
    return this.usos;
  }

  /** Lo guardado de la entrada (la que se eligió en «Probar micrófono»). */
  ajustes(almacen: Pick<Storage, "getItem"> | null): AjustesEntrada {
    let texto: string | null = null;
    try {
      texto = almacen?.getItem(CLAVE_ENTRADA) ?? null;
    } catch {
      /* sin acceso al almacenamiento: valores de fábrica */
    }
    return leerAjustesEntrada(texto);
  }

  /** Pide la entrada. Si ya estaba abierta la reutiliza; si no, la abre con lo guardado (puede fallar: el permiso, la entrada). */
  async usar(almacen: Pick<Storage, "getItem"> | null): Promise<Captura> {
    this.usos++;
    try {
      if (!this.captura.activa) {
        const a = this.ajustes(almacen);
        this.captura.compuerta.umbralDb = a.umbralDb;
        try {
          await this.captura.iniciar(a.deviceId || undefined);
        } catch (e) {
          // La entrada guardada ya no está: se prueba con la predeterminada.
          if (a.deviceId && e instanceof DOMException && e.name === "OverconstrainedError") await this.captura.iniciar();
          else throw e;
        }
      }
    } catch (e) {
      this.usos--;
      throw e;
    }
    return this.captura;
  }

  /** Prende o apaga el paso directo con el volumen guardado en «Probar micrófono». Se recuerda para volver a ponerlo si la pantalla de prueba lo apaga. */
  fijarMonitor(activo: boolean, almacen: Pick<Storage, "getItem"> | null): void {
    this.monitor = activo;
    this.reaplicarMonitor(almacen);
  }

  /** Deja el paso directo como lo pidió el modo «Esperar» (la pantalla de prueba lo apaga al cerrarse). */
  reaplicarMonitor(almacen: Pick<Storage, "getItem"> | null): void {
    this.captura.escucharme(this.monitor, this.ajustes(almacen).volumen);
  }

  /** Deja de usarla; si era el último, se cierra el micrófono. */
  soltar(): void {
    if (this.usos === 0) return;
    this.usos--;
    if (this.usos === 0) {
      this.monitor = false;
      this.captura.detener();
    }
  }
}
