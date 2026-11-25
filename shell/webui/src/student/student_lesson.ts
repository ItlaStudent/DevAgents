/**
 * Modo Student — F4 (D6/D7): lección por pasos como DATOS
 * (`student-lesson/1`), generada por el motor Zig
 * (`da_student_lesson_json`) y validada por esquema DOS veces: el motor
 * valida su salida y la cabina la vuelve a validar antes de pintar.
 * Una lección con JSON inválido NO se muestra (mutación obligatoria).
 *
 * El documento no es un vídeo: la cabina lo anima siempre igual —
 * reproducir, pausar, retroceder, repetir, paso a paso con teclado.
 */

export const LESSON_SCHEMA = 'student-lesson/1';

export const STEP_KINDS = ['intro', 'idea', 'calc', 'case', 'summary'] as const;
export type StepKind = (typeof STEP_KINDS)[number];

export interface LessonNode {
  id: string;
  label: string;
  sub?: string;
}

export interface LessonStep {
  kind: StepKind;
  title: string;
  subtitle?: string;
  /** Texto del paso: admite <code> y saltos de línea; nada de HTML crudo. */
  text: string;
  key?: string;
  nodes?: string[];
  edgeIdx?: number[];
  flow?: number[];
  changes?: Array<[string, string]>;
  question?: { p: string; options: string[]; r: number } | null;
  learn?: number | null;
  source?: { file: string; quote: string; line?: number };
}

