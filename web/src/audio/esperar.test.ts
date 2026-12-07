import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analizar, HOP, WINDOW } from "./detector";
import { Esperador, esArmonico, gruposEsperados, indiceDesde, type Grupo } from "./esperar";
import type { Note } from "../score/model";

const nota = (midi: number, startTick: number, durationTicks = 480, extra: Partial<Note> = {}, hand: "right" | "left" = "right"): Note =>
  ({
    hand,
    pitch: { midi } as Note["pitch"],
    startTick,
    durationTicks,
    tiedToNext: false,
    finger: null,
    tuplet: null,
    voice: 1,
    grace: false,
    staccato: false,
    accent: false,
    ...extra,
  }) as Note;

describe("gruposEsperados", () => {
  it("agrupa las notas que empiezan juntas, en orden", () => {
    const g = gruposEsperados({ notes: [nota(64, 480), nota(60, 0), nota(67, 0), nota(48, 0, 960, {}, "left")] });
    expect(g).toEqual([
      { tick: 0, midis: [48, 60, 67] },
      { tick: 480, midis: [64] },
    ]);
  });
  it("la nota ligada no se vuelve a tocar", () => {
    const g = gruposEsperados({ notes: [nota(60, 0, 480, { tiedToNext: true }), nota(60, 480), nota(62, 960)] });
    expect(g.map((x) => x.tick)).toEqual([0, 960]);
  });
  it("una misma nota repetida sin ligadura sí se vuelve a tocar", () => {
    expect(gruposEsperados({ notes: [nota(60, 0), nota(60, 480)] }).map((x) => x.tick)).toEqual([0, 480]);
  });
  it("respeta las manos y saltea los adornos", () => {
    const notes = [nota(60, 0), nota(40, 0, 480, {}, "left"), nota(61, 100, 60, { grace: true }), nota(62, 480)];
    expect(gruposEsperados({ notes }, { right: false, left: true })).toEqual([{ tick: 0, midis: [40] }]);
    expect(gruposEsperados({ notes }, { right: true, left: false }).map((x) => x.midis)).toEqual([[60], [62]]);
  });
  it("indiceDesde: el primer grupo que empieza ahí o después", () => {
    const g: Grupo[] = [{ tick: 0, midis: [60] }, { tick: 480, midis: [62] }, { tick: 960, midis: [64] }];
    expect(indiceDesde(g, 0)).toBe(0);
    expect(indiceDesde(g, 481)).toBe(2);
    expect(indiceDesde(g, 5000)).toBe(3);
  });
});

describe("Esperador: la máquina de estados", () => {
  const grupos: Grupo[] = [{ tick: 0, midis: [60] }, { tick: 480, midis: [62] }];
  it("sin audio o sin sonido no avanza", () => {
    const e = new Esperador(grupos);
    expect(e.actualizar({ t: 0, espectro: null, rmsDb: -90, abierta: false })).toBe(false);
    expect(e.indice).toBe(0);
    expect(e.actual).toEqual(grupos[0]);
  });
  it("termina al pasar el último grupo y no falla si se le sigue hablando", () => {
    const e = new Esperador(grupos, "mayoria", 5);
    expect(e.terminado).toBe(true);
    expect(e.actual).toBeNull();
    expect(e.actualizar({ t: 0, espectro: null, rmsDb: -20, abierta: true })).toBe(false);
  });
  it("irA mueve el grupo esperado", () => {
    const e = new Esperador(grupos);
    e.irA(1);
    expect(e.actual).toEqual(grupos[1]);
    e.irA(-3);
    expect(e.indice).toBe(0);
  });
});

// ---- Con el banco real: tocar la escala y el himno de corrido ----

const RATE = 44100;
const BANCO = join(dirname(fileURLToPath(import.meta.url)), "../../../app/src/test/resources/audios/acustico");
interface Toma {
  id: string;
  expected: number[][];
}
const tomas: Toma[] = existsSync(join(BANCO, "labels.json"))
  ? (JSON.parse(readFileSync(join(BANCO, "labels.json"), "utf8")) as { takes: Toma[] }).takes
  : [];
