/**
 * Modo Student — F5 (D9, maqueta 6): práctica gobernada.
 *
 * Tipos de ejercicio (catálogo cerrado):
 *   - code:    función a implementar; las «pruebas del ejercicio» son un
 *              archivo Python generado en `.student/practice/` que la
 *              cabina ejecuta y parsea (resultados deterministas).
 *   - order:   ordenar pasos/lista del apunte (determinista).
 *   - numeric: cálculo con la fórmula del apunte (determinista).
 *   - case:    escenario sobre el tema con rúbrica de palabras clave.
 *   - written: respuesta abierta — solo la revisa el auditor.
 *
 * Revisión (D9): comprobaciones deterministas PRIMERO; la parte que no
 * se puede decidir sola pasa al auditor del gobierno de DevAgents
 * (`core.audit.getModel`, proveedor distinto del de planificación =
 * «otro fabricante»). Si no hay auditor utilizable → `audit_unavailable`
 * («sin auditar»), NUNCA aprobado. Pista antes que solución; la solución
 * solo se entrega si se pide (y queda registrado).
 */
import type { StudyFile, ExamTopic } from './student_exam';

export type PracticeKind = 'code' | 'order' | 'numeric' | 'case' | 'written';

export interface PracticeSource {
  file: string;
  line?: number;
  quote?: string;
}

export interface PracticeCheck {
  label: string;
  /** true/false cuando la comprobación es determinista; null = auditor. */
  ok: boolean | null;
  detail?: string;
}

export interface PracticeExercise {
  id: string;
  kind: PracticeKind;
  topicId: string;
  topic: string;
  statement: string;
  source?: PracticeSource;
  hints: string[];
  /** Solo se muestra si el estudiante la pide. */
  solution?: string;
  /** order: orden correcto de los items. */
  orderItems?: string[];
  /** numeric: respuesta esperada y tolerancia. */
  numeric?: { answer: number; tol: number };
  /** code: archivo generado y sus pruebas (etiqueta → assert). */
  code?: {
    file: string;
    tests: Array<{ label: string; expr: string }>;
    /** Referencia del modelo para mostrar como texto. El ejecutor usa el código del estudiante. */
    referenceSolution?: string;
  };
  /** case/written: palabras clave de la rúbrica (las usa el auditor). */
  keywords?: string[];
}

export type PracticeVerdict = 'correct' | 'partial' | 'wrong' | 'needs-audit' | 'unavailable';

export interface PracticeAttempt {
  at: string;
  /** Resumen no sensible de lo entregado (nunca el código entero si es largo). */
  answer: string;
  verdict: PracticeVerdict;
  /** null = sin auditar; string = veredicto del auditor. */
  audit: string | null;
  checks: PracticeCheck[];
  hintsUsed: number;
  solutionSeen: boolean;
}

export interface PracticeRecord {
  id: string;
  state: 'new' | 'hinted' | 'failed' | 'solved';
  attempts: PracticeAttempt[];
}

export interface StoredPractice {
  version: 1;
  records: PracticeRecord[];
}

export const PRACTICE_SCHEMA_NOTE = 'practice/1';

// ------------------------------------------------------------------ util

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function stem(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.[^.]+$/, '');
}

function lineOf(content: string, needle: string): number | undefined {
  const idx = content.indexOf(needle);
  if (idx < 0) return undefined;
  return content.slice(0, idx).split('\n').length;
}

function fileOf(files: StudyFile[], path: string): StudyFile | undefined {
  const p = path.toLowerCase();
  return files.find((f) => f.path.toLowerCase() === p);
}

const STOP = new Set([
  'el', 'la', 'los', 'las', 'de', 'del', 'en', 'y', 'o', 'a', 'un', 'una',
  'que', 'es', 'son', 'con', 'por', 'para', 'se', 'su', 'sus', 'al', 'lo',
  'como', 'más', 'mas', 'muy', 'ya', 'the', 'and', 'for', 'with',
]);

