/**
 * — acciones del editor que solo tienen sentido con un archivo
 * abierto (Ejecutar, Canvas y Diff).
 *
 * El estado NO se guarda: se calcula cada vez a partir de la ruta que el editor
 * tiene abierta en ese instante (`MonacoEditor.filePath`). Un flag aparte
 * («hayArchivo») se habría podido desincronizar al cerrar la última pestaña,
 * al fallar una apertura o al guardar como; la ruta, no.
 *
 * «Ejecutar» además exige que el tipo de archivo tenga runtime
 * (`runnerFor`): un .txt o un .md queda en gris con su propio motivo.
 *
 * Los botones se pintan deshabilitados (`disabled` + `aria-disabled`) y con un
 * tooltip que explica el motivo, para que no parezcan rotos.
 */

import { runnerFor } from '../file_runtime';

export type FileActionId = 'run' | 'canvas' | 'diff';

interface FileActionDef {
  id: FileActionId;
  /** Nombre visible y accesible del botón. */
  label: string;
  /** Texto tras «Abre un archivo para usar …». */
  needs: string;
  /** Tooltip cuando la acción está disponible. */
  hint: string;
  /**
   * Con archivo abierto, ¿la acción aplica a ESTA ruta? Por defecto sí;
   * «run» exige un runtime (`runnerFor`). Devuelve además el tooltip exacto.
   */
  check?: (filePath: string) => { ok: boolean; hint: string };
}

const baseName = (p: string): string => p.split(/[\\/]/).pop() || p;

export const FILE_ACTIONS: readonly FileActionDef[] = [
  {
    id: 'run',
    label: 'Ejecutar',
    needs: 'Ejecutar',
    hint: 'Ejecutar en la terminal integrada',
    check: (filePath) => {
      const name = baseName(filePath);
      if (runnerFor(name) === null) {
        return { ok: false, hint: 'Este tipo de archivo no se ejecuta desde aquí' };
      }
      return { ok: true, hint: `Ejecutar ${name} en la terminal integrada` };
    },
  },
  { id: 'canvas', label: 'Canvas', needs: 'Canvas', hint: 'Canvas: ver el resultado en el navegador integrado' },
  { id: 'diff', label: 'Diff', needs: 'Diff', hint: 'Diff: revisar los cambios de este archivo por bloques (Ctrl+Shift+D)' },
];

/** Tooltip de una acción según haya o no archivo abierto (y si aplica a él). */
export function fileActionTitle(def: FileActionDef, filePath: string): string {
  if (!filePath) return `Abre un archivo para usar ${def.needs}`;
  if (def.check) return def.check(filePath).hint;
  return def.hint;
}

/** ¿La acción está habilitada para esta ruta? (vacía = ninguna). */
export function fileActionEnabled(def: FileActionDef, filePath: string): boolean {
  if (!filePath) return false;
  return def.check ? def.check(filePath).ok : true;
}

/** Marcado inicial: todo en gris hasta que `syncFileActions` diga lo contrario. */
export function fileActionsMarkup(): string {
  return FILE_ACTIONS.map(
    (a) =>
      `<button type="button" class="btn btn--sm editor-act" id="editor-act-${a.id}" data-act="${a.id}" ` +
      `disabled aria-disabled="true" aria-label="${a.label}" title="${fileActionTitle(a, '')}">${a.label}</button>`
  ).join('');
}

/** Los botones de acción que `fileActionsMarkup` pintó dentro de `root`. */
export function fileActionButtons(root: ParentNode): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('.editor-act[data-act]'));
}

/** Pone cada botón en el estado que corresponde a la ruta abierta (vacía = ninguna). */
export function syncFileActions(buttons: readonly HTMLButtonElement[], filePath: string): void {
  for (const btn of buttons) {
    const def = FILE_ACTIONS.find((a) => a.id === btn.dataset.act);
    if (!def) continue;
    const enabled = fileActionEnabled(def, filePath);
    btn.disabled = !enabled;
    btn.setAttribute('aria-disabled', enabled ? 'false' : 'true');
    btn.title = fileActionTitle(def, filePath);
  }
}
