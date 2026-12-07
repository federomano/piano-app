import { afterEach, describe, expect, it, vi } from "vitest";
import { Captura } from "./entrada";
import { EntradaCompartida } from "./entrada-compartida";

/** Una captura de mentira: no abre ningún micrófono, solo lleva la cuenta de abrir y cerrar. */
function simular(): { abrio: string[]; cerro: () => number } {
  const abrio: string[] = [];
  let cerros = 0;
  let activa = false;
  vi.spyOn(Captura.prototype, "activa", "get").mockImplementation(() => activa);
  vi.spyOn(Captura.prototype, "iniciar").mockImplementation(async (id?: string) => {
    abrio.push(id ?? "");
    activa = true;
  });
  vi.spyOn(Captura.prototype, "detener").mockImplementation(() => {
    cerros++;
    activa = false;
  });
  return { abrio, cerro: () => cerros };
}

const guardado = (o: object) => ({ getItem: () => JSON.stringify(o) });

describe("entrada compartida", () => {
  afterEach(() => vi.restoreAllMocks());

  it("se abre una sola vez y se cierra cuando ya nadie la usa", async () => {
    const t = simular();
    const e = new EntradaCompartida();
    await e.usar(null);
    await e.usar(null);
    expect(t.abrio).toHaveLength(1);
    expect(e.enUso).toBe(2);
    e.soltar();
    expect(t.cerro()).toBe(0);
    e.soltar();
    expect(t.cerro()).toBe(1);
    e.soltar(); // de más: no pasa nada
    expect(e.enUso).toBe(0);
  });

  it("abre con la entrada y el umbral guardados en «Probar micrófono»", async () => {
    const t = simular();
    const e = new EntradaCompartida();
    await e.usar(guardado({ deviceId: "casio", umbralDb: -40, volumen: 0.5 }));
    expect(t.abrio).toEqual(["casio"]);
    expect(e.captura.compuerta.umbralDb).toBe(-40);
  });

  it("si no se puede abrir (sin permiso), no queda contada como en uso", async () => {
    simular();
    vi.spyOn(Captura.prototype, "iniciar").mockRejectedValue(new DOMException("no", "NotAllowedError"));
    const e = new EntradaCompartida();
    await expect(e.usar(null)).rejects.toThrow();
    expect(e.enUso).toBe(0);
  });

  it("si la entrada guardada ya no está, prueba con la predeterminada", async () => {
    const t = simular();
    const original = Captura.prototype.iniciar as unknown as ReturnType<typeof vi.fn>;
    original.mockImplementationOnce(async () => {
      throw new DOMException("no está", "OverconstrainedError");
    });
    const e = new EntradaCompartida();
    await e.usar(guardado({ deviceId: "viejo", umbralDb: -23, volumen: 0.5 }));
    expect(t.abrio).toEqual([""]);
  });
});
