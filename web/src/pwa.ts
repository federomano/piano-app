/*
 * Instalación y modo sin internet (PIA-94): registra el service worker que guarda la app y el sonido en el dispositivo, y
 * avisa cuando hay una versión nueva para actualizar con un toque.
 */
export function registrarServiceWorker(alHaberVersionNueva: (aplicar: () => void) => void): void {
  // Solo en la app publicada: en desarrollo un service worker estorba.
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  const habiaControlador = navigator.serviceWorker.controller !== null;
  let recargando = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    // La primera instalación también cambia de controlador, pero ahí no hay nada que recargar.
    if (!habiaControlador || recargando) return;
    recargando = true;
    location.reload();
  });

  const registrar = async (): Promise<void> => {
    const registro = await navigator.serviceWorker.register("./sw.js");
    const avisar = (nuevo: ServiceWorker): void => alHaberVersionNueva(() => nuevo.postMessage("saltar"));
    if (registro.waiting && navigator.serviceWorker.controller) avisar(registro.waiting);
    registro.addEventListener("updatefound", () => {
      const nuevo = registro.installing;
      nuevo?.addEventListener("statechange", () => {
        if (nuevo.state === "installed" && navigator.serviceWorker.controller) avisar(nuevo);
      });
    });
    // Al volver a la app (por ejemplo desde otra pestaña o el ícono) se busca si hay una versión nueva.
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) registro.update().catch(() => undefined);
    });
  };
  if (document.readyState === "complete") void registrar().catch(() => undefined);
  else window.addEventListener("load", () => void registrar().catch(() => undefined));
}