/** Palabras clave de un tema: términos del título y del texto fuente. */
export function topicKeywords(title: string, content: string): string[] {
  const words = `${title} ${content}`
    .toLowerCase()
    .replace(/[`*#>\-[\](){}]/g, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !STOP.has(w));
  const freq = new Map<string, number>();
  for (const w of words) freq.set(w, (freq.get(w) ?? 0) + 1);
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([w]) => w);
}

// ------------------------------------------------------------------ tipos

/** Lista ordenable del apunte: ≥3 viñetas o pasos numerados. */
function extractOrderedList(content: string): string[] | null {
  const items: string[] = [];
  for (const line of content.split('\n')) {
    const m = line.match(/^\s*(?:\d+[.)]|[-*])\s+(.{4,120})$/);
    if (m) items.push(m[1].trim());
    if (items.length >= 5) break;
  }
  return items.length >= 3 ? items.slice(0, 5) : null;
}

/** Primer bloque ``` con una función `def`/`function` y asserts de prueba. */
function extractCodeExercise(content: string): { code: string; tests: Array<{ label: string; expr: string }> } | null {
  const blocks = [...content.matchAll(/```(?:python|py)?\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
  for (const block of blocks) {
    if (!/\bdef\s+\w+\s*\(/.test(block)) continue;
    const tests: Array<{ label: string; expr: string }> = [];
    for (const line of block.split('\n')) {
      const a = line.match(/^\s*assert\s+(.+?)(?:\s*#.*)?$/);
      if (a) tests.push({ label: a[1].slice(0, 80), expr: a[1] });
      if (tests.length >= 4) break;
    }
    // Sin asserts en el bloque: pruebas derivadas de llamadas de ejemplo.
    if (tests.length === 0) {
      for (const line of block.split('\n')) {
        const c = line.match(/^\s*(\w+\([^()\n]*\))\s*$/);
        if (c && !/\b(def|return|import|for|if|else)\b/.test(c[1])) {
          tests.push({ label: `devuelve algo para ${c[1].slice(0, 40)}`, expr: c[1] });
        }
        if (tests.length >= 3) break;
      }
    }
    if (tests.length > 0) return { code: block.trim(), tests };
  }
  return null;
}

/** Línea de cálculo honesta: «z = 2·3 + 4 = 10» o «x = a + b». */
function extractNumeric(content: string): { statement: string; answer: number; line: number } | null {
  for (const line of content.split('\n')) {
    const m = line.match(/([a-zA-Z_][\w]*)\s*=\s*([0-9]+(?:[.,][0-9]+)?(?:\s*[+\-×x*/÷]\s*[0-9]+(?:[.,][0-9]+)?)+)/);
    if (!m) continue;
    const expr = m[2].replace(/,/g, '.').replace(/×/g, '*').replace(/x/gi, '*').replace(/÷/g, '/');
    // Evaluación segura propia: solo números y operadores.
    if (!/^[0-9+\-*/().\s]+$/.test(expr)) continue;
    try {
      // eslint-disable-next-line no-new-func
      const value = Function(`"use strict"; return (${expr});`)() as number;
      if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e9) {
        return {
          statement: `Calcula como en el apunte: \`${m[0].trim()}\``,
          answer: value,
          line: lineOf(content, line.trim()) ?? 1,
        };
      }
    } catch {
      /* expresión no evaluable: se salta la línea */
    }
  }
  return null;
}

// ------------------------------------------------------------------ generar

/**
 * Vista de tus apuntes: genera ejercicios de forma determinista a partir de los
 * temas del examen (o de los archivos si no hay examen). Un ejercicio por
 * tema, tipo decidido por lo que el apunte realmente contiene — nunca se
 * inventa un ejercicio de código donde no hay código.
 */
export function generateExercises(topics: ExamTopic[], files: StudyFile[]): PracticeExercise[] {
  const out: PracticeExercise[] = [];
  for (const t of topics.slice(0, 8)) {
    const f = fileOf(files, t.file);
    if (!f) continue;
    const content = f.content;
    const keywords = topicKeywords(t.title, content);
    const base = {
      topicId: t.id,
      topic: t.title,
      source: { file: f.path, line: 1 } as PracticeSource,
      hints: [
        `Vuelve a «${t.title}» en ${f.path} y localiza la idea clave.`,
        keywords[0] ? `Fíjate en el papel de «${keywords[0]}».` : 'Divide el problema en pasos pequeños.',
      ],
      keywords,
    };
    const idFor = (k: PracticeKind) => `${k}-${hash(`${t.id}:${f.path}:${k}`).toString(36)}`;

    // 1) Código: solo si el apunte trae una función con pruebas.
    const code = extractCodeExercise(content);
    if (code) {
      const fname = `.student/practice/${idFor('code')}.py`;
      const tests = code.tests.map((t2, i) => ({ label: `prueba ${i + 1}: ${t2.label}`, expr: t2.expr }));
      out.push({
        ...base,
        id: idFor('code'),
        kind: 'code',
        statement: `Implementa o completa la función de «${t.title}» (está en ${f.path}). Las pruebas del ejercicio comprueban estos casos.`,
        solution: code.code,
        code: { file: fname, tests },
      });
      continue;
    }
    // 2) Ordenar: lista de ≥3 pasos del apunte.
    const list = extractOrderedList(content);
    if (list) {
      out.push({
        ...base,
        id: idFor('order'),
        kind: 'order',
        statement: `Ordena los pasos de «${t.title}» como aparecen en el apunte.`,
        orderItems: list,
        solution: list.join(' → '),
      });
      continue;
    }
    // 3) Numérico: línea de cálculo honesta del apunte.
    const num = extractNumeric(content);
    if (num) {
      out.push({
        ...base,
        id: idFor('numeric'),
        kind: 'numeric',
        statement: num.statement,
        source: { file: f.path, line: num.line },
        numeric: { answer: num.answer, tol: Math.max(0.001, Math.abs(num.answer) * 0.001) },
        solution: `El resultado es ${num.answer}.`,
      });
      continue;
    }
    // 4) Caso: escenario con rúbrica (auditor + señales deterministas).
    if (keywords.length >= 3) {
      const kws = keywords.slice(0, 4).join('», «');
      out.push({
        ...base,
        id: idFor('case'),
        kind: 'case',
        statement: `Caso sobre «${t.title}»: explica con tus palabras cómo se aplica a un ejemplo real, mencionando al menos estos conceptos: «${kws}».`,
        solution: undefined,
      });
      continue;
    }
    // 5) Escrito: siempre disponible, solo auditor.
    out.push({
      ...base,
      id: idFor('written'),
      kind: 'written',
      statement: `Explica «${t.title}» con tus palabras, como si se lo contaras a alguien que no lo sabe.`,
      solution: undefined,
    });
  }
  return out;
}

// ------------------------------------------------------------------ revisar

export interface AuditContext {
  /** Proveedor+modelo del auditor configurado ('' si no hay). */
  provider: string;
  model: string;
  /** Proveedor del plan (para exigir «otro fabricante»). */
  planProvider: string;
}

/**
 * ¿Hay auditor utilizable? D9: auditor de OTRO fabricante + pruebas del
 * ejercicio. Sin modelo de auditor configurado, o si es del mismo
 * proveedor que el plan, no cuenta → «sin auditar».
 */
export function auditAvailable(ctx: AuditContext): boolean {
  return !!ctx.provider && !!ctx.model && ctx.provider !== ctx.planProvider;
}

/** Señales deterministas de una respuesta escrita/caso: cobertura de la rúbrica. */
export function rubricSignals(ex: PracticeExercise, text: string): PracticeCheck[] {
  const lower = text.toLowerCase();
  const kws = (ex.keywords ?? []).slice(0, 6);
  const found = kws.filter((k) => lower.includes(k));
  return [
    {
      label: `Rúbrica: ${found.length}/${kws.length} conceptos clave`,
      ok: kws.length === 0 ? null : found.length / kws.length >= 0.5,
      detail: found.length ? `Encontrados: ${found.join(', ')}` : 'No encontré los conceptos clave de la rúbrica.',
    },
  ];
}

/**
 * Comprobaciones deterministas del ejercicio. Devuelve checks con
 * ok=true/false donde el programa puede decidir, y ok=null donde hace
 * falta el auditor (respuesta escrita, código sin ejecutar, etc.).
 */
export function deterministicChecks(ex: PracticeExercise, answer: {
  order?: string[];
  numericText?: string;
  text?: string;
  codeOutput?: string;
}): PracticeCheck[] {
  const checks: PracticeCheck[] = [];
  if (ex.kind === 'order') {
    const correct = ex.orderItems ?? [];
    const given = answer.order ?? [];
    const hits = given.filter((v, i) => v === correct[i]).length;
    checks.push({
      label: `orden: ${hits}/${correct.length} posiciones correctas`,
      ok: given.length === correct.length && hits === correct.length,
      detail: hits === correct.length ? undefined : `El orden correcto es el del apunte.`,
    });
  } else if (ex.kind === 'numeric') {
    const n = Number((answer.numericText ?? '').replace(',', '.'));
    const exp = ex.numeric;
    const ok = Number.isFinite(n) && !!exp && Math.abs(n - exp.answer) <= exp.tol;
    checks.push({ label: 'valor numérico', ok, detail: ok ? undefined : 'Revisa el cálculo del apunte.' });
  } else if (ex.kind === 'code') {
    // La ejecución real la hace la cabina (pty) y llega en codeOutput.
    for (const t of ex.code?.tests ?? []) {
      const passed = answer.codeOutput ? new RegExp(`${escapeRe(t.label)}[^\\n]*(OK|✓|PASS)`, 'i').test(answer.codeOutput) : false;
      checks.push({ label: t.label, ok: answer.codeOutput ? passed : null });
    }
    if (checks.length === 0) checks.push({ label: 'pruebas del ejercicio', ok: null });
  } else {
    // case / written: señales de rúbrica + veredicto del auditor.
    checks.push(...rubricSignals(ex, answer.text ?? ''));
    checks.push({ label: 'revisión del auditor', ok: null });
  }
  return checks;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 60);
}