function leerWav(id: string): Float32Array {
  const b = readFileSync(join(BANCO, `${id}.wav`));
  return Float32Array.from({ length: b.readUInt32LE(40) / 2 }, (_, i) => b.readInt16LE(44 + 2 * i) / 32768);
}
function rmsDb(x: Float32Array, fin: number): number {
  let s = 0;
  for (let i = fin - 2048; i < fin; i++) s += (x[i] ?? 0) ** 2;
  return 20 * Math.log10(Math.sqrt(s / 2048) + 1e-9);
}
/** «Toca» la grabación frente al Esperador, analizando cada HOP muestras como lo hace la app. Devuelve los instantes (s) en que avanzó. */
function tocar(x: Float32Array, grupos: Grupo[], criterio: "exacto" | "mayoria", umbralDb = -50): number[] {
  const e = new Esperador(grupos, criterio);
  const avances: number[] = [];
  for (let fin = WINDOW; fin <= x.length; fin += HOP) {
    const ventana = x.subarray(fin - WINDOW, fin);
    const nivel = rmsDb(x, fin);
    if (e.actualizar({ t: (fin / RATE) * 1000, espectro: analizar(ventana, RATE), rmsDb: nivel, abierta: nivel >= umbralDb })) avances.push(fin / RATE);
  }
  return avances;
}
const gruposDe = (t: Toma): Grupo[] => t.expected.map((midis, i) => ({ tick: i * 480, midis }));

describe.skipIf(tomas.length === 0)("modo esperar con el banco real", () => {
  for (const id of ["escala-do-mayor", "himno-alegria"]) {
    for (const criterio of ["mayoria", "exacto"] as const) {
      it(`${id} (${criterio}): avanza nota por nota hasta el final`, () => {
        const toma = tomas.find((t) => t.id === id) as Toma;
        const avances = tocar(leerWav(id), gruposDe(toma), criterio);
        expect(avances.length, `avanzó ${avances.length} de ${toma.expected.length}`).toBeGreaterThanOrEqual(Math.ceil(toma.expected.length * 0.85));
        expect(avances.length).toBeLessThanOrEqual(toma.expected.length);
      });
    }
  }

  it("si suena otra cosa, no avanza (la escala frente a lo que pide el himno)", () => {
    const escala = leerWav("escala-do-mayor");
    const himno = tomas.find((t) => t.id === "himno-alegria") as Toma;
    // El himno arranca en Mi; la escala arranca en Do: no tiene que pasar de ahí.
    expect(tocar(escala, gruposDe(himno), "mayoria").length).toBeLessThanOrEqual(2);
  });

  it("con silencio no avanza", () => {
    const silencio = tomas.find((t) => t.expected.length === 0);
    if (!silencio) return;
    const himno = tomas.find((t) => t.id === "himno-alegria") as Toma;
    expect(tocar(leerWav(silencio.id), gruposDe(himno), "mayoria")).toEqual([]);
  });

  it("espera: sin tocar lo que sigue, la partitura no avanza aunque suene lo anterior", () => {
    // Se le pide solo el primer grupo de la escala (Do) y el siguiente se le pide un Fa# que nunca suena: se queda ahí.
    const escala = tomas.find((t) => t.id === "escala-do-mayor") as Toma;
    const grupos: Grupo[] = [{ tick: 0, midis: [60] }, { tick: 480, midis: [66] }, { tick: 960, midis: [64] }];
    const avances = tocar(leerWav(escala.id), grupos, "mayoria");
    expect(avances.length).toBe(1);
  });
});

