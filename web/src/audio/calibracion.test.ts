import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analizar, HOP, WINDOW } from "./detector";
import { ARMONICOS_CALIBRADOS, calibracionVacia, CUADROS_POR_NOTA, cuadroMsDe, GrabadorDeNota, guardarCalibracion, leerCalibracion } from "./calibracion";

const RATE = 44100;
const BANCO = join(dirname(fileURLToPath(import.meta.url)), "../../../app/src/test/resources/audios/acustico");
const hay = existsSync(join(BANCO, "nota-do3.wav"));
function leerWav(id: string): Float32Array {
  const b = readFileSync(join(BANCO, `${id}.wav`));
  return Float32Array.from({ length: b.readUInt32LE(40) / 2 }, (_, i) => b.readInt16LE(44 + 2 * i) / 32768);
}
function rmsDb(x: Float32Array, fin: number): number {
  let s = 0;
  for (let i = fin - 2048; i < fin; i++) s += (x[i] ?? 0) ** 2;
  return 20 * Math.log10(Math.sqrt(s / 2048) + 1e-9);
}
function grabar(x: Float32Array, midi: number): GrabadorDeNota {
  const g = new GrabadorDeNota(midi, cuadroMsDe(RATE));
  for (let fin = WINDOW; fin <= x.length; fin += HOP) g.actualizar(analizar(x.subarray(fin - WINDOW, fin), RATE), rmsDb(x, fin));
  return g;
}

describe("calibración: guardado", () => {
  it("lo que se guarda se vuelve a leer igual", () => {
    const c = calibracionVacia();
    c.notas["48"] = { midi: 48, cuadroMs: 46.4, niveles: [[10.04, 20], [8, 9.5]] };
    let guardado = "";
    expect(guardarCalibracion({ setItem: (_k, v) => void (guardado = v) }, c)).toBe(true);
    expect(leerCalibracion(guardado).notas["48"]?.niveles).toEqual([[10, 20], [8, 9.5]]);
  });
  it("datos rotos o ausentes dan una calibración vacía", () => {
    for (const t of [null, "", "no es json", '{"version":2}', '{"version":1,"notas":3}']) expect(Object.keys(leerCalibracion(t).notas)).toEqual([]);
  });
  it("sin almacenamiento avisa que no guardó", () => {
    expect(guardarCalibracion(null, calibracionVacia())).toBe(false);
  });
});

describe.skipIf(!hay)("calibración: grabar una nota", () => {
  it("el Do3 de una grabación queda grabado con todos sus cuadros y armónicos", () => {
    const g = grabar(leerWav("nota-do3"), 48);
    expect(g.estado).toBe("lista");
    const p = g.perfil();
    expect(p?.niveles.length).toBe(CUADROS_POR_NOTA);
    expect(p?.niveles.every((f) => f.length === ARMONICOS_CALIBRADOS)).toBe(true);
  });
  it("si suena otra nota, no graba nada", () => {
    const g = grabar(leerWav("nota-sol4"), 48);
    expect(g.estado).not.toBe("lista");
    expect(g.perfil()).toBeNull();
  });
  it("el Do2 grave, que titila en el detector, también se graba", () => {
    expect(grabar(leerWav("nota-do2"), 36).estado).toBe("lista");
  });
  it("con silencio, no graba", () => {
    expect(grabar(new Float32Array(RATE * 3), 48).estado).toBe("esperando");
  });
});

describe.skipIf(!hay)("calibración: solo acepta la nota pedida (con el banco real)", () => {
  const NOTAS: Array<[string, number]> = [["do2", 36], ["sol2", 43], ["do3", 48], ["mi3", 52], ["sol3", 55], ["do4", 60], ["mi4", 64], ["sol4", 67], ["do5", 72], ["mi5", 76], ["sol5", 79]];
  for (const [id, m] of NOTAS) {
    it(`tocando ${id}: se acepta como ${id} y no como ninguna otra de la lista`, () => {
      const x = leerWav(`nota-${id}`);
      const aceptadas = NOTAS.filter(([, pedida]) => grabar(x, pedida).estado === "lista").map(([, pedida]) => pedida);
      expect(aceptadas).toEqual([m]);
    });
  }
  it("si el sonido del teclado se termina de golpe pasado un buen rato, la nota queda grabada con lo que hay", () => {
    const x = leerWav("nota-do3").slice(0, Math.round(RATE * 2.0));
    const corto = new Float32Array(RATE * 4);
    corto.set(x);
    const p = grabar(corto, 48).perfil();
    expect(p).not.toBeNull();
    expect(p?.niveles.length).toBeGreaterThanOrEqual(30);
  });
  it("una nota que se apaga sola en poco más de un segundo (aunque se mantenga la tecla) se graba igual", () => {
    const w = leerWav("nota-do3");
    const x = new Float32Array(RATE * 4);
    for (let i = 0; i < w.length && i < RATE * 1.4; i++) x[i] = (w[i] ?? 0) * 10 ** ((-20 * (i / (RATE * 1.4))) / 20);
    expect(grabar(x, 48).perfil()).not.toBeNull();
  });
  it("cuando la tecla se suelta antes de tiempo, descarta y no guarda", () => {
    const x = leerWav("nota-do3").slice(0, RATE); // 1 s de nota y se corta de golpe
    const corto = new Float32Array(RATE * 4);
    corto.set(x);
    expect(grabar(corto, 48).perfil()).toBeNull();
  });
});

