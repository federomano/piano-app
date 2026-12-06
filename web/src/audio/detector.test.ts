import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analizar, Detector, HOP, hzDeMidi, nombreDeNota, RIVALS, WINDOW } from "./detector";

const RATE = 44100;

/** Una nota «de piano» sintética: armónicos que decaen, con una desafinación opcional en centésimas. */
function nota(midi: number, cents = 0, frames = WINDOW, gain = 0.3): Float32Array {
  const f0 = hzDeMidi(midi) * 2 ** (cents / 1200);
  return Float32Array.from({ length: frames }, (_, i) => {
    const t = i / RATE;
    let v = 0;
    for (let h = 1; h <= 8; h++) v += Math.sin(2 * Math.PI * f0 * h * t) / h ** 1.2;
    return v * gain * 0.5;
  });
}
const mezcla = (...xs: Float32Array[]): Float32Array =>
  Float32Array.from({ length: xs[0]?.length ?? 0 }, (_, i) => Math.max(-1, Math.min(1, xs.reduce((s, x) => s + (x[i] ?? 0), 0))));
const detectar = (ventana: Float32Array, esperada: number) => analizar(ventana, RATE).detectar(esperada);

describe("detector: notas sintéticas", () => {
  it("detecta una nota tocada", () => {
    for (const m of [48, 55, 60, 64, 67, 72, 79, 84]) expect(detectar(nota(m), m).suena, nombreDeNota(m)).toBe(true);
  });
  it("el silencio no detecta nada", () => {
    expect(detectar(new Float32Array(WINDOW), 60).suena).toBe(false);
  });
  it("no confunde la misma nota en otra octava", () => {
    expect(detectar(nota(60), 72).suena).toBe(false);
    expect(detectar(nota(60), 48).suena).toBe(false);
    expect(detectar(nota(72), 60).suena).toBe(false);
  });
  it("no confunde notas vecinas", () => {
    for (const d of [-2, -1, 1, 2]) expect(detectar(nota(60), 60 + d).suena, `se espera ${60 + d}`).toBe(false);
  });
  it("una quinta no es la nota de base", () => {
    expect(detectar(nota(67), 60).suena).toBe(false);
  });
  it("tolera un piano desafinado", () => {
    expect(detectar(nota(60, 25), 60).suena).toBe(true);
    expect(detectar(nota(60, -25), 60).suena).toBe(true);
  });
  it("encuentra la nota dentro de un acorde", () => {
    const acorde = mezcla(nota(60), nota(64), nota(67));
    expect(detectar(acorde, 64).suena).toBe(true);
    expect(detectar(acorde, 62).suena).toBe(false);
  });
});

describe("detector en vivo", () => {
  it("necesita una ventana completa primero", () => {
    const d = new Detector(RATE);
    expect(d.listo).toBe(false);
    expect(d.detectar(60).suena).toBe(false);
    const bloque = nota(60, 0, 1024);
    for (let i = 0; i < 7; i++) d.procesar(bloque);
    expect(d.listo).toBe(false);
    d.procesar(bloque);
    expect(d.listo).toBe(true);
  });
  it("detecta la nota del audio más reciente", () => {
    const d = new Detector(RATE);
    const todo = Float32Array.from([...nota(72, 0, 4 * WINDOW), ...nota(60, 0, 2 * WINDOW)]);
    for (let i = 0; i < todo.length; i += 1024) d.procesar(todo.subarray(i, i + 1024));
    expect(d.detectar(60).suena).toBe(true);
    expect(d.detectar(72).suena).toBe(false);
  });
  it("avisa cuándo volver a analizar", () => {
    const d = new Detector(RATE);
    const bloque = new Float32Array(1024);
    for (let i = 0; i < 8; i++) d.procesar(bloque);
    expect(d.consumirNuevo()).toBe(true);
    expect(d.consumirNuevo()).toBe(false);
    for (let i = 0; i < HOP / 1024; i++) d.procesar(bloque);
    expect(d.consumirNuevo()).toBe(true);
  });
  it("un análisis tarda poco", () => {
    const w = nota(60);
    detectar(w, 60);
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) detectar(w, 60);
    expect((performance.now() - t0) / 10).toBeLessThan(60);
  });
});

describe("nombreDeNota", () => {
  it("usa Do central = Do4", () => {
    expect(nombreDeNota(60)).toBe("Do4");
    expect(nombreDeNota(70)).toBe("La#4");
    expect(nombreDeNota(58)).toBe("La#3");
  });
});

// ---- El banco real de Fede (el mismo de la versión Android) ----

