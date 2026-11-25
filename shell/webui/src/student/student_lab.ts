/**
 * Modo Student — F6 (D8, maqueta 7): laboratorio por tema.
 *
 * El laboratorio se ADAPTA AL TEMA: la cabina genera los datos
 * (`student-lab/1`: tipo + parámetros + fuentes) a partir de los archivos
 * reales del estudio, de un catálogo cerrado que la cabina sabe dibujar:
 *
 *   - formula:  variables con rango y fórmula evaluada por la cabina con
 *               un evaluador seguro PROPIO (sin eval/Function — D8).
 *   - timeline: eventos con fecha y relaciones causa→efecto citadas;
 *               quitar una causa marca los efectos sin apoyo.
 *   - system:   simulador de un parámetro real encontrado en el código
 *               (p. ej. un límite de peticiones) con su cita al código.
 *   - run:      ejecutar archivos de la carpeta (pty del host).
 *   - canvas:   abrir archivos en la vista Canvas.
 *
 * Si ningún tipo encaja, el laboratorio lo DICE y ofrece solo run/canvas:
 * prohibido forzar un laboratorio inútil.
 */
import type { StudyFile } from './student_exam';

export type LabType = 'formula' | 'timeline' | 'system' | 'run' | 'canvas';

export interface LabSource {
  file: string;
  line?: number;
  quote?: string;
}

export interface LabVar {
  key: string;
  label: string;
  min: number;
  max: number;
  value: number;
}

export interface LabEvent {
  id: string;
  date: string;
  title: string;
  /** ids de causas que lo provocan (vacío = evento raíz). */
  causes: string[];
  source?: LabSource;
}

export interface LabTimeline {
  events: LabEvent[];
}

export interface LabSystem {
  /** Parámetros ajustables (p. ej. tráfico y límite). */
  sliders: LabVar[];
  /** Cita del valor real encontrado en el código. */
  source: LabSource;
}

export interface LabFile {
  path: string;
  name: string;
  runner?: string;
}

export interface StudentLab {
  schema: 'student-lab/1';
  type: LabType;
  title: string;
  subtitle?: string;
  /** formula */
  expr?: string;
  vars?: LabVar[];
  outLabel?: string;
  /** timeline */
  timeline?: LabTimeline;
  /** system */
  system?: LabSystem;
  /** run / canvas */
  files?: LabFile[];
  sources: LabSource[];
  /** true cuando el tipo lo eligió la cabina sin fuentes que lo respalden del todo. */
  honestNote?: string;
}

export interface LabCatalog {
  labs: StudentLab[];
  /** Tipo que se habría forzado pero no encaja: se declara. */
  noneFits: boolean;
}

// ---------------------------------------------------------- evaluador seguro

export type ExprResult = { ok: true; value: number } | { ok: false; error: string };

