/**
 * Zona de los avisos (notice.ts, alerts.ts y los toasts de la campana).
 *
 * 23-nov (decisión de producto): los avisos viven a la DERECHA, dentro del
 * hueco de la columna de actividad (#right-cards-host), nunca sobre el chat ni
 * el compositor. Con el navegador integrado abierto esa columna queda a la
 * izquierda de la página nativa (la WebView taparía cualquier aviso puesto
 * encima), así que la zona se mide en vivo en vez de calcularse con CSS: los
 * avisos son `position:fixed` y `--rc-width` solo existe dentro de `.central`.
 *
 * Publica en :root `--da-dock-right` (distancia al borde derecho de la ventana)
 * y `--da-dock-w` (ancho disponible). Si la columna no se ve (otra vista), las
 * quita y valen los valores por defecto de stylesheet.ts.
 */
export function installDockZone(host: HTMLElement): () => void {
  const root = document.documentElement;
  let frame = 0;
  const sync = (): void => {
    frame = 0;
    const rect = host.getBoundingClientRect();
    const visible = rect.width > 0 && rect.height > 0 && getComputedStyle(host).display !== 'none';
    // Solo se escribe si cambia: :root también se observa (por --browser-w) y
    // reescribir el mismo valor volvería a disparar el observador.
    const put = (name: string, value: string | null): void => {
      if ((root.style.getPropertyValue(name) || null) === value) return;
      if (value === null) root.style.removeProperty(name);
      else root.style.setProperty(name, value);
    };
    if (!visible) {
      put('--da-dock-right', null);
      put('--da-dock-w', null);
      return;
    }
    put('--da-dock-right', `${Math.max(8, Math.round(window.innerWidth - rect.right + 8))}px`);
    put('--da-dock-w', `${Math.max(160, Math.round(rect.width - 16))}px`);
  };
  const schedule = (): void => {
    if (!frame) frame = window.requestAnimationFrame(sync);
  };
  // Cambia de tamaño con el ancho del chat; cambia de sitio (sin cambiar de
  // tamaño) al abrir/cerrar el navegador o al plegar paneles: por eso se miran
  // también los atributos del shell y el estilo de :root (--browser-w).
  const resize = new ResizeObserver(schedule);
  resize.observe(host);
  const mutations = new MutationObserver(schedule);
  mutations.observe(host, { attributes: true });
  mutations.observe(root, { attributes: true, attributeFilter: ['style', 'data-layout', 'data-bp', 'data-view'] });
  const shell = host.closest('.app-shell') ?? document.querySelector('.app-shell');
  if (shell) mutations.observe(shell, { attributes: true, subtree: false });
  window.addEventListener('resize', schedule);
  sync();
  return () => {
    resize.disconnect();
    mutations.disconnect();
    window.removeEventListener('resize', schedule);
    if (frame) window.cancelAnimationFrame(frame);
  };
}
