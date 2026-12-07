import { describe, expect, it } from "vitest";
import { aDb, Compuerta, DB_MIN, entradasDeAudio, estadoProcesado, mensajeDeError, nivelDeBloque, restriccionesCrudas } from "./entrada";

describe("nivelDeBloque", () => {
  it("silencio da el piso", () => {
    expect(nivelDeBloque(new Float32Array(100))).toEqual({ rms: DB_MIN, pico: DB_MIN });
    expect(nivelDeBloque([])).toEqual({ rms: DB_MIN, pico: DB_MIN });
  });
  it("onda llena a 0 dB y seno a -3 dB de RMS", () => {
    const cuadrada = new Float32Array(100).fill(1);
    expect(nivelDeBloque(cuadrada).rms).toBeCloseTo(0, 5);
    const seno = Float32Array.from({ length: 1000 }, (_, i) => Math.sin((2 * Math.PI * i) / 100));
    const n = nivelDeBloque(seno);
    expect(n.rms).toBeCloseTo(-3.01, 1);
    expect(n.pico).toBeCloseTo(0, 1);
  });
  it("aDb", () => {
    expect(aDb(0.5)).toBeCloseTo(-6.02, 1);
    expect(aDb(0)).toBe(DB_MIN);
  });
});

describe("Compuerta", () => {
  it("abre al pasar el umbral y cierra con histéresis y retención", () => {
    const c = new Compuerta(-50, 4, 150);
    expect(c.actualizar(-60, 0)).toBe(false);
    expect(c.actualizar(-40, 10)).toBe(true);
    expect(c.actualizar(-52, 20)).toBe(true); // bajo el umbral pero dentro de la histéresis
    expect(c.actualizar(-70, 100)).toBe(true); // retención
    expect(c.actualizar(-70, 200)).toBe(false);
  });
  it("cambiar el umbral se aplica en seguida", () => {
    const c = new Compuerta(-50);
    expect(c.actualizar(-45, 0)).toBe(true);
    c.umbralDb = -30;
    expect(c.actualizar(-45, 1000)).toBe(false);
  });
});

describe("pedido y estado", () => {
  it("pide todo apagado y la entrada exacta", () => {
    const r = restriccionesCrudas("abc");
    expect(r.audio).toMatchObject({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, deviceId: { exact: "abc" } });
    expect((restriccionesCrudas().audio as MediaTrackConstraints).deviceId).toBeUndefined();
  });
  it("informa lo que quedó activo", () => {
    expect(estadoProcesado({})).toEqual({ sinProcesar: true, activos: [] });
    expect(estadoProcesado({ echoCancellation: true, autoGainControl: true })).toEqual({
      sinProcesar: false,
      activos: ["cancelación de eco", "control automático de volumen"],
    });
  });
  it("lista solo entradas y les pone nombre si no tienen", () => {
    const lista = [
      { kind: "audioinput", deviceId: "a", label: "Casio" },
      { kind: "audiooutput", deviceId: "b", label: "Parlante" },
      { kind: "audioinput", deviceId: "c", label: "" },
    ] as MediaDeviceInfo[];
    expect(entradasDeAudio(lista)).toEqual([
      { id: "a", nombre: "Casio" },
      { id: "c", nombre: "Entrada 2" },
    ]);
  });
  it("mensajes de error en español", () => {
    expect(mensajeDeError(new DOMException("x", "NotAllowedError"))).toContain("permiso");
    expect(mensajeDeError(new DOMException("x", "NotReadableError"))).toContain("otra aplicación");
    expect(mensajeDeError(new Error("x"))).toBe("No se pudo abrir el micrófono.");
  });
});

import { leerAjustesEntrada } from "./entrada";

describe("leerAjustesEntrada", () => {
  it("valores de fábrica ante basura", () => {
    expect(leerAjustesEntrada(null)).toEqual({ deviceId: "", umbralDb: -23, volumen: 0.5 });
    expect(leerAjustesEntrada("{no json")).toEqual({ deviceId: "", umbralDb: -23, volumen: 0.5 });
    expect(leerAjustesEntrada('{"umbralDb":"x","deviceId":3}')).toEqual({ deviceId: "", umbralDb: -23, volumen: 0.5 });
  });
  it("lee y limita el umbral", () => {
    expect(leerAjustesEntrada('{"deviceId":"a","umbralDb":-42}')).toEqual({ deviceId: "a", umbralDb: -42, volumen: 0.5 });
    expect(leerAjustesEntrada('{"umbralDb":-200}').umbralDb).toBe(-80);
    expect(leerAjustesEntrada('{"umbralDb":5}').umbralDb).toBe(-10);
    expect(leerAjustesEntrada('{"volumen":0.8}').volumen).toBe(0.8);
    expect(leerAjustesEntrada('{"volumen":3}').volumen).toBe(1);
    expect(leerAjustesEntrada('{"volumen":-1}').volumen).toBe(0);
    expect(leerAjustesEntrada('{"volumen":"x"}').volumen).toBe(0.5);
  });
});
