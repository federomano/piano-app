import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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

// base "./" para que ande bajo cualquier subcarpeta (GitHub Pages publica en /nombre-del-repo/).
// server.fs.allow: los ejemplos están en ../docs/ejemplos, fuera de web/.
export default defineConfig({
  base: "./",
  plugins: [muestrasDePiano()],
  server: { fs: { allow: [".."] } },
});
