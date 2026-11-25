/**
 * Modo Student — ajustes de la persona (D2 de la maqueta v2, 23-nov-2026).
 *
 * Vive en localStorage (`devagents.student.v1`), igual que los permisos y los
 * hooks: la cabina no tiene un almacén de ajustes del motor para esto y el
 * modo es una preferencia de interfaz. Desactivar el modo NO borra los
 * estudios: viven en `.student/` dentro de la carpeta del proyecto (D10).
 */
import { parseRouteGen, ROUTE_GEN_DEFAULT, type RouteGen } from './student_prefetch';

export type StudentFunction = 'learning' | 'empresa';
export type TutorModels = 'free-local' | 'hybrid' | 'paid-first';
export type StudentTheme = 'cabin' | 'papel';
export type ResearchPolicy = 'ask' | 'always' | 'never';
export type Gamification = 'show' | 'hide';

export interface StudentSettings {
  enabled: boolean;
  fn: StudentFunction;
  tutorModels: TutorModels;
  theme: StudentTheme;
  research: ResearchPolicy;
  gamification: Gamification;
  /**
   * 23-nov (prueba del usuario): el tema solo cuenta si la persona lo ELIGIÓ.
   * La versión anterior guardaba el objeto entero con `theme:'papel'` por
   * defecto, así que el cambio de defecto no llegaba a quien ya había activado
   * el modo. Sin esta marca, el tema vuelve a «Como la cabina».
   */
  themeExplicit: boolean;
  /**
   * Modelo del tutor elegido por la persona («proveedor/modelo»); '' =
   * automático (el router, gratuitos y locales primero). Si el elegido falla,
   * el motor sigue con el router y la pantalla dice cuál respondió.
   */
  tutorModel: string;
  /**
   * Orden 7 (24-nov): hasta 5 modelos («proveedor/modelo») en orden, elegidos
   * en Configuración › Modo Student. Generar contenido y el tutor usan el
   * mismo: el elegido en pantalla primero y después estos; si uno falla, el
   * motor pasa al siguiente y luego al automático.
   */
  modelChain: string[];
  /**
   * Prueba del usuario 24-nov: cómo prepara el modelo la ruta. «Una por una»
   * por defecto (no se sabe si el modelo es gratuito); «Ir adelantando» y
   * «Toda la ruta» trabajan en segundo plano (student_prefetch.ts).
   */
  routeGen: RouteGen;
}

/** Tope de la lista de modelos de Student (el motor tampoco lee más). */
export const STUDENT_MODEL_CHAIN_MAX = 5;
const MODEL_ID_RE = /^[^\s/]{1,80}\/[^\s]{1,200}$/;

/** Lista de modelos válida: ids bien formados, sin repetidos, como mucho 5. */
export function parseModelChain(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const id of v) {
    if (typeof id === 'string' && MODEL_ID_RE.test(id) && !out.includes(id)) out.push(id);
    if (out.length >= STUDENT_MODEL_CHAIN_MAX) break;
  }
  return out;
}

/**
 * Orden en que se prueban los modelos: el elegido en pantalla y después la
 * lista de Configuración. '' (Automático) = ninguno: elige el router.
 */
export function studentModelOrder(selected: string, chain: readonly string[]): string[] {
  if (!selected) return [];
  return parseModelChain([selected, ...chain]);
}

export const STUDENT_SETTINGS_KEY = 'devagents.student.v1';
export const STUDENT_SETTINGS_EVENT = 'devagents:student-settings';

export const STUDENT_DEFAULTS: StudentSettings = {
  enabled: false,
  fn: 'learning',
  tutorModels: 'free-local',
  // S9 (23-nov): por defecto la apariencia de la cabina; Papel solo si el
  // usuario lo elige (entrar en Student no debe cambiar todo el aspecto).
  theme: 'cabin',
  research: 'ask',
  gamification: 'show',
  themeExplicit: false,
  tutorModel: '',
  modelChain: [],
  routeGen: ROUTE_GEN_DEFAULT,
};

const FUNCTIONS: ReadonlySet<string> = new Set(['learning', 'empresa']);
const MODELS: ReadonlySet<string> = new Set(['free-local', 'hybrid', 'paid-first']);
const THEMES: ReadonlySet<string> = new Set(['cabin', 'papel']);
const RESEARCH: ReadonlySet<string> = new Set(['ask', 'always', 'never']);
const GAMIFICATION: ReadonlySet<string> = new Set(['show', 'hide']);

/** Parsea lo guardado; cualquier campo inválido cae a su valor por defecto. */
export function parseStudentSettings(raw: string | null): StudentSettings {
  if (!raw) return { ...STUDENT_DEFAULTS };
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return { ...STUDENT_DEFAULTS };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ...STUDENT_DEFAULTS };
  const o = obj as Record<string, unknown>;
  const pick = <T extends string>(v: unknown, set: ReadonlySet<string>, d: T): T =>
    typeof v === 'string' && set.has(v) ? (v as T) : d;
  return {
    enabled: typeof o.enabled === 'boolean' ? o.enabled : STUDENT_DEFAULTS.enabled,
    fn: pick(o.fn, FUNCTIONS, STUDENT_DEFAULTS.fn),
    tutorModels: pick(o.tutorModels, MODELS, STUDENT_DEFAULTS.tutorModels),
    // Solo un tema ELEGIDO cuenta (ver themeExplicit).
    theme: o.themeExplicit === true ? pick(o.theme, THEMES, STUDENT_DEFAULTS.theme) : STUDENT_DEFAULTS.theme,
    research: pick(o.research, RESEARCH, STUDENT_DEFAULTS.research),
    gamification: pick(o.gamification, GAMIFICATION, STUDENT_DEFAULTS.gamification),
    themeExplicit: o.themeExplicit === true,
    tutorModel: typeof o.tutorModel === 'string' && MODEL_ID_RE.test(o.tutorModel) ? o.tutorModel : '',
    modelChain: parseModelChain(o.modelChain),
    routeGen: parseRouteGen(o.routeGen),
  };
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadStudentSettings(storage?: Pick<Storage, 'getItem'> | null): StudentSettings {
  const s = storage === undefined ? defaultStorage() : storage;
  try {
    return parseStudentSettings(s?.getItem(STUDENT_SETTINGS_KEY) ?? null);
  } catch {
    return { ...STUDENT_DEFAULTS };
  }
}

/** Guarda y avisa a la cabina (botón Student, tema Papel) sin recargar. */
export function saveStudentSettings(
  patch: Partial<StudentSettings>,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
): StudentSettings {
  const s = storage === undefined ? defaultStorage() : storage;
  const next = { ...loadStudentSettings(s), ...patch };
  // Cambiar el tema a mano lo marca como elegido.
  if (patch.theme !== undefined) next.themeExplicit = true;
  try {
    s?.setItem(STUDENT_SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // Cuota o modo privado: la sesión actual conserva el cambio en memoria
    // vía el evento; el próximo arranque vuelve al valor guardado.
  }
  try {
    window.dispatchEvent(new CustomEvent<StudentSettings>(STUDENT_SETTINGS_EVENT, { detail: next }));
  } catch {
    // Sin DOM (tests): el llamador ya tiene `next`.
  }
  return next;
}

export function studentEnabled(storage?: Pick<Storage, 'getItem'> | null): boolean {
  return loadStudentSettings(storage).enabled;
}
