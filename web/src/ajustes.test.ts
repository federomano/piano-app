import { describe, expect, it } from "vitest";
import { AjustesStore, DEFAULTS, normalizeSpeed, parseAjustes } from "./ajustes";

class Memoria {
  datos = new Map<string, string>();
  getItem(k: string) {
    return this.datos.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.datos.set(k, v);
  }
}

describe("ajustes", () => {
  it("la velocidad va de 10 a 200 en pasos de 5", () => {
    expect(normalizeSpeed(100)).toBe(100);
    expect(normalizeSpeed(97)).toBe(95);
    expect(normalizeSpeed(3)).toBe(10);
    expect(normalizeSpeed(500)).toBe(200);
    expect(normalizeSpeed(Number.NaN)).toBe(100);
  });

  it("sin nada guardado, o con algo roto, se usan los valores de fábrica", () => {
    expect(parseAjustes(null)).toEqual(DEFAULTS);
    expect(parseAjustes("{no es json")).toEqual(DEFAULTS);
    expect(parseAjustes("[1,2]")).toEqual(DEFAULTS);
    expect(parseAjustes(JSON.stringify({ speed: "rápido", right: "sí" }))).toEqual(DEFAULTS);
  });

  it("recuerda lo guardado, y el panel arranca cerrado la primera vez", () => {
    const mem = new Memoria();
    const a = new AjustesStore(mem);
    expect(a.get().panelOpen).toBe(false);
    a.set({ speed: 60, left: false, panelOpen: true });
    const b = new AjustesStore(mem);
    expect(b.get()).toMatchObject({ speed: 60, left: false, panelOpen: true, right: true });
  });

  it("avisa solo de lo que cambió, y no avisa si no cambió nada", () => {
    const a = new AjustesStore(null);
    const avisos: string[][] = [];
    a.onChange((_, changed) => avisos.push([...changed]));
    a.set({ metronome: true });
    a.set({ metronome: true });
    a.set({ speed: 103 });
    expect(avisos).toEqual([["metronome"], ["speed"]]);
    expect(a.get().speed).toBe(105);
  });

  it("si el almacenamiento falla, sigue andando", () => {
    const roto = {
      getItem: () => {
        throw new Error("no");
      },
      setItem: () => {
        throw new Error("no");
      },
    };
    const a = new AjustesStore(roto);
    a.set({ muted: true });
    expect(a.get().muted).toBe(true);
  });

  it("el criterio de «Esperar» es mayoría de fábrica y solo acepta exacto o mayoría", () => {
    expect(DEFAULTS.waitCriterion).toBe("mayoria");
    expect(parseAjustes(JSON.stringify({ waitCriterion: "exacto" })).waitCriterion).toBe("exacto");
    expect(parseAjustes(JSON.stringify({ waitCriterion: "cualquiera" })).waitCriterion).toBe("mayoria");
  });
});
