import { describe, expect, it } from "vitest";
import { DEFAULTS } from "./ajustes";
import {
  AlmacenMemoria,
  crearRespaldo,
  guardarAbierta,
  importarPartituras,
  leerRespaldo,
  listar,
  nombreDeArchivo,
  nombreDeRespaldo,
  textoDeBytes,
} from "./biblioteca";

describe("nombres", () => {
  it("el nombre de la lista es el del archivo sin .json ni carpeta", () => {
    expect(nombreDeArchivo("Mi pieza.json")).toBe("Mi pieza");
    expect(nombreDeArchivo("C:\\Descargas\\bach.JSON")).toBe("bach");
    expect(nombreDeArchivo("/tmp/x/escala.json")).toBe("escala");
    expect(nombreDeArchivo(".json")).toBe("Sin nombre");
  });

  it("el respaldo lleva la fecha en el nombre", () => {
    expect(nombreDeRespaldo(new Date(2026, 11, 4))).toBe("piano-respaldo-2026-12-04.json");
  });

  it("el texto de un archivo se lee sin la marca de orden de UTF-8", () => {
    expect(textoDeBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]))).toBe("{}");
  });
});

describe("biblioteca", () => {
  it("lo que se abre queda guardado, y la versión nueva con el mismo nombre reemplaza a la vieja", async () => {
    const a = new AlmacenMemoria();
    await guardarAbierta(a, "bach", "v1", 1000);
    await guardarAbierta(a, "bach", "v2", 2000);
    await guardarAbierta(a, "escala", "x", 1500);
    expect((await listar(a)).map((p) => [p.nombre, p.texto])).toEqual([
      ["bach", "v2"],
      ["escala", "x"],
    ]);
  });

  it("se puede borrar una partitura", async () => {
    const a = new AlmacenMemoria();
    await guardarAbierta(a, "uno", "x");
    await a.borrar("uno");
    expect(await listar(a)).toEqual([]);
  });
});

describe("respaldo", () => {
  it("lo exportado se vuelve a leer igual", () => {
    const r = crearRespaldo({ ...DEFAULTS, speed: 70, names: true }, [{ nombre: "a", texto: "{}", fecha: 5 }]);
    const leido = leerRespaldo(JSON.stringify(r));
    expect(leido).toEqual({ ok: true, ajustes: { ...DEFAULTS, speed: 70, names: true }, partituras: [{ nombre: "a", texto: "{}", fecha: 5 }] });
  });

  it("avisa claro cuando el archivo no es un respaldo", () => {
    expect(leerRespaldo("no es json")).toMatchObject({ ok: false, aviso: expect.stringContaining("JSON") });
    const partitura = leerRespaldo(JSON.stringify({ title: "Mi pieza", notes: [] }));
    expect(partitura).toMatchObject({ ok: false, aviso: expect.stringContaining("Abrir archivo") });
    expect(leerRespaldo(JSON.stringify({ formato: "piano-respaldo", version: 9, partituras: [] }))).toMatchObject({ ok: false });
    expect(leerRespaldo(JSON.stringify({ formato: "piano-respaldo", version: 1 }))).toMatchObject({ ok: false });
  });

  it("ignora las entradas rotas pero no el resto, y arregla ajustes dañados", () => {
    const r = leerRespaldo(
      JSON.stringify({ formato: "piano-respaldo", version: 1, ajustes: { speed: "rápido" }, partituras: [{ nombre: "ok", texto: "t" }, { nombre: 3 }, null, { nombre: " ", texto: "t" }] }),
    );
    expect(r).toEqual({ ok: true, ajustes: DEFAULTS, partituras: [{ nombre: "ok", texto: "t", fecha: 0 }] });
  });

  it("al importar no se pierde nada: mismo contenido no se repite, distinto contenido entra con otro nombre", async () => {
    const a = new AlmacenMemoria();
    await guardarAbierta(a, "bach", "v1", 1);
    const entraron = await importarPartituras(a, [
      { nombre: "bach", texto: "v1", fecha: 2 }, // igual: no hace falta
      { nombre: "bach", texto: "v2", fecha: 3 }, // distinto: "bach (2)"
      { nombre: "bach", texto: "v3", fecha: 4 }, // otro distinto: "bach (3)"
      { nombre: "nueva", texto: "n", fecha: 5 },
    ]);
    expect(entraron).toBe(3);
    expect((await listar(a)).map((p) => p.nombre).sort()).toEqual(["bach", "bach (2)", "bach (3)", "nueva"]);
    // Importar el mismo respaldo otra vez no duplica nada.
    expect(await importarPartituras(a, [{ nombre: "bach", texto: "v2", fecha: 3 }, { nombre: "nueva", texto: "n", fecha: 5 }])).toBe(0);
  });
});
