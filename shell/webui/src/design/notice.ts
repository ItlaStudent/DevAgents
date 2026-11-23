/**
 * Avisos transitorios (toasts).
 *
 * La cabina no tenía forma de decirle nada al usuario fuera de un panel: una
 * acción que termina bien no dejaba rastro, y una que fallaba solo se veía si
 * el panel afectado la pintaba. Esto cubre el hueco con lo mínimo.
 *
 * Sin hoja de estilos aparte a propósito: los estilos van en línea y salen de
 * los tokens del tema, así que un tema nuevo no obliga a tocar este archivo y
 * no hay CSS que se quede huérfano si el módulo deja de usarse.
 */

export type NoticeKind = 'info' | 'ok' | 'error';

const CONTAINER_ID = 'beats-notices';
/** Cuántos avisos se ven a la vez. Por encima, se retira el más antiguo. */
const MAX_VISIBLE = 3;

interface NoticeEntry {
  card: HTMLElement;
  message: string;
  count: number;
  timer: number | null;
  closed: boolean;
  dismiss: () => void;
}

/** U6 (22-nov): el mismo aviso (tipo+texto) no se apila: suma una cuenta ×N
 *  y reinicia su cuenta atrás. La clave lleva el tipo para que un «error» y
 *  un «info» con el mismo texto sigan siendo dos avisos distintos. */
const entries = new Map<string, NoticeEntry>();

function noticeKey(kind: NoticeKind, message: string): string {
  return kind + '' + message;
}

function paintCount(entry: NoticeEntry): void {
  entry.card.textContent = '';
  entry.card.appendChild(document.createTextNode(entry.message));
  if (entry.count > 1) {
    const badge = document.createElement('span');
    badge.textContent = ` ×${entry.count}`;
    badge.style.cssText = 'margin-left:8px;opacity:.6;font-weight:700;white-space:nowrap';
    entry.card.appendChild(badge);
  }
}

function armTimer(entry: NoticeEntry, durationMs: number): void {
  if (entry.timer !== null) window.clearTimeout(entry.timer);
  entry.timer = durationMs > 0 ? window.setTimeout(entry.dismiss, durationMs) : null;
}

function container(): HTMLElement {
  let el = document.getElementById(CONTAINER_ID);
  if (el) return el;
  el = document.createElement('div');
  el.id = CONTAINER_ID;
  el.setAttribute('role', 'status');
  // aria-live polite: se anuncia sin interrumpir lo que el usuario esté
  // haciendo. assertive robaría el foco del lector de pantalla en cada aviso.
  el.setAttribute('aria-live', 'polite');
  el.style.cssText = [
    'position:fixed',
    // 23-nov: a la derecha, dentro del hueco de la columna de actividad (y a la
    // izquierda del navegador integrado si está abierto) — nunca sobre el chat
    // ni el compositor. dock_zone.ts mide --da-dock-right y --da-dock-w.
    'right:var(--da-dock-right, calc(var(--browser-w, 0px) + 16px))',
    'bottom:112px', // por encima de la barra de estado, los puntos de alerta y los toasts de la campana
    'z-index:9000',
    'display:flex',
    'flex-direction:column',
    'gap:8px',
    'align-items:flex-end',
    'width:min(var(--da-dock-w, 300px), 44vw)',
    'pointer-events:none',
  ].join(';');
  document.body.appendChild(el);
  return el;
}

function accentFor(kind: NoticeKind): string {
  if (kind === 'ok') return 'var(--success, var(--accent))';
  if (kind === 'error') return 'var(--danger)';
  return 'var(--accent)';
}

/**
 * Muestra un aviso. Devuelve una función para retirarlo antes de tiempo.
 *
 * `durationMs = 0` lo deja fijo hasta que se llame a esa función: es lo que
 * hace falta cuando el aviso acompaña a una operación en curso.
 */
export function notice(message: string, kind: NoticeKind = 'info', durationMs = 4000): () => void {
  const host = container();
  const key = noticeKey(kind, message);

  // U6: mismo tipo+texto ya visible → no nace otro aviso; se cuenta y se
  // reinicia el tiempo (un error que se repite no se apila ni se queda
  // caducado por la primera emisión).
  const prev = entries.get(key);
  if (prev && !prev.closed && prev.card.isConnected) {
    prev.count += 1;
    paintCount(prev);
    armTimer(prev, durationMs);
    return prev.dismiss;
  }

  const card = document.createElement('div');
  card.style.cssText = [
    'pointer-events:auto',
    'max-width:100%',
    'padding:10px 14px',
    'border-radius:8px',
    'border:1px solid var(--border)',
    'border-left:3px solid ' + accentFor(kind),
    'background:var(--bg-elevated, var(--bg-panel))',
    'color:var(--text)',
    'font-size:12px',
    'line-height:1.45',
    'box-shadow:0 6px 20px rgba(0,0,0,.35)',
    'opacity:0',
    'transform:translateY(6px)',
    'transition:opacity .15s ease, transform .15s ease',
    'white-space:pre-wrap',
    'word-break:break-word',
  ].join(';');
  // textContent, nunca innerHTML: el mensaje puede llevar una ruta del sistema
  // de archivos o el texto de un error del motor, y ninguno de los dos está
  // saneado. El contador ×N lo pinta paintCount sobre este mismo texto.
  card.textContent = message;

  const entry: NoticeEntry = { card, message, count: 1, timer: null, closed: false, dismiss: () => {} };
  entries.set(key, entry);
  entry.dismiss = () => {
    if (entry.closed) return;
    entry.closed = true;
    card.style.opacity = '0';
    card.style.transform = 'translateY(6px)';
    window.setTimeout(() => {
      card.remove();
      // Solo se borra el registro si sigue siendo esta misma entrada: una
      // repetición posterior pudo haber creado ya la suya.
      if (entries.get(key) === entry) entries.delete(key);
    }, 180);
  };

  host.appendChild(card);
  while (host.childElementCount > MAX_VISIBLE) {
    const oldest = host.firstElementChild;
    if (!oldest) break;
    oldest.remove();
    for (const [k, e] of entries) if (e.card === oldest) entries.delete(k);
  }

  // Un fotograma antes de animar, para que la transición tenga desde dónde
  // salir; sin esto el elemento nace ya en su estado final y no hay animación.
  requestAnimationFrame(() => {
    card.style.opacity = '1';
    card.style.transform = 'translateY(0)';
  });

  armTimer(entry, durationMs);
  return entry.dismiss;
}
