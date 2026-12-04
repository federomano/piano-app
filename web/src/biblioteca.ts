/*
 * Biblioteca local y respaldo (PIA-94). Las partituras que abrís quedan guardadas en este dispositivo (IndexedDB) y se
 * pueden exportar, junto con los ajustes, a un archivo para pasarlas a otro dispositivo.
 */
import { type Ajustes, parseAjustes } from "./ajustes";

export interface Partitura {
  /** Nombre que se ve en la lista (el del archivo, sin ".json"); no se repite. */
  nombre: string;
  /** El archivo tal cual, en texto. */
  texto: string;
  /** Cuándo se guardó (milisegundos). */
  fecha: number;
}

/** Dónde se guardan (IndexedDB en el navegador; en las pruebas, en memoria). */
export interface Almacen {
  todas(): Promise<Partitura[]>;
  guardar(p: Partitura): Promise<void>;
  borrar(nombre: string): Promise<void>;
}

/** "Mi pieza.json" → "Mi pieza". */
export function nombreDeArchivo(archivo: string): string {
  const sinRuta = archivo.split(/[\\/]/).pop() ?? archivo;
  const limpio = sinRuta.replace(/\.json$/i, "").trim();
  return limpio === "" ? "Sin nombre" : limpio;
}

/** Bytes de un archivo a texto: UTF-8, sin la marca de orden de bytes. */
export function textoDeBytes(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
}

/** Guarda una partitura abierta. Si ya había una con ese nombre se reemplaza (la versión nueva del profesor pisa la vieja). */
export async function guardarAbierta(almacen: Almacen, nombre: string, texto: string, ahora = Date.now()): Promise<Partitura> {
  const p = { nombre, texto, fecha: ahora };
  await almacen.guardar(p);
  return p;
}

/** La biblioteca, de la más nueva a la más vieja. */
export async function listar(almacen: Almacen): Promise<Partitura[]> {
  return (await almacen.todas()).sort((a, b) => b.fecha - a.fecha || a.nombre.localeCompare(b.nombre, "es"));
}

// --- Respaldo ---

export const FORMATO_RESPALDO = "piano-respaldo";

export interface Respaldo {
  formato: typeof FORMATO_RESPALDO;
  version: 1;
  fecha: string;
  ajustes: Ajustes;
  partituras: Partitura[];
}

export function crearRespaldo(ajustes: Readonly<Ajustes>, partituras: readonly Partitura[], ahora = new Date()): Respaldo {
  return { formato: FORMATO_RESPALDO, version: 1, fecha: ahora.toISOString(), ajustes: { ...ajustes }, partituras: partituras.map((p) => ({ ...p })) };
}

/** Nombre del archivo del respaldo, por ejemplo `piano-respaldo-2026-12-04.json`. */
export function nombreDeRespaldo(ahora = new Date()): string {
  const dos = (n: number) => String(n).padStart(2, "0");
  return `piano-respaldo-${ahora.getFullYear()}-${dos(ahora.getMonth() + 1)}-${dos(ahora.getDate())}.json`;
}

export type LecturaRespaldo = { ok: true; ajustes: Ajustes; partituras: Partitura[] } | { ok: false; aviso: string };

/** Lee un archivo de respaldo; si no es uno, dice por qué en castellano. */
export function leerRespaldo(texto: string): LecturaRespaldo {
  let raw: unknown;
  try {
    raw = JSON.parse(texto);
  } catch {
    return { ok: false, aviso: "El archivo no es un JSON válido." };
  }
  if (typeof raw !== "object" || raw === null || (raw as Record<string, unknown>).formato !== FORMATO_RESPALDO) {
    return { ok: false, aviso: "Este archivo no es un respaldo de la app. Para abrir una partitura usá «Abrir archivo…»." };
  }
  const o = raw as Record<string, unknown>;
  if (o.version !== 1) return { ok: false, aviso: "Este respaldo es de una versión más nueva de la app. Actualizá la app y probá de nuevo." };
  if (!Array.isArray(o.partituras)) return { ok: false, aviso: "El respaldo no tiene la lista de partituras." };
  const partituras: Partitura[] = [];
  for (const item of o.partituras) {
    if (typeof item !== "object" || item === null) continue;
    const i = item as Record<string, unknown>;
    if (typeof i.nombre !== "string" || typeof i.texto !== "string" || i.nombre.trim() === "") continue;
    partituras.push({ nombre: i.nombre, texto: i.texto, fecha: typeof i.fecha === "number" ? i.fecha : 0 });
  }
  return { ok: true, ajustes: parseAjustes(JSON.stringify(o.ajustes ?? {})), partituras };
}

/**
 * Pasa las partituras de un respaldo a la biblioteca sin perder nada: si ya hay una con el mismo nombre y el mismo
 * contenido no hace falta; si el nombre es igual pero el contenido distinto, entra con " (2)", " (3)"...
 * Devuelve cuántas entraron.
 */
export async function importarPartituras(almacen: Almacen, nuevas: readonly Partitura[]): Promise<number> {
  const existentes = await almacen.todas();
  const porNombre = new Map(existentes.map((p) => [p.nombre, p]));
  let entraron = 0;
  for (const n of nuevas) {
    const igual = [...porNombre.values()].some((p) => p.texto === n.texto && (p.nombre === n.nombre || p.nombre.startsWith(`${n.nombre} (`)));
    if (igual) continue;
    let nombre = n.nombre;
    for (let k = 2; porNombre.has(nombre); k++) nombre = `${n.nombre} (${k})`;
    const p = { ...n, nombre };
    await almacen.guardar(p);
    porNombre.set(nombre, p);
    entraron++;
  }
  return entraron;
}

// --- IndexedDB ---

const BASE = "piano";
const TABLA = "partituras";

function pedido<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((ok, mal) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => mal(r.error ?? new Error("IndexedDB falló"));
  });
}

export class AlmacenIndexedDb implements Almacen {
  private base: Promise<IDBDatabase> | null = null;

  private abrir(): Promise<IDBDatabase> {
    this.base ??= new Promise((ok, mal) => {
      const r = indexedDB.open(BASE, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(TABLA, { keyPath: "nombre" });
      r.onsuccess = () => ok(r.result);
      r.onerror = () => mal(r.error ?? new Error("No se pudo abrir la biblioteca"));
    });
    return this.base;
  }

  private async tabla(modo: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.abrir()).transaction(TABLA, modo).objectStore(TABLA);
  }

  async todas(): Promise<Partitura[]> {
    return pedido((await this.tabla("readonly")).getAll() as IDBRequest<Partitura[]>);
  }

  async guardar(p: Partitura): Promise<void> {
    await pedido((await this.tabla("readwrite")).put(p));
  }

  async borrar(nombre: string): Promise<void> {
    await pedido((await this.tabla("readwrite")).delete(nombre));
  }
}

/** En memoria: para las pruebas y para cuando el navegador no deja guardar (modo privado). */
export class AlmacenMemoria implements Almacen {
  private datos = new Map<string, Partitura>();
  async todas(): Promise<Partitura[]> {
    return [...this.datos.values()].map((p) => ({ ...p }));
  }
  async guardar(p: Partitura): Promise<void> {
    this.datos.set(p.nombre, { ...p });
  }
  async borrar(nombre: string): Promise<void> {
    this.datos.delete(nombre);
  }
}
