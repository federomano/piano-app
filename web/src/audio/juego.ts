/*
 * Modo juego (PIA-98): al dar play, cada nota de la partitura se juzga según lo que Fede toca. Acá está la cuenta (sin audio ni
 * pantalla): qué grupo de notas acertó, cuál falló, de qué color se pinta y si al final aprobó.
 */
import type { Grupo } from "./esperar";

/** Margen para estar «a tiempo»: medio tiempo (una corchea), adelantado o atrasado. Está en ticks de la partitura, así que se ajusta solo con la velocidad. */
export const TOLERANCIA_TICKS = 240;
/** Con 85 % o más de notas acertadas, se aprueba. */
export const APROBADO = 0.85;
/** Lo que tarda en llegar el sonido hasta el detector (la ventana de análisis y el audio de la entrada): se descuenta al medir cuándo se tocó (ms). */
export const LATENCIA_MS = 120;

export type Color = "verde" | "rojo";

export interface Resultado {
  aciertos: number;
  total: number;
  /** 0 a 100, redondeado. */
  porcentaje: number;
  aprobo: boolean;
}

export class Juego {
  /** Lo que se pinta de cada grupo (null = todavía nada, o no se juzga). */
  readonly color: Array<Color | null>;
  /** Lo que cuenta para el resultado de cada grupo (null = no se juzga). */
  private readonly cuenta: Array<boolean | null>;
  private readonly pendiente: boolean[];

  /** [desde]: el primer grupo que se juzga (los anteriores ya pasaron cuando se dio play). */
  constructor(
    readonly grupos: readonly Grupo[],
    readonly desde = 0,
  ) {
    this.color = grupos.map(() => null);
    this.cuenta = grupos.map((_, i) => (i >= desde ? false : null));
    this.pendiente = grupos.map((_, i) => i >= desde);
  }

  /** El primer grupo que todavía no se resolvió (o la cantidad de grupos si ya no queda ninguno). */
  primerPendiente(): number {
    for (let i = this.desde; i < this.grupos.length; i++) if (this.pendiente[i]) return i;
    return this.grupos.length;
  }

  /** ¿Ya se resolvió este grupo (acertado o fallado)? */
  resuelto(i: number): boolean {
    return !this.pendiente[i];
  }

  /**
   * Se oyó el grupo [i] cuando la reproducción estaba en [tickAtaque]. Sin «Esperar»: verde si estaba a tiempo, rojo si no.
   * Devuelve true si cambió algo.
   */
  tocado(i: number, tickAtaque: number): boolean {
    if (!this.pendiente[i]) return false;
    const g = this.grupos[i];
    if (!g) return false;
    const aTiempo = Math.abs(tickAtaque - g.tick) <= TOLERANCIA_TICKS;
    this.pendiente[i] = false;
    this.cuenta[i] = aTiempo;
    this.color[i] = aTiempo ? "verde" : "rojo";
    return true;
  }

  /** Sin «Esperar»: lo que ya pasó la línea (más el margen) sin tocarse queda en rojo. Devuelve los grupos vencidos. */
  vencer(tickAhora: number): number[] {
    const vencidos: number[] = [];
    for (let i = this.desde; i < this.grupos.length; i++) {
      const g = this.grupos[i]!;
      if (g.tick + TOLERANCIA_TICKS >= tickAhora) break;
      if (!this.pendiente[i]) continue;
      this.pendiente[i] = false;
      this.cuenta[i] = false;
      this.color[i] = "rojo";
      vencidos.push(i);
    }
    return vencidos;
  }

  /** Con «Esperar»: la partitura llegó al grupo [i] y todavía no se tocó: se pone en rojo y cuenta como fallado. */
  llegoSinTocar(i: number): boolean {
    if (!this.pendiente[i]) return false;
    this.pendiente[i] = false;
    this.cuenta[i] = false;
    this.color[i] = "rojo";
    return true;
  }

  /** Con «Esperar»: se tocó el grupo [i]. Se pinta de verde; cuenta como acertado solo si no se había puesto en rojo antes. */
  tocadoEsperando(i: number): boolean {
    if (this.grupos[i] === undefined || i < this.desde) return false;
    const eraPendiente = this.pendiente[i] === true;
    if (eraPendiente) {
      this.pendiente[i] = false;
      this.cuenta[i] = true;
    }
    const cambio = this.color[i] !== "verde";
    this.color[i] = "verde";
    return eraPendiente || cambio;
  }

  /** Con «Esperar»: se tocó el grupo [i] mucho antes de que la partitura llegara. Queda en rojo y cuenta como fallado. */
  tocadoTemprano(i: number): boolean {
    if (!this.pendiente[i]) return false;
    this.pendiente[i] = false;
    this.cuenta[i] = false;
    this.color[i] = "rojo";
    return true;
  }

  /** Al terminar la pieza: lo que quedó sin resolver cuenta como fallado. */
  cerrar(): void {
    for (let i = this.desde; i < this.grupos.length; i++) {
      if (!this.pendiente[i]) continue;
      this.pendiente[i] = false;
      this.cuenta[i] = false;
      this.color[i] = "rojo";
    }
  }

  resultado(): Resultado {
    let total = 0;
    let aciertos = 0;
    for (const c of this.cuenta) {
      if (c === null) continue;
      total++;
      if (c) aciertos++;
    }
    const fraccion = total === 0 ? 0 : aciertos / total;
    return { aciertos, total, porcentaje: Math.round(fraccion * 100), aprobo: total > 0 && fraccion >= APROBADO };
  }
}

/** El texto del cartel final. */
export function textoResultado(r: Resultado): string {
  return `${r.aprobo ? "Aprobaste" : "No aprobaste"} · ${r.porcentaje} %`;
}
