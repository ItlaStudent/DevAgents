/**
 * Orden 5 de la prueba del usuario (24-nov): «Open Design» de la barra de estado
 * pasa a «Componentes». Al pulsarlo, una ventanita ahí mismo con los
 * componentes compatibles: con círculo verde los instalados, en gris los que
 * no. La detección es la de `components.probe` (solo lectura, E-381), la misma
 * que Configuración › Componentes; aquí no hay una segunda sonda.
 */
import { escapeAttribute, escapeText as esc } from '../design/html';
import { componentStateLabel, type ComponentStatus } from './component_state';

/** Piezas reales de la cabina (las «sin implementar» no se listan). */
export const STATUS_COMPONENT_IDS = ['ollama', 'wsl', 'docker', 'opendesign'] as const;

/** Instalado = se puede usar o arrancar; cualquier otro estado, gris. */
export function componentInstalled(state: string | null | undefined): boolean {
  return state === 'running' || state === 'installed-stopped';
}

export interface StatusComponentRow {
  id: string;
  name: string;
  installed: boolean;
  label: string;
  detail: string;
}

/** Filas de la ventanita, en un orden fijo; lo que la sonda no devuelve no se inventa. */
export function statusComponentRows(components: Array<ComponentStatus & { detail?: string }>): StatusComponentRow[] {
  const byId = new Map(components.map((c) => [c.id, c]));
  const rows: StatusComponentRow[] = [];
  for (const id of STATUS_COMPONENT_IDS) {
    const c = byId.get(id);
    if (!c) continue;
    rows.push({ id, name: c.name, installed: componentInstalled(c.state), label: componentStateLabel(c.state), detail: c.detail ?? '' });
  }
  return rows;
}

export function statusComponentsHtml(rows: StatusComponentRow[]): string {
  const items = rows
    .map((r) => `<li class="cpop__row${r.installed ? ' is-installed' : ''}" data-comp="${escapeAttribute(r.id)}" title="${escapeAttribute(r.detail)}">
        <span class="cpop__dot" aria-hidden="true"></span>
        <span class="cpop__name">${esc(r.name)}</span>
        <span class="cpop__state">${esc(r.label)}</span>
        ${r.id === 'opendesign' && r.installed ? '<button class="btn btn--sm" type="button" data-cpop-open-design>Abrir</button>' : ''}
      </li>`)
    .join('');
  return `<div class="cpop__head">Componentes</div>
    <ul class="cpop__list" aria-label="Componentes compatibles">${items || '<li class="cpop__row">La sonda no devolvió componentes.</li>'}</ul>
    <div class="cpop__foot"><button class="btn btn--sm" type="button" data-cpop-settings>Configuración › Componentes</button></div>`;
}

export interface StatusComponentsDeps {
  probe: () => Promise<{ components?: Array<ComponentStatus & { detail?: string }> }>;
  openSettings: () => void;
  launchOpenDesign: () => Promise<void>;
}

/**
 * Engancha el botón de la barra de estado: abre/cierra la ventanita, sondea
 * cada vez que se abre (cargando → resultado o error con motivo) y la cierra
 * con Esc o al pulsar fuera.
 */
export function attachStatusComponents(button: HTMLElement, deps: StatusComponentsDeps): void {
  let pop: HTMLElement | null = null;
  const close = () => {
    pop?.remove();
    pop = null;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const onOutside = (e: MouseEvent) => {
    if (pop && !pop.contains(e.target as Node) && !button.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      button.focus();
    }
  };
  const place = () => {
    if (!pop) return;
    const r = button.getBoundingClientRect();
    pop.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
    pop.style.bottom = `${Math.max(8, window.innerHeight - r.top + 6)}px`;
  };
  const open = () => {
    pop = document.createElement('div');
    pop.className = 'cpop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Componentes');
    pop.innerHTML = '<div class="cpop__head">Componentes</div><p class="cpop__msg" role="status">Comprobando los componentes del equipo…</p>';
    document.body.appendChild(pop);
    place();
    button.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    const mine = pop;
    deps.probe().then((res) => {
      if (pop !== mine) return;
      mine.innerHTML = statusComponentsHtml(statusComponentRows(res?.components ?? []));
      mine.querySelector('[data-cpop-settings]')?.addEventListener('click', () => {
        close();
        deps.openSettings();
      });
      mine.querySelector('[data-cpop-open-design]')?.addEventListener('click', () => {
        close();
        void deps.launchOpenDesign();
      });
      place();
    }).catch((e) => {
      if (pop !== mine) return;
      mine.innerHTML = `<div class="cpop__head">Componentes</div><p class="cpop__msg" role="alert">No se pudieron comprobar: ${esc(e instanceof Error ? e.message : String(e))}</p>
        <div class="cpop__foot"><button class="btn btn--sm" type="button" data-cpop-settings>Configuración › Componentes</button></div>`;
      mine.querySelector('[data-cpop-settings]')?.addEventListener('click', () => {
        close();
        deps.openSettings();
      });
    });
  };
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  button.addEventListener('click', () => (pop ? close() : open()));
}