// ---- Con la calibración real del Casio CA-100 de Fede (11 notas) ----
import cal from "./fixtures/calibracion-casio.json";
import { armonicoDe, loExplicaLaGrave, refinarGrupo, type Calibracion } from "./calibracion";
import { hzDeMidi, type Espectro } from "./detector";

describe("calibración: distinguir una nota aguda de un armónico de una grave", () => {
  const c = cal as unknown as Calibracion;
  const sumaDb = (a: number, b: number): number => 10 * Math.log10(10 ** (a / 10) + 10 ** (b / 10));
  const arranque = (f: number[][]): number => f.findIndex((x) => (x[0] as number) > 30);
  const pares: Array<[number, number]> = [[48, 72], [48, 76], [52, 76], [36, 60], [48, 67], [43, 67], [36, 55]];

  it("reconoce sobre qué armónico cae cada nota", () => {
    expect(armonicoDe(48, 72)).toBe(4);
    expect(armonicoDe(48, 76)).toBe(5);
    expect(armonicoDe(48, 60)).toBe(2);
    expect(armonicoDe(48, 64)).toBeNull();
    expect(armonicoDe(72, 48)).toBeNull();
  });

  for (const [g, a] of pares) {
    for (const escala of [-6, 0, 6]) {
      it(`${g} solo: el ${a} se explica por sus armónicos (volumen ${escala >= 0 ? "+" : ""}${escala} dB)`, () => {
        const P = (c.notas[String(g)] as { niveles: number[][] }).niveles;
        const k = armonicoDe(g, a) as number;
        for (const dt of [3, 8, 15, 25]) {
          const fila = (P[arranque(P) + dt] as number[]).map((n) => n + escala);
          expect(loExplicaLaGrave(c.notas[String(g)] as never, g, a, fila, fila[k - 1] as number, [])).toBe(true);
        }
      });
      it(`${g} + ${a} juntos: el ${a} se oye de verdad (volumen ${escala >= 0 ? "+" : ""}${escala} dB)`, () => {
        const P = (c.notas[String(g)] as { niveles: number[][] }).niveles;
        const E = (c.notas[String(a)] as { niveles: number[][] }).niveles;
        const k = armonicoDe(g, a) as number;
        for (const dt of [3, 8, 15]) {
          const fila = (P[arranque(P) + dt] as number[]).map((n) => n + escala);
          const propia = (E[arranque(E) + dt] as number[])[0] as number;
          const nivel = sumaDb(fila[k - 1] as number, propia + escala);
          expect(loExplicaLaGrave(c.notas[String(g)] as never, g, a, fila, nivel, [a]), `dt ${dt}`).toBe(false);
        }
      });
    }
  }
});

describe("calibración: el detector con notas armadas desde la calibración real", () => {
  const c = cal as unknown as Calibracion;
  type Fila = number[];
  const fila = (m: number, dt: number): Fila => {
    const P = (c.notas[String(m)] as { niveles: number[][] }).niveles;
    return P[Math.min(P.length - 1, arranque(P) + dt)] as Fila;
  };
  const arranque = (f: number[][]): number => f.findIndex((x) => (x[0] as number) > 30);
  /** Un espectro falso: cada nota que suena aporta sus armónicos calibrados; el resto es ruido. */
  const espectroDe = (suenan: number[], dt = 8): Espectro => {
    const nivelDb = (f: number): number => {
      let pot = 10 ** (5 / 10);
      for (const q of suenan) {
        const fl = fila(q, dt);
        for (let k = 1; k <= fl.length; k++) if (Math.abs(12 * Math.log2(f / (hzDeMidi(q) * k))) < 0.35) pot += 10 ** ((fl[k - 1] as number) / 10);
      }
      return 10 * Math.log10(pot);
    };
    return { nivelDb } as unknown as Espectro;
  };
  const casos: Array<[string, number[], number[], boolean[]]> = [
    ["Do3 solo", [48], [48, 72], [true, false]],
    ["Do5 solo", [72], [48, 72], [false, true]],
    ["Do3 + Do5", [48, 72], [48, 72], [true, true]],
    ["Do3 solo, se pide Mi5", [48], [76], [false]],
    ["Do5 solo, se pide Do3 + Mi5", [72], [48, 76], [false, false]],
    ["Do3 + Mi5", [48, 76], [48, 76], [true, true]],
    ["Do3 solo, se pide Do3", [48], [48], [true]],
    ["Do2 + Do4", [36, 60], [36, 60], [true, true]],
    ["Do2 solo, se pide Do2 + Do4", [36], [36, 60], [true, false]],
    ["Sol4 solo, se pide Do3 + Sol4", [67], [48, 67], [false, true]],
  ];
  for (const dt of [4, 10, 20]) {
    for (const [nombre, suenan, piden, esperado] of casos) {
      it(`${nombre} (a ${dt} cuadros del ataque)`, () => {
        // El detector crudo da por buenas las notas pedidas que traen su energía en los armónicos: acá se parte de «todas suenan».
        expect(refinarGrupo(espectroDe(suenan, dt), piden, piden.map(() => true), c)).toEqual(esperado);
      });
    }
  }
});