/** Aritmética con variables declaradas y max/min/abs/sqrt. No ejecuta código. */
export function evalExpr(expr: string, vars: Record<string, number>): ExprResult {
  if (expr.length > 512) return { ok: false, error: 'expresión demasiado larga' };
  const toks = expr.match(/\d+(?:\.\d*)?|\.\d+|[a-zA-Z_]\w*|[+\-*/%(),]/g) ?? [];
  if (!toks.length) return { ok: false, error: 'expresión sin operandos' };
  if (toks.join('') !== expr.replace(/\s+/g, '')) {
    return { ok: false, error: 'carácter no permitido en la expresión' };
  }
  let pos = 0;

  function expect(token: string): void {
    if (toks[pos] !== token) throw new Error('se esperaba «' + token + '»');
    pos++;
  }

  function atom(): number {
    const token = toks[pos++];
    if (token === undefined) throw new Error('falta un operando');
    if (/^[\d.]/.test(token)) return Number(token);
    if (token === '-') return -atom();
    if (token === '(') {
      const value = addSub();
      expect(')');
      return value;
    }
    if (!/^[a-zA-Z_]/.test(token)) throw new Error('operando inválido: ' + token);

    if (toks[pos] === '(') {
      const fn = token.toLowerCase();
      if (!['max', 'min', 'abs', 'sqrt'].includes(fn)) throw new Error('función no permitida: ' + token);
      pos++;
      const args = [addSub()];
      while (toks[pos] === ',') {
        pos++;
        args.push(addSub());
      }
      expect(')');
      if (fn === 'max') return Math.max(...args);
      if (fn === 'min') return Math.min(...args);
      if (args.length !== 1) throw new Error(fn + ' requiere un argumento');
      if (fn === 'abs') return Math.abs(args[0]);
      if (args[0] < 0) throw new Error('raíz cuadrada de un número negativo');
      return Math.sqrt(args[0]);
    }

    const key = Object.prototype.hasOwnProperty.call(vars, token) ? token : token.toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(vars, key)) throw new Error('variable no declarada: ' + token);
    const value = vars[key];
    if (!Number.isFinite(value)) throw new Error('variable sin valor numérico finito: ' + token);
    return value;
  }

  function mulDiv(): number {
    let left = atom();
    while (['*', '/', '%'].includes(toks[pos])) {
      const op = toks[pos++];
      const right = atom();
      if (op !== '*' && right === 0) throw new Error('división por cero');
      if (op === '*') left *= right;
      else if (op === '/') left /= right;
      else left %= right;
    }
    return left;
  }

  function addSub(): number {
    let left = mulDiv();
    while (toks[pos] === '+' || toks[pos] === '-') {
      const op = toks[pos++];
      const right = mulDiv();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  try {
    const value = addSub();
    if (pos !== toks.length) return { ok: false, error: 'token inesperado: ' + toks[pos] };
    if (!Number.isFinite(value)) return { ok: false, error: 'resultado no finito' };
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// ---------------------------------------------------------- extracción

const RUNNERS: Record<string, string> = {
  '.py': 'python',
  '.js': 'node',
  '.mjs': 'node',
  '.ps1': 'powershell',
  '.bat': 'cmd',
  '.cmd': 'cmd',
};

function ext(path: string): string {
  const m = path.match(/\.([A-Za-z0-9]+)$/);
  return m ? `.${m[1].toLowerCase()}` : '';
}

function lineOf(content: string, needle: string): number {
  const idx = content.indexOf(needle);
  return idx < 0 ? 1 : content.slice(0, idx).split('\n').length;
}

/** Fórmula candidata: línea con `=`, identificadores y operadores. */
function findFormula(content: string): { expr: string; vars: string[]; line: number } | null {
  for (const line of content.split('\n')) {
    const m = line.match(/([a-zA-Z_]\w*)\s*=\s*([^=\n]{3,120})/);
    if (!m) continue;
    const rhs = m[2].replace(/`/g, '').trim().replace(/\.$/, '')
      .replace(/[·×]/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
    // Debe tener al menos una variable y un operador o función.
    const idents = rhs.match(/[a-zA-Z_]\w*/g) ?? [];
    const meaningful = idents.filter((w) => !['max', 'min', 'abs', 'sqrt', 'sum'].includes(w.toLowerCase()));
    if (meaningful.length === 0) continue;
    if (!/[+\-*/%]|\(/.test(rhs)) continue;
    const keys = [...new Set(meaningful)].slice(0, 6);
    if (!evalExpr(rhs, Object.fromEntries(keys.map((key) => [key, 1]))).ok) continue;
    return { expr: rhs, vars: keys, line: lineOf(content, line.trim()) };
  }
  return null;
}

/** Eventos con fecha: líneas que empiezan por año o «fecha:». */
function findEvents(content: string): LabEvent[] {
  const events: LabEvent[] = [];
  const yearRe = /\b(1[0-9]{3}|20[0-9]{2})\b/;
  for (const line of content.split('\n')) {
    const m = line.match(/^\s*(?:[-*•]|\d+[.)])?\s*(?:\*\*)?((?:1[0-9]{3}|20[0-9]{2})[^\n*]{0,80})/);
    if (!m || !yearRe.test(m[1])) continue;
    const title = m[1].replace(/\*\*/g, '').trim().slice(0, 90);
    if (title.length < 8) continue;
    events.push({ id: `e${events.length}`, date: m[1].match(yearRe)?.[0] ?? '', title, causes: [] });
    if (events.length >= 6) break;
  }
  return events.length >= 3 ? events : [];
}

/** Relaciones causa→efecto citadas: líneas «X → Y» o «X causa Y». */
function findRelations(content: string): Array<{ cause: string; effect: string; cite: string }> {
  const out: Array<{ cause: string; effect: string; cite: string }> = [];
  for (const line of content.split('\n')) {
    const m = line.match(/(.{3,60}?)\s*(?:→|->|causa|provoca|lleva a|permite)\s*(.{3,80})/i);
    if (!m) continue;
    out.push({
      cause: m[1].replace(/^[\s\-*•\d.)]+/, '').trim().slice(0, 70),
      effect: m[2].replace(/[`*]/g, '').trim().slice(0, 90),
      cite: '',
    });
    if (out.length >= 6) break;
  }
  return out;
}

