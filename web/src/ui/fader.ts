/*
 * Fader vertical (PIA-93): una pista con una perilla que se arrastra con el mouse o el dedo, o se mueve con el teclado.
 * Hecho a mano porque el control vertical nativo se ve y anda distinto en cada navegador.
 */
export interface FaderOptions {
  min: number;
  max: number;
  step: number;
  value: number;
  label: string;
  onInput: (value: number) => void;
}

export class Fader {
  readonly element: HTMLDivElement;
  private readonly thumb: HTMLDivElement;
  private value: number;

  constructor(private readonly opts: FaderOptions) {
    this.value = opts.value;
    this.element = document.createElement("div");
    this.element.className = "fader";
    this.element.tabIndex = 0;
    this.element.setAttribute("role", "slider");
    this.element.setAttribute("aria-label", opts.label);
    this.element.setAttribute("aria-orientation", "vertical");
    this.element.setAttribute("aria-valuemin", String(opts.min));
    this.element.setAttribute("aria-valuemax", String(opts.max));
    const pista = document.createElement("div");
    pista.className = "fader-pista";
    this.thumb = document.createElement("div");
    this.thumb.className = "fader-perilla";
    this.element.append(pista, this.thumb);
    this.element.addEventListener("pointerdown", this.onDown);
    this.element.addEventListener("pointermove", this.onMove);
    this.element.addEventListener("pointerup", this.onUp);
    this.element.addEventListener("pointercancel", this.onUp);
    this.element.addEventListener("keydown", this.onKey);
    this.show();
  }

  /** Muestra un valor sin avisar (cuando el cambio viene de otro lado). */
  set(value: number): void {
    this.value = value;
    this.show();
  }

  private show(): void {
    const { min, max } = this.opts;
    const fraction = (this.value - min) / (max - min);
    // La perilla es de 28 px: el centro recorre de media perilla a media perilla.
    this.thumb.style.bottom = `calc(${(fraction * 100).toFixed(2)}% - ${(fraction * 28).toFixed(2)}px)`;
    this.element.setAttribute("aria-valuenow", String(this.value));
  }

  private change(value: number): void {
    const { min, max, step } = this.opts;
    const next = Math.min(max, Math.max(min, Math.round(value / step) * step));
    if (next === this.value) return;
    this.value = next;
    this.show();
    this.opts.onInput(next);
  }

  private fromPointer(e: PointerEvent): void {
    const rect = this.element.getBoundingClientRect();
    const half = 14;
    const usable = Math.max(1, rect.height - 2 * half);
    const fraction = 1 - (e.clientY - rect.top - half) / usable;
    this.change(this.opts.min + Math.min(1, Math.max(0, fraction)) * (this.opts.max - this.opts.min));
  }

  private dragging = false;
  private onDown = (e: PointerEvent): void => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    this.dragging = true;
    this.element.setPointerCapture(e.pointerId);
    this.element.focus({ preventScroll: true });
    this.fromPointer(e);
    e.preventDefault();
  };
  private onMove = (e: PointerEvent): void => {
    if (this.dragging) this.fromPointer(e);
  };
  private onUp = (e: PointerEvent): void => {
    this.dragging = false;
    if (this.element.hasPointerCapture(e.pointerId)) this.element.releasePointerCapture(e.pointerId);
  };
  private onKey = (e: KeyboardEvent): void => {
    const { step, min, max } = this.opts;
    const moves: Record<string, number> = { ArrowUp: step, ArrowRight: step, ArrowDown: -step, ArrowLeft: -step, PageUp: step * 4, PageDown: -step * 4 };
    if (e.key === "Home") this.change(min);
    else if (e.key === "End") this.change(max);
    else if (e.key in moves) this.change(this.value + moves[e.key]!);
    else return;
    e.preventDefault();
    e.stopPropagation(); // las flechas con el fader en foco no deben mover la partitura
  };
}
