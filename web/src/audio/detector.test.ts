import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analizar, Detector, HOP, hzDeMidi, necesarias, nombreDeNota, RIVALS, SeguidorDeConjunto, WINDOW } from "./detector";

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

describe("detector de conjuntos (acordes y dos manos)", () => {
  const conjunto = (notas: number[], esperadas: number[]) => analizar(mezcla(...notas.map((m) => nota(m))), RATE).detectarConjunto(esperadas);

  it("un acorde completo suena completo", () => {
    expect(conjunto([60, 64, 67], [60, 64, 67]).suenan).toEqual([true, true, true]);
  });
  it("una quinta se detecta aunque cada nota sea «rival» de la otra", () => {
    expect(analizar(mezcla(nota(60), nota(67)), RATE).detectar(60).suena).toBe(false); // sola, la quinta confunde
    expect(conjunto([60, 67], [60, 67]).suenan).toEqual([true, true]);
  });
  it("se nota cuando falta una nota del acorde", () => {
    const r = conjunto([60, 67], [60, 64, 67]);
    expect(r.suenan).toEqual([true, false, true]);
    expect(r.cuantas).toBe(2);
  });
  it("el silencio no da ninguna", () => {
    expect(analizar(new Float32Array(WINDOW), RATE).detectarConjunto([60, 64, 67]).cuantas).toBe(0);
  });
  it("cuántas notas hacen falta según el criterio", () => {
    expect([2, 3, 4, 6].map((n) => necesarias(n, "todas"))).toEqual([2, 3, 4, 6]);
    expect([2, 3, 4, 6].map((n) => necesarias(n, "mayoria"))).toEqual([2, 2, 3, 4]);
  });
  it("límite conocido: tocar solo la grave de una octava da por tocada la octava", () => {
    // El 2.º armónico de Do3 cae justo sobre Do4: con las dos esperadas, no hay forma de separarlas.
    expect(conjunto([48], [48, 60]).suenan).toEqual([true, true]);
  });
});

describe("SeguidorDeConjunto", () => {
  const r = (notas: number[], suenan: boolean[]) => ({ notas, suenan, cuantas: suenan.filter(Boolean).length });
  it("acepta un acorde arpegiado rápido", () => {
    const s = new SeguidorDeConjunto([60, 64, 67], "todas", 350);
    expect(s.actualizar(r([60, 64, 67], [true, false, false]), 0)).toBe(false);
    expect(s.actualizar(r([60, 64, 67], [true, true, false]), 120)).toBe(false);
    expect(s.actualizar(r([60, 64, 67], [false, true, true]), 240)).toBe(true);
  });
  it("no junta notas que se tocaron muy separadas", () => {
    const s = new SeguidorDeConjunto([60, 64], "todas", 350);
    s.actualizar(r([60, 64], [true, false]), 0);
    expect(s.actualizar(r([60, 64], [false, true]), 800)).toBe(false);
  });
  it("con «mayoría» alcanzan 2 de 3, y se puede reiniciar", () => {
    const s = new SeguidorDeConjunto([60, 64, 67], "mayoria");
    expect(s.actualizar(r([60, 64, 67], [true, false, true]), 0)).toBe(true);
    s.reiniciar();
    expect(s.tocado(10)).toBe(false);
    expect(new SeguidorDeConjunto([], "todas").tocado(0)).toBe(false);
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

  it("acordes, quintas, octavas y dos manos: 90% con «mayoría» y 70% con «todas», y nada con silencio", () => {
    const conjuntos = tomas.filter((t) => t.expected.length === 1 && (t.expected[0]?.length ?? 0) > 1);
    let total = 0;
    let todas = 0;
    let mayoria = 0;
    for (const toma of conjuntos) {
      const x = leerWav(toma.id);
      const notas = toma.expected[0] as number[];
      const inicio = inicioDe(x);
      for (const demora of [0.2, 0.35, 0.5, 0.8]) {
        const r = analizar(ventanaQueTerminaEn(x, inicio + Math.trunc(demora * RATE)), RATE).detectarConjunto(notas);
        total++;
        if (r.cuantas >= necesarias(notas.length, "todas")) todas++;
        if (r.cuantas >= necesarias(notas.length, "mayoria")) mayoria++;
      }
    }
    expect(conjuntos.length).toBeGreaterThanOrEqual(7);
    expect(mayoria / total, `mayoría ${mayoria}/${total}`).toBeGreaterThanOrEqual(0.9);
    expect(todas / total, `todas ${todas}/${total}`).toBeGreaterThanOrEqual(0.7);
    for (const toma of tomas.filter((t) => t.expected.length === 0)) {
      const x = leerWav(toma.id);
      for (const s of [0.7, 1.7, 2.7, 3.7]) {
        const r = analizar(ventanaQueTerminaEn(x, Math.trunc((s + 0.19) * RATE)), RATE).detectarConjunto([60, 64, 67]);
        expect(r.cuantas, `${toma.id}@${s}`).toBe(0);
      }
    }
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
