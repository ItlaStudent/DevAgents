import { icons } from '../design/icons';
import { escapeAttribute, escapeText as esc } from '../design/html';
import type { ViewId } from '../layout/layout';

/**
 * 23-nov (decisión de producto, corrige U1): «Personalización» es un botón del
 * pie (encima de Ayuda y Configuración, como en Devin) que abre un recuadro
 * junto a él, igual que la ayuda. Reúne Búsqueda, Conectores MCP, Incidencias y
 * Monitor; elegir uno abre esa vista y cierra el recuadro. Un segundo clic en
 * el mismo botón, Escape o un clic fuera lo cierran.
 */
export const CUSTOMIZE_ITEMS: ReadonlyArray<{ view: ViewId; label: string; hint: string; icon: (s?: number) => string }> = [
  { view: 'search', label: 'Búsqueda', hint: 'Buscar en el proyecto', icon: icons.search },
  { view: 'mcp', label: 'Conectores MCP', hint: 'Servidores MCP y sus herramientas', icon: icons.plug },
  { view: 'issues', label: 'Incidencias', hint: 'Incidencias del proyecto (GitHub, Linear, Jira…)', icon: icons.issues },
  { view: 'monitor', label: 'Monitor', hint: 'Órdenes, consumo y estado del motor', icon: icons.monitor },
];

export class CustomizeMenu {
  private readonly container: HTMLElement;
  private anchor: HTMLElement | null = null;

  constructor(private readonly open: (view: ViewId) => void) {
    this.container = document.createElement('div');
    this.container.id = 'customize-menu';
    this.container.className = 'customize-menu';
    this.container.setAttribute('role', 'menu');
    this.container.setAttribute('aria-label', 'Personalización');
    this.container.hidden = true;
    this.container.innerHTML =
      `<div class="customize-menu__title">Personalización</div>` +
      CUSTOMIZE_ITEMS.map(
        (it) =>
          `<button type="button" class="customize-menu__item" role="menuitem" data-customize-view="${escapeAttribute(it.view)}" title="${escapeAttribute(it.hint)}">` +
          `<span class="customize-menu__ico" aria-hidden="true">${it.icon(15)}</span><span>${esc(it.label)}</span></button>`,
      ).join('');
    this.container.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-customize-view]');
      if (!btn) return;
      this.hide();
      this.open(btn.dataset.customizeView as ViewId);
    });
    document.body.appendChild(this.container);
  }

  private readonly onOutside = (e: MouseEvent): void => {
    const t = e.target as Node | null;
    if (!t || this.container.contains(t) || (this.anchor && this.anchor.contains(t))) return;
    this.hide();
  };

  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      const back = this.anchor;
      this.hide();
      back?.focus();
    }
  };

  public isOpen(): boolean {
    return !this.container.hidden;
  }

  public show(anchor?: HTMLElement | null): void {
    if (this.isOpen() && anchor && anchor === this.anchor) {
      this.hide();
      return;
    }
    this.anchor = anchor ?? null;
    this.container.hidden = false;
    this.anchor?.setAttribute('aria-expanded', 'true');
    this.place();
    document.addEventListener('mousedown', this.onOutside, true);
    document.addEventListener('keydown', this.onKey, true);
    this.container.querySelector<HTMLElement>('.customize-menu__item')?.focus();
  }

  public hide(): void {
    this.container.hidden = true;
    this.anchor?.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', this.onOutside, true);
    document.removeEventListener('keydown', this.onKey, true);
  }

  /** Junto al botón que lo pidió: a su derecha si cabe, alineado por abajo. */
  private place(): void {
    const s = this.container.style;
    const anchor = this.anchor && this.anchor.isConnected ? this.anchor : null;
    const gap = 8;
    const w = this.container.offsetWidth || 240;
    const h = this.container.offsetHeight || 200;
    if (!anchor) {
      s.left = `${gap}px`;
      s.top = `${Math.max(gap, window.innerHeight - h - 40)}px`;
      return;
    }
    const r = anchor.getBoundingClientRect();
    let left = r.right + gap;
    if (left + w > window.innerWidth - gap) left = Math.max(gap, r.left - gap - w);
    const top = Math.max(gap, Math.min(r.bottom - h, window.innerHeight - h - gap));
    s.left = `${Math.round(left)}px`;
    s.top = `${Math.round(top)}px`;
  }
}