/** Constante de límite realista en código: `= <entero 5..1000>` junto a rate/limit/max/timeout. */
function findSystemParam(files: StudyFile[]): { value: number; source: LabSource } | null {
  for (const f of files) {
    if (!/\.(go|py|js|ts|rs|java|c|cpp|h|hpp)$/i.test(f.path)) continue;
    const lines = f.content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!/rate|limit|max|quota|timeout|throttl|429|rpm/i.test(l)) continue;
      const m = l.match(/(\d{1,4})/);
      if (!m) continue;
      const v = parseInt(m[1], 10);
      if (v >= 3 && v <= 1000) return { value: v, source: { file: f.path, line: i + 1 } };
    }
  }
  return null;
}

// ---------------------------------------------------------- generador

/**
 * Vista de tus apuntes: genera un catálogo de laboratorios. Devuelve labs ordenados
 * por encaje (formula > timeline > system) y `noneFits` cuando solo quedan
 * run/canvas — en ese caso NO se inventa un tipo que no ayuda.
 */
export function generateLabs(files: StudyFile[]): LabCatalog {
  const labs: StudentLab[] = [];
  const runFiles: LabFile[] = [];
  const canvasFiles: LabFile[] = [];
  for (const f of files) {
    const e = ext(f.path);
    const base = f.path.split(/[\\/]/).pop() ?? f.path;
    if (RUNNERS[e]) runFiles.push({ path: f.path, name: base, runner: RUNNERS[e] });
    else if (/\.(html?|svg|png|jpg|jpeg|css)$/i.test(f.path)) canvasFiles.push({ path: f.path, name: base });
  }

  // 1) Fórmula: la primera fórmula honesta con ≥1 variable de los apuntes.
  for (const f of files) {
    const formula = findFormula(f.content);
    if (!formula) continue;
    const vars: LabVar[] = formula.vars.map((v, i) => ({
      key: v,
      label: v,
      min: -5,
      max: 5,
      value: i === 0 ? 2 : i === 1 ? 1 : 0,
    }));
    if (!evalExpr(formula.expr, Object.fromEntries(vars.map((v) => [v.key, v.value]))).ok) continue;
    labs.push({
      schema: 'student-lab/1',
      type: 'formula',
      title: `Juega con la fórmula de «${f.path.split(/[\\/]/).pop()}»`,
      subtitle: 'Mueve los controles y mira cómo cambia el resultado.',
      expr: formula.expr,
      vars,
      outLabel: 'Resultado',
      sources: [{ file: f.path, line: formula.line }],
    });
    break;
  }

  // 2) Timeline: eventos con fecha + relaciones causa→efecto citadas.
  for (const f of files) {
    const events = findEvents(f.content);
    if (events.length < 3) continue;
    // Las causas son los eventos que no tienen fecha clara o que aparecen
    // como «causa» en las relaciones del texto.
    const relations = findRelations(f.content);
    let linked = 0;
    if (relations.length > 0) {
      // Efectos: los destinos de las relaciones; causas: los orígenes.
      for (const r of relations) {
        const causeEv = events.find((e) => e.title.toLowerCase().includes(r.cause.slice(0, 20).toLowerCase()));
        const effectEv = events.find((e) => e.title.toLowerCase().includes(r.effect.slice(0, 20).toLowerCase()));
        if (effectEv && causeEv && causeEv.id !== effectEv.id && !effectEv.causes.includes(causeEv.id)) {
          effectEv.causes.push(causeEv.id);
          linked++;
        }
      }
    }
    const unsupported = events.filter((e) => e.causes.length === 0).length;
    labs.push({
      schema: 'student-lab/1',
      type: 'timeline',
      title: `Línea de tiempo de «${f.path.split(/[\\/]/).pop()}»`,
      subtitle: 'Quita una causa y mira qué efectos se quedan sin apoyo.',
      timeline: { events },
      sources: [{ file: f.path }],
      honestNote:
        relations.length === 0
          ? 'El apunte no cita relaciones causa→efecto explícitas: la línea solo muestra fechas.'
          : linked === 0
            ? 'Las relaciones del apunte no se pudieron ligar a eventos con fecha: los efectos quedan sin apoyo citado (' + unsupported + ' sin causa).'
            : undefined,
    });
    break;
  }

  // 3) System: un parámetro real (límite/tasa) encontrado en el código.
  const sys = findSystemParam(files);
  if (sys) {
    const limit = Math.min(1000, Math.max(3, sys.value));
    labs.push({
      schema: 'student-lab/1',
      type: 'system',
      title: 'Simulador de un límite del sistema',
      subtitle: 'El valor real está en el código; aquí pruebas otros sin tocarlo.',
      system: {
        sliders: [
          { key: 'rpm', label: 'Peticiones / min', min: 1, max: Math.max(60, limit * 3), value: limit + 5 },
          { key: 'lim', label: 'Límite', min: 3, max: Math.max(40, limit * 2), value: limit },
        ],
        source: sys.source,
      },
      sources: [sys.source],
    });
  }

  // 4) Run y canvas: siempre que haya archivos; no son «inventados».
  if (runFiles.length > 0) {
    labs.push({
      schema: 'student-lab/1',
      type: 'run',
      title: 'Ejecutar los archivos del estudio',
      files: runFiles,
      sources: runFiles.slice(0, 3).map((f) => ({ file: f.path })),
    });
  }
  if (canvasFiles.length > 0) {
    labs.push({
      schema: 'student-lab/1',
      type: 'canvas',
      title: 'Abrir en Canvas',
      files: canvasFiles,
      sources: canvasFiles.slice(0, 3).map((f) => ({ file: f.path })),
    });
  }

  const interactive = labs.filter((l) => l.type === 'formula' || l.type === 'timeline' || l.type === 'system');
  return { labs, noneFits: interactive.length === 0 };
}