const BANCO = join(dirname(fileURLToPath(import.meta.url)), "../../../app/src/test/resources/audios/acustico");
interface Toma {
  id: string;
  expected: number[][];
}
function leerWav(id: string): Float32Array {
  const b = readFileSync(join(BANCO, `${id}.wav`));
  const cuenta = b.readUInt32LE(40) / 2;
  return Float32Array.from({ length: cuenta }, (_, i) => b.readInt16LE(44 + 2 * i) / 32768);
}
const tomas: Toma[] = existsSync(join(BANCO, "labels.json"))
  ? (JSON.parse(readFileSync(join(BANCO, "labels.json"), "utf8")) as { takes: Toma[] }).takes
  : [];
/** Dónde empieza a sonar la nota: el primer bloque que llega a la cuarta parte del máximo. */
function inicioDe(x: Float32Array): number {
  const hop = 512;
  const rms: number[] = [];
  for (let b = 0; b < Math.floor((x.length - hop) / hop); b++) {
    let s = 0;
    for (let i = b * hop; i < (b + 1) * hop; i++) s += (x[i] as number) ** 2;
    rms.push(Math.sqrt(s / hop));
  }
  const limite = Math.max(Math.max(...rms) * 0.25, 1e-3);
  return rms.findIndex((v) => v > limite) * hop;
}
function ventanaQueTerminaEn(x: Float32Array, fin: number): Float32Array {
  return Float32Array.from({ length: WINDOW }, (_, k) => x[fin - WINDOW + k] ?? 0);
}

describe.skipIf(tomas.length === 0)("detector: banco real de audios", () => {
  it("encuentra las notas sueltas (90% o más) sin falsas alarmas", () => {
    let positivos = 0;
    let halladas = 0;
    let negativos = 0;
    const falsas: string[] = [];
    const perdidas: string[] = [];
    for (const toma of tomas.filter((t) => t.id.startsWith("nota-") && t.expected.length === 1 && t.expected[0]?.length === 1)) {
      const x = leerWav(toma.id);
      const n = toma.expected[0]?.[0] as number;
      const inicio = inicioDe(x);
      for (const demora of [0.2, 0.35, 0.5, 0.8]) {
        const esp = analizar(ventanaQueTerminaEn(x, inicio + Math.trunc(demora * RATE)), RATE);
        positivos++;
        if (esp.detectar(n).suena) halladas++;
        else perdidas.push(`${toma.id}@${demora}`);
        for (const d of RIVALS) {
          const m = n + d;
          if (m < 36 || m > 84) continue;
          negativos++;
          if (esp.detectar(m).suena) falsas.push(`${toma.id}@${demora} como ${nombreDeNota(m)}`);
        }
      }
    }
    for (const toma of tomas.filter((t) => t.expected.length === 0)) {
      const x = leerWav(toma.id);
      for (const s of [0.5, 1.5, 2.5, 3.5]) {
        const esp = analizar(ventanaQueTerminaEn(x, Math.trunc((s + 0.19) * RATE)), RATE);
        for (let m = 36; m <= 84; m += 3) {
          negativos++;
          if (esp.detectar(m).suena) falsas.push(`${toma.id}@${s} como ${nombreDeNota(m)}`);
        }
      }
    }
    expect(halladas / positivos, `detectó ${halladas} de ${positivos}. Fallas: ${perdidas}`).toBeGreaterThanOrEqual(0.9);
    expect(falsas.length, `falsas alarmas: ${falsas} de ${negativos}`).toBeLessThanOrEqual(negativos / 100);
  });

  it("sigue las melodías: cada nota aparece y las que no están casi no", () => {
    for (const id of ["escala-do-mayor", "himno-alegria"]) {
      const toma = tomas.find((t) => t.id === id);
      if (!toma) continue;
      const x = leerWav(id);
      const enLaCancion = new Set(toma.expected.flat());
      const aciertos = new Map<number, number>();
      let ventanas = 0;
      for (let fin = WINDOW; fin <= x.length; fin += 4410) {
        const esp = analizar(ventanaQueTerminaEn(x, fin), RATE);
        ventanas++;
        for (let m = 48; m <= 84; m++) if (esp.detectar(m).suena) aciertos.set(m, (aciertos.get(m) ?? 0) + 1);
      }
      for (const m of enLaCancion) expect(aciertos.get(m) ?? 0, `${id}: nunca detectó ${nombreDeNota(m)}`).toBeGreaterThanOrEqual(3);
      let sueltas = 0;
      for (const [m, c] of aciertos) if (!enLaCancion.has(m)) sueltas += c;
      expect(sueltas, `${id}: ${sueltas} detecciones de notas que no están, en ${ventanas} ventanas`).toBeLessThanOrEqual(ventanas / 10);
    }
  });
});
