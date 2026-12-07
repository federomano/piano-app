import { describe, expect, it } from "vitest";
import { APROBADO, Juego, TOLERANCIA_TICKS, textoResultado } from "./juego";

const grupos = (n: number) => Array.from({ length: n }, (_, i) => ({ tick: i * 480, midis: [60 + i] }));

describe("juego", () => {
  it("sin esperar: a tiempo es verde y fuera del margen es rojo", () => {
    const j = new Juego(grupos(3));
    j.tocado(0, 0 + TOLERANCIA_TICKS); // justo en el borde
    j.tocado(1, 480 - TOLERANCIA_TICKS - 1); // adelantado de más
    expect(j.color).toEqual(["verde", "rojo", null]);
    expect(j.resultado().aciertos).toBe(1);
  });

  it("sin esperar: lo que pasa la línea sin tocarse se pone rojo, y solo una vez", () => {
    const j = new Juego(grupos(3));
    expect(j.vencer(100)).toEqual([]);
    expect(j.vencer(TOLERANCIA_TICKS + 1)).toEqual([0]);
    expect(j.color).toEqual(["rojo", null, null]);
    expect(j.vencer(TOLERANCIA_TICKS + 2)).toEqual([]);
    // un grupo tocado a tiempo no se pone rojo después
    const k = new Juego(grupos(2));
    k.tocado(0, 0);
    k.vencer(5000);
    expect(k.color).toEqual(["verde", "rojo"]);
  });

  it("con esperar: rojo al llegar sin tocar y verde cuando le pega, pero no cuenta como acertado", () => {
    const j = new Juego(grupos(2));
    j.llegoSinTocar(0);
    expect(j.color[0]).toBe("rojo");
    j.tocadoEsperando(0);
    expect(j.color[0]).toBe("verde");
    j.tocadoEsperando(1); // tocada antes de llegar: cuenta
    expect(j.resultado()).toMatchObject({ aciertos: 1, total: 2, porcentaje: 50, aprobo: false });
  });

  it("solo se juzga desde donde se dio play", () => {
    const j = new Juego(grupos(4), 2);
    j.vencer(10_000);
    expect(j.color).toEqual([null, null, "rojo", "rojo"]);
    expect(j.resultado().total).toBe(2);
  });

  it("aprueba con 85 % o más; al cerrar lo pendiente falla", () => {
    const j = new Juego(grupos(20));
    for (let i = 0; i < 17; i++) j.tocado(i, i * 480);
    j.cerrar();
    const r = j.resultado();
    expect(r).toMatchObject({ aciertos: 17, total: 20, porcentaje: 85, aprobo: true });
    expect(17 / 20).toBeGreaterThanOrEqual(APROBADO);
    expect(textoResultado(r)).toBe("Aprobaste · 85 %");
    const k = new Juego(grupos(20));
    for (let i = 0; i < 16; i++) k.tocado(i, i * 480);
    k.cerrar();
    expect(textoResultado(k.resultado())).toBe("No aprobaste · 80 %");
  });

  it("sin notas que juzgar no se aprueba", () => {
    expect(new Juego([]).resultado()).toMatchObject({ total: 0, aprobo: false });
  });

  it("con esperar: tocar mucho antes de que llegue la partitura es rojo y cuenta como fallado", () => {
    const j = new Juego(grupos(2));
    j.tocadoTemprano(0);
    expect(j.color[0]).toBe("rojo");
    expect(j.tocadoTemprano(0)).toBe(false);
    j.tocadoEsperando(1);
    expect(j.resultado()).toMatchObject({ aciertos: 1, total: 2 });
  });
});