// ---------------------------------------------------------- validación

const LAB_TYPES = new Set<LabType>(['formula', 'timeline', 'system', 'run', 'canvas']);

function validVars(vars: unknown, max: number): vars is LabVar[] {
  if (!Array.isArray(vars) || !vars.length || vars.length > max) return false;
  const keys = new Set<string>();
  for (const v of vars) {
    if (!v || typeof v.key !== 'string' || !/^[a-zA-Z_]\w*$/.test(v.key) || keys.has(v.key) ||
        typeof v.label !== 'string' || !v.label.trim() ||
        ![v.min, v.max, v.value].every(Number.isFinite) ||
        v.min >= v.max || v.value < v.min || v.value > v.max) return false;
    keys.add(v.key);
  }
  return true;
}

/** Valida un `student-lab/1` recibido (espejo del generador). */
export function validateLab(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'la lab debe ser un objeto';
  const o = raw as Record<string, unknown>;
  if (o.schema !== 'student-lab/1') return 'schema distinto de student-lab/1';
  if (typeof o.type !== 'string' || !LAB_TYPES.has(o.type as LabType)) return 'tipo de laboratorio desconocido';
  if (typeof o.title !== 'string' || !o.title) return 'falta title';
  for (const key of ['subtitle', 'outLabel', 'honestNote']) {
    if (o[key] !== undefined && typeof o[key] !== 'string') return `${key} inválido`;
  }
  if (!Array.isArray(o.sources) || o.sources.length === 0 ||
      !o.sources.every((s) => s && typeof s.file === 'string' && s.file)) return 'faltan fuentes';
  const t = o.type as LabType;
  if (t === 'formula') {
    if (typeof o.expr !== 'string' || !o.expr) return 'formula sin expr';
    if (!validVars(o.vars, 8)) return 'variables de fórmula inválidas (1..8)';
    const value = evalExpr(o.expr, Object.fromEntries(o.vars.map((v) => [v.key, v.value])));
    if (value.ok === false) return value.error;
  }
  if (t === 'timeline') {
    const tl = o.timeline as LabTimeline | undefined;
    if (!tl || !Array.isArray(tl.events) || tl.events.length < 2 || tl.events.length > 12) return 'timeline sin eventos (2..12)';
    for (const e of tl.events) {
      if (!e || typeof e.id !== 'string' || !e.id || typeof e.date !== 'string' ||
          typeof e.title !== 'string' || !Array.isArray(e.causes)) return 'evento de timeline inválido';
    }
    const ids = new Set(tl.events.map((e) => e.id));
    if (ids.size !== tl.events.length || tl.events.some((e) => e.causes.some((id) => id === e.id || !ids.has(id)))) {
      return 'ids o causas de timeline inválidos';
    }
  }
  if (t === 'system') {
    const sys = o.system as LabSystem | undefined;
    if (!sys || !validVars(sys.sliders, 6)) return 'system sin sliders válidos (1..6)';
    if (!sys.source || typeof sys.source.file !== 'string') return 'system sin fuente';
  }
  if (t === 'run' || t === 'canvas') {
    if (!Array.isArray(o.files) || o.files.length === 0 || !o.files.every((f) =>
      f && typeof f.path === 'string' && f.path && typeof f.name === 'string' && f.name &&
      (t === 'run' ? !!RUNNERS[ext(f.path)] && f.runner === RUNNERS[ext(f.path)] : f.runner === undefined))) {
      return `${t} sin archivos válidos`;
    }
  }
  return null;
}
