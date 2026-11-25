/**
 * F2 (D4, maqueta v2 pág. 10): estado cerrado de un componente de la cabina.
 *
 * ÚNICA fuente de verdad para traducir el `state` que devuelve
 * `components.probe` a etiqueta y aspecto. La correspondencia es TOTAL y
 * deliberadamente conservadora: cualquier estado desconocido, ausente o de
 * error se presenta como «No instalado» — NUNCA como instalado. Es la regla
 * del encargo: «un componente no instalado no se presenta como instalado» y
 * «una función que necesita un componente ausente muestra la misma
 * advertencia desde cualquier modo».
 */

export type ComponentState =
  | 'running'
  | 'installed-stopped'
  | 'not-installed'
  | 'not-implemented'
  | 'error'
  | (string & {});

export const COMPONENT_STATE_LABELS: Record<string, string> = {
  running: 'En marcha',
  'installed-stopped': 'Instalado · parado',
  'not-installed': 'No instalado',
  'not-implemented': 'Sin implementar',
  error: 'Error de sonda',
};

export function componentStateLabel(state: string | null | undefined): string {
  if (!state) return 'No instalado';
  return COMPONENT_STATE_LABELS[state] ?? 'No instalado';
}

/** Clase de pildora: solo los estados realmente utilizables llevan color. */
export function componentPillClass(state: string | null | undefined): string {
  switch (state) {
    case 'running':
      return 'pill--online';
    case 'installed-stopped':
      return 'pill--warn';
    default:
      return '';
  }
}

/**
 * ¿El componente puede prestar su función ahora? Solo 'running' (y, para
 * piezas que se arrancan bajo demanda como Open Design, 'installed-stopped'
 * cuenta como disponible porque la cabina las arranca). Cualquier otro
 * estado — incluido uno desconocido — devuelve false.
 */
export function componentUsable(state: string | null | undefined): boolean {
  return state === 'running' || state === 'installed-stopped';
}

/** Texto de la advertencia que todo modo muestra al necesitar una pieza ausente. */
export function componentMissingWarning(componentName: string): string {
  return `El componente «${componentName}» no está disponible. Instálalo o verifícalo en Configuración › Componentes.`;
}

/** Piezas que usa el modo Student (maqueta v2, pág. 1). */
export const STUDENT_COMPONENT_IDS = ['ollama', 'opendesign', 'wsl', 'docker'] as const;

/** Texto del estado de carga del panel de Student. */
export const STUDENT_COMPONENTS_LOADING_TEXT = 'Sondeando componentes…';

/** Texto cuando la sonda supera el tope de 15 s y no hay resultado ni error. */
export const STUDENT_COMPONENTS_TIMEOUT_TEXT = 'La sonda no respondió en 15 s.';

/** Fila mínima de la sonda suficiente para pintar una píldora. */
export interface ComponentStatus {
  id: string;
  name: string;
  state: string;
}

/**
 * Estado visible del panel «Lo que Student usa de Componentes». La vista tiene
 * TRES estados: cargando (lo pinta la interfaz con
 * STUDENT_COMPONENTS_LOADING_TEXT antes de llamar), resultado y error. Una
 * sonda sin datos o sin las piezas de Student es un ERROR visible con motivo,
 * nunca un «Sondeando…» eterno ni una lista vacía que parezca correcta.
 */
export type StudentComponentsView =
  | { kind: 'ready'; components: ComponentStatus[] }
  | { kind: 'error'; reason: string };

export function studentComponentsView(
  response: { components?: ComponentStatus[] } | null | undefined,
): StudentComponentsView {
  const wanted = new Set<string>(STUDENT_COMPONENT_IDS);
  const components = (response?.components ?? []).filter((c) => wanted.has(c.id));
  if (!components.length)
    return { kind: 'error', reason: 'La sonda no devolvió datos de los componentes.' };
  return { kind: 'ready', components };
}