export interface StudentLesson {
  schema: typeof LESSON_SCHEMA;
  title: string;
  subtitle?: string;
  minutes?: number;
  source?: { file: string; line?: number; quote?: string };
  nodes: LessonNode[];
  edges: Array<[string, string]>;
  steps: LessonStep[];
  learn: string[];
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isStr(v: unknown): v is string {
  return typeof v === 'string';
}

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Validación de esquema (espejo de `student_lesson.validateLessonJson` en
 * Zig). Devuelve null si el documento es una lección válida; si no, el
 * motivo del rechazo. Estricta con tipos: un "casi válido" no pasa.
 */
export function validateLesson(raw: unknown): string | null {
  if (!isObj(raw)) return 'la lección debe ser un objeto';
  if (raw.schema !== LESSON_SCHEMA) return `schema distinto de ${LESSON_SCHEMA}`;
  if (!isStr(raw.title) || raw.title.length === 0) return 'falta title';
  if (raw.subtitle !== undefined && !isStr(raw.subtitle)) return 'subtitle inválido';
  if (raw.minutes !== undefined && (!isNum(raw.minutes) || raw.minutes <= 0)) return 'minutes inválido';
  if (!Array.isArray(raw.nodes) || !Array.isArray(raw.edges) || !Array.isArray(raw.steps)) {
    return 'faltan nodes/edges/steps';
  }
  if (raw.nodes.length > 24) return 'demasiados nodos';
  if (raw.steps.length === 0) return 'sin pasos';
  if (!Array.isArray(raw.learn) || !raw.learn.every(isStr)) return 'learn inválido';

  const nodeIds = new Set<string>();
  for (const nv of raw.nodes) {
    if (!isObj(nv) || !isStr(nv.id) || nv.id.length === 0 || !isStr(nv.label) || nv.label.length === 0) {
      return 'nodo sin id/label';
    }
    if (nodeIds.has(nv.id)) return 'id de nodo duplicado';
    if (nv.sub !== undefined && !isStr(nv.sub)) return 'sub de nodo inválido';
    nodeIds.add(nv.id);
  }
  for (const ev of raw.edges) {
    if (!Array.isArray(ev) || ev.length !== 2 || !ev.every((e) => isStr(e) && nodeIds.has(e))) {
      return 'arista debe ser par [a,b] con nodos existentes';
    }
  }
  const edgeCount = raw.edges.length;
  const learnLen = raw.learn.length;

  const kinds = new Set<string>();
  for (const sv of raw.steps) {
    if (!isObj(sv)) return 'paso sin objeto';
    if (!isStr(sv.kind) || !(STEP_KINDS as readonly string[]).includes(sv.kind)) return 'kind de paso desconocido';
    if (!isStr(sv.title) || !isStr(sv.text)) return 'paso sin title/text';
    if ((sv.subtitle !== undefined && !isStr(sv.subtitle)) ||
        (sv.key !== undefined && !isStr(sv.key))) return 'subtitle o key de paso inválido';
    if (sv.changes !== undefined && (!Array.isArray(sv.changes) ||
        !sv.changes.every((pair) => Array.isArray(pair) && pair.length === 2 && pair.every(isStr)))) {
      return 'changes inválido';
    }
    kinds.add(sv.kind);
    for (const key of ['nodes'] as const) {
      const arr = sv[key];
      if (arr !== undefined && (!Array.isArray(arr) || !arr.every((n) => isStr(n) && nodeIds.has(n)))) {
        return 'paso apunta a nodo inexistente';
      }
    }
    for (const key of ['edgeIdx', 'flow'] as const) {
      const arr = sv[key];
      if (arr !== undefined && (!Array.isArray(arr) || !arr.every((i) => isNum(i) && i >= 0 && i < edgeCount && Number.isInteger(i)))) {
        return `${key} fuera de rango`;
      }
    }
    if (sv.question !== undefined && sv.question !== null) {
      const q = sv.question;
      if (!isObj(q) || !isStr(q.p) || !Array.isArray(q.options) || q.options.length < 2 ||
          !q.options.every(isStr) || !isNum(q.r) || !Number.isInteger(q.r) || q.r < 0 || q.r >= q.options.length) {
        return 'question inválida';
      }
    }
    if (sv.learn !== undefined && sv.learn !== null &&
        (!isNum(sv.learn) || !Number.isInteger(sv.learn) || sv.learn < 0 || sv.learn >= learnLen)) {
      return 'learn index fuera de rango';
    }
  }
  if (!kinds.has('summary')) return 'falta paso resumen';
  return null;
}

/**
 * Reparación previa a `validateLesson` para lo que el modelo genera: quita las
 * flechas que apuntan a nodos que no existen, renumera `edgeIdx` y `flow` de
 * cada paso a los índices nuevos (descartando los que apuntaban a una flecha
 * quitada) y quita de `step.nodes` los nodos inexistentes. No inventa nada ni
 * toca lo demás: el documento reparado pasa después por la validación
 * estricta, y lo que no se puede reparar sigue rechazándose allí.
 * Devuelve una copia; `raw` no se modifica.
 */
export function repairLesson(raw: unknown): unknown {
  if (!isObj(raw) || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) return raw;
  const nodeIds = new Set<string>();
  for (const nv of raw.nodes) if (isObj(nv) && isStr(nv.id)) nodeIds.add(nv.id);
  const remap = new Map<number, number>();
  const edges: unknown[] = [];
  raw.edges.forEach((ev, i) => {
    if (Array.isArray(ev) && ev.length === 2 && ev.every((e) => isStr(e) && nodeIds.has(e))) {
      remap.set(i, edges.length);
      edges.push(ev);
    }
  });
  const steps = Array.isArray(raw.steps) ? raw.steps.map((sv) => {
    if (!isObj(sv)) return sv;
    const out: Record<string, unknown> = { ...sv };
    if (Array.isArray(sv.nodes)) out.nodes = sv.nodes.filter((n) => isStr(n) && nodeIds.has(n));
    for (const key of ['edgeIdx', 'flow'] as const) {
      const arr = sv[key];
      if (Array.isArray(arr)) {
        out[key] = arr.flatMap((i) => (isNum(i) && remap.has(i) ? [remap.get(i) as number] : []));
      }
    }
    return out;
  }) : raw.steps;
  return { ...raw, edges, steps };
}

/** Parse + valida: devuelve la lección tipada o null si no es válida. */
export function parseLesson(raw: unknown): StudentLesson | null {
  if (validateLesson(raw) !== null) return null;
  return raw as StudentLesson;
}

/** Texto del paso → HTML seguro: escapa y permite <code>, <b>, saltos. */
export function lessonTextHtml(text: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // Primero saltos de línea (así el <pre> los recibe ya como <br>, que se
  // ven igual dentro de pre), luego bloques de código, luego inline.
  return esc(text)
    .replace(/\n/g, '<br>')
    .replace(/```\n?([\s\S]*?)```/g, '<pre class="st-code">$1</pre>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
}

export const STEP_KIND_LABEL: Record<StepKind, string> = {
  intro: 'INTRO',
  idea: 'IDEA',
  calc: 'CÁLCULO',
  case: 'CASO',
  summary: 'RESUMEN',
};
