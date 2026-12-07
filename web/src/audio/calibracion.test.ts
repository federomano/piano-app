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
