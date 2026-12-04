import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const aca = dirname(fileURLToPath(import.meta.url));
/** Las muestras de piano son las mismas del Pixel: se leen de ahí, sin copiarlas al repo dos veces. */
const MUESTRAS = resolve(aca, "../app/src/main/assets/piano");

/** Sirve /piano/*.pcm en desarrollo y las copia a dist/piano al armar la versión final. */
function muestrasDePiano(): Plugin {
  let salida = resolve(aca, "dist");
  return {
    name: "muestras-de-piano",
    configResolved(config) {
      salida = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /\/piano\/([\w.-]+)$/.exec((req.url ?? "").split("?")[0]!);
        const archivo = m ? join(MUESTRAS, m[1]!) : null;
        if (!archivo || !existsSync(archivo)) return next();
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader("Content-Length", statSync(archivo).size);
        createReadStream(archivo).pipe(res);
      });
    },
    configurePreviewServer(server) {
      // En `vite preview` ya están en dist/piano.
      void server;
    },
    writeBundle() {
      const destino = join(salida, "piano");
      mkdirSync(destino, { recursive: true });
      for (const nombre of readdirSync(MUESTRAS)) copyFileSync(join(MUESTRAS, nombre), join(destino, nombre));
    },
  };
}

/** Lista todos los archivos de una carpeta (con la ruta relativa a ella, con barras normales). */
function archivosDe(carpeta: string, base = carpeta): string[] {
  return readdirSync(carpeta).flatMap((nombre) => {
    const ruta = join(carpeta, nombre);
    return statSync(ruta).isDirectory() ? archivosDe(ruta, base) : [relative(base, ruta).split("\\").join("/")];
  });
}

/** Escribe dist/sw.js a partir de src/sw-plantilla.js, con la lista de archivos de esta versión y un número de versión. */
function serviceWorker(): Plugin {
  let salida = resolve(aca, "dist");
  return {
    name: "service-worker",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      salida = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const todos = archivosDe(salida).filter((f) => f !== "sw.js");
      const muestras = todos.filter((f) => f.startsWith("piano/") && f.endsWith(".pcm")).sort();
      const app = todos.filter((f) => !muestras.includes(f)).sort();
      // La versión cambia solo si cambia algo de la app (las muestras no cuentan: tienen su propia caché).
      const hash = createHash("sha1");
      for (const f of app) hash.update(f).update(readFileSync(join(salida, f)));
      const version = hash.digest("hex").slice(0, 12);
      const lista = (xs: string[]) => JSON.stringify(xs.map((f) => `./${f}`));
      const codigo = readFileSync(resolve(aca, "src/sw-plantilla.js"), "utf8")
        .replace("__VERSION__", version)
        .replace("__ARCHIVOS__", lista(app))
        .replace("__MUESTRAS__", lista(muestras));
      writeFileSync(join(salida, "sw.js"), codigo);
    },
  };
}

// base "./" para que ande bajo cualquier subcarpeta (GitHub Pages publica en /nombre-del-repo/).
// server.fs.allow: los ejemplos están en ../docs/ejemplos, fuera de web/.
export default defineConfig({
  base: "./",
  plugins: [muestrasDePiano(), serviceWorker()],
  server: { fs: { allow: [".."] } },
});
