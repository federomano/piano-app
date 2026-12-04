import { describe, expect, it } from "vitest";
import { EJEMPLOS, EJEMPLO_INICIAL } from "./ejemplos";
import { NOMBRE_APP, plural, prepararArchivo, prepararPartitura } from "./app";

describe("pantalla inicial", () => {
  it("se llama Piano", () => {
    expect(NOMBRE_APP).toBe("Piano");
  });

  it("incluye los 14 ejemplos de docs/ejemplos y el inicial está entre ellos", () => {
    expect(EJEMPLOS.length).toBe(14);
    expect(EJEMPLOS.map((e) => e.nombre)).toContain(EJEMPLO_INICIAL);
  });

  it("todos los ejemplos se preparan sin avisos", () => {
    for (const e of EJEMPLOS) {
      const r = prepararPartitura(e.texto);
      expect(r.ok, e.nombre).toBe(true);
    }
  });

  it("un archivo roto devuelve avisos en vez de fallar", () => {
    const r = prepararPartitura("{ esto no es json");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.avisos.length).toBeGreaterThan(0);
  });

  it("abre un archivo desde sus bytes, también con la marca de orden de UTF-8", () => {
    const texto = EJEMPLOS[0]!.texto;
    const bytes = new TextEncoder().encode(texto);
    expect(prepararArchivo(bytes).ok).toBe(true);
    const conMarca = new Uint8Array([0xef, 0xbb, 0xbf, ...bytes]);
    expect(prepararArchivo(conMarca).ok).toBe(true);
  });

  it("un archivo con una clave de más o que no es texto devuelve el aviso en español", () => {
    const roto = JSON.parse(EJEMPLOS[0]!.texto) as Record<string, unknown>;
    roto.claveDeMas = 1;
    const r = prepararArchivo(new TextEncoder().encode(JSON.stringify(roto)));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.avisos.join(" ")).toMatch(/claveDeMas/);
    expect(prepararArchivo(new Uint8Array([0xff, 0xfe, 0x00])).ok).toBe(false);
  });

  it("los avisos de cantidad van en singular y plural", () => {
    expect(plural(1, "partitura", "partituras")).toBe("1 partitura");
    expect(plural(0, "partitura", "partituras")).toBe("0 partituras");
    expect(plural(3, "partitura nueva", "partituras nuevas")).toBe("3 partituras nuevas");
  });
});