/** Veredicto combinado: lo determinista manda; el resto lo decide el auditor. */
export function combineVerdict(
  checks: PracticeCheck[],
  audit: string | null,
  auditUsable: boolean,
): { verdict: PracticeVerdict; auditLabel: string } {
  const hard = checks.filter((c) => c.ok !== null);
  const failed = hard.filter((c) => c.ok === false);
  if (failed.length > 0) return { verdict: 'wrong', auditLabel: audit ?? 'sin auditar' };
  const pending = checks.some((c) => c.ok === null);
  if (!pending) {
    // Todo decidido por el programa.
    return { verdict: hard.every((c) => c.ok === true) ? 'correct' : 'partial', auditLabel: audit ?? 'comprobaciones del ejercicio' };
  }
  if (!auditUsable) {
    // D9: sin auditor utilizable → «sin auditar», nunca aprobado.
    return { verdict: 'unavailable', auditLabel: 'sin auditar' };
  }
  if (!audit) return { verdict: 'needs-audit', auditLabel: audit ?? 'pendiente' };
  const okAudit = /^(correct|ok|aprobada|pass|apto)/i.test(audit.trim());
  const badAudit = /^(wrong|fail|suspensa|reprobada|incorrect)/i.test(audit.trim());
  return {
    verdict: okAudit ? 'correct' : badAudit ? 'wrong' : 'partial',
    auditLabel: audit,
  };
}

// ------------------------------------------------------------------ persist

export function parseStoredPractice(raw: unknown): StoredPractice {
  const out: StoredPractice = { version: 1, records: [] };
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (!Array.isArray(o.records)) return out;
  const states = new Set(['new', 'hinted', 'failed', 'solved']);
  for (const r of o.records) {
    if (!r || typeof r !== 'object') continue;
    const rec = r as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id : '';
    if (!id) continue;
    const state = states.has(String(rec.state)) ? (rec.state as PracticeRecord['state']) : 'new';
    const attempts: PracticeAttempt[] = Array.isArray(rec.attempts)
      ? (rec.attempts as PracticeAttempt[]).filter((a) => a && typeof a.at === 'string')
      : [];
    out.records.push({ id, state, attempts });
  }
  return out;
}

export function practiceRecord(store: StoredPractice, id: string): PracticeRecord {
  let rec = store.records.find((r) => r.id === id);
  if (!rec) {
    rec = { id, state: 'new', attempts: [] };
    store.records.push(rec);
  }
  return rec;
}