describe("armónicos (PIA-99)", () => {
  it("reconoce las notas que caen sobre un armónico de otra", () => {
    expect(esArmonico(48, 76)).toBe(true); // el 5.º armónico de un Do3 es casi un Mi5
    expect(esArmonico(48, 60)).toBe(true); // la octava
    expect(esArmonico(48, 67)).toBe(true); // la quinta una octava arriba
    expect(esArmonico(60, 60)).toBe(false); // la misma nota no
    expect(esArmonico(60, 64)).toBe(false); // un Mi cercano no
    expect(esArmonico(76, 48)).toBe(false); // hacia abajo no hay armónicos
  });

  describe.skipIf(tomas.length === 0)("con el banco real", () => {
    it("tocar un Do3 no hace avanzar al Mi5 que viene después (su quinto armónico)", () => {
      const avances = tocar(leerWav("nota-do3"), [{ tick: 0, midis: [48] }, { tick: 480, midis: [76] }], "mayoria");
      expect(avances.length).toBe(1);
    });
    it("tampoco en «exacto»", () => {
      const avances = tocar(leerWav("nota-do3"), [{ tick: 0, midis: [48] }, { tick: 480, midis: [76] }], "exacto");
      expect(avances.length).toBe(1);
    });
  });
});

describe.skipIf(tomas.length === 0)("nota repetida (PIA-101)", () => {
  const mezcla = (partes: Array<[string, number]>, seg = 5): Float32Array => {
    const x = new Float32Array(RATE * seg);
    for (const [id, t] of partes) {
      const w = leerWav(id);
      const o = Math.round(t * RATE);
      for (let i = 0; i < w.length && o + i < x.length; i++) x[o + i] = (x[o + i] ?? 0) + (w[i] ?? 0);
    }
    return x;
  };
  const dos: Grupo[] = [{ tick: 0, midis: [67] }, { tick: 480, midis: [67] }];

  for (const criterio of ["mayoria", "exacto"] as const) {
    for (const separacion of [0.6, 0.9, 1.5]) {
      it(`Sol4 tocado dos veces con ${separacion} s de diferencia cuenta las dos (${criterio})`, () => {
        const x = mezcla([["nota-sol4", 0.3], ["nota-sol4", 0.3 + separacion]]);
        expect(tocar(x, dos, criterio).length).toBe(2);
      });
    }
    it(`un solo Sol4 que suena largo no cuenta por dos (${criterio})`, () => {
      expect(tocar(mezcla([["nota-sol4", 0.3]]), dos, criterio).length).toBe(1);
    });
  }
});

describe.skipIf(tomas.length === 0)("octava a la vez (PIA-102)", () => {
  const mezcla = (partes: Array<[string, number]>, seg = 6): Float32Array => {
    const x = new Float32Array(RATE * seg);
    for (const [id, t] of partes) {
      const w = leerWav(id);
      const o = Math.round(t * RATE);
      for (let i = 0; i < w.length && o + i < x.length; i++) x[o + i] = (x[o + i] ?? 0) + (w[i] ?? 0);
    }
    return x;
  };
  const grupos: Grupo[] = [{ tick: 0, midis: [48, 72] }, { tick: 480, midis: [76] }];
  for (const criterio of ["mayoria", "exacto"] as const) {
    it(`Do3 y Do5 juntos avanzan el grupo (${criterio})`, () => {
      expect(tocar(mezcla([["nota-do3", 0.3], ["nota-do5", 0.3]]), grupos, criterio).length).toBe(1);
    });
    it(`Do3 y Do5 uno después del otro también (${criterio})`, () => {
      expect(tocar(mezcla([["nota-do3", 0.3], ["nota-do5", 0.8]]), grupos, criterio).length).toBe(1);
    });
    it(`repetir el Do Do no hace avanzar al Mi5 (${criterio})`, () => {
      const x = mezcla([["nota-do3", 0.3], ["nota-do5", 0.3], ["nota-do3", 1.2], ["nota-do5", 1.2], ["nota-do3", 2.1], ["nota-do5", 2.1]]);
      expect(tocar(x, grupos, criterio).length).toBe(1);
    });
  }
});
