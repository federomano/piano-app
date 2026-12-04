/*
 * Service worker de la app (PIA-94). Lo genera vite.config.ts al armar la versión final: en las tres primeras
 * constantes de abajo pone la versión, la lista de archivos de la app y la de muestras de piano. No se importa desde el código de la app.
 *
 * - La app se guarda en una caché con el nombre de la versión; al salir una versión nueva se instala aparte y espera a que
 *   el usuario toque «Actualizar» (mensaje "saltar").
 * - Las muestras de piano (23 MB) no cambian entre versiones: tienen su propia caché y no se vuelven a bajar.
 */
const VERSION = "__VERSION__";
const ARCHIVOS = __ARCHIVOS__;
const MUESTRAS = __MUESTRAS__;
const CACHE_APP = "app-" + VERSION;
const CACHE_MUESTRAS = "muestras-v1";

self.addEventListener("install", (evento) => {
  evento.waitUntil(
    (async () => {
      // Se conserva solo la versión anterior (por si una página abierta todavía la está usando); las más viejas se borran.
      const viejas = (await caches.keys()).filter((n) => n.startsWith("app-") && n !== CACHE_APP);
      for (const nombre of viejas.slice(0, -1)) await caches.delete(nombre);
      const app = await caches.open(CACHE_APP);
      await app.addAll(ARCHIVOS.map((a) => new Request(a, { cache: "reload" })));
      // El sonido se baja de a poco y, si alguna muestra falla, no se cancela la instalación: se pide al usarla.
      const muestras = await caches.open(CACHE_MUESTRAS);
      for (let i = 0; i < MUESTRAS.length; i += 6) {
        await Promise.all(
          MUESTRAS.slice(i, i + 6).map(async (m) => {
            if (await muestras.match(m)) return;
            try {
              await muestras.add(new Request(m, { cache: "reload" }));
            } catch (e) {
              /* sin red: queda para después */
            }
          }),
        );
      }
    })(),
  );
});

self.addEventListener("activate", (evento) => {
  evento.waitUntil(
    (async () => {
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (evento) => {
  if (evento.data === "saltar") self.skipWaiting();
});

// Primero lo de la versión actual; si no está (una página vieja que sigue abierta), lo que haya en la versión anterior.
// ignoreVary: algunos servidores mandan «Vary: Origin» y entonces el navegador no reconoce como igual un pedido de módulo.
async function buscar(pedido, opciones) {
  opciones = { ...opciones, ignoreVary: true };
  const actual = await caches.open(CACHE_APP);
  return (await actual.match(pedido, opciones)) || (await caches.match(pedido, opciones));
}

self.addEventListener("fetch", (evento) => {
  const pedido = evento.request;
  if (pedido.method !== "GET") return;
  const url = new URL(pedido.url);
  if (url.origin !== self.location.origin) return;
  evento.respondWith(
    (async () => {
      // Abrir la app (cualquier dirección dentro de ella): siempre la página principal guardada.
      if (pedido.mode === "navigate") {
        const portada = await buscar(new URL("./index.html", self.registration.scope).href);
        if (portada) return portada;
      }
      const guardado = await buscar(pedido, { ignoreSearch: true });
      if (guardado) return guardado;
      try {
        return await fetch(pedido);
      } catch (e) {
        if (pedido.mode === "navigate") {
          const portada = await buscar(new URL("./index.html", self.registration.scope).href);
          if (portada) return portada;
        }
        throw e;
      }
    })(),
  );
});
