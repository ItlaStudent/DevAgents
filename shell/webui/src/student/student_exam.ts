/**
 * Modo Student — examen de nivel (F3 de la maqueta v2, página 3; D5 del
 * encargo): grafo de prerrequisitos desde la carpeta del estudio, preguntas
 * de cuatro tipos (elegir, ordenar, con tus palabras, código), seguridad
 * declarada por respuesta, mapa de temas coloreado, resultado y plan de
 * estudio en orden topológico.
 *
 * «Con tus palabras» no se corrige automáticamente: se registra
 * como «sin evaluar» — el mapa nunca pinta como sabido lo que nadie midió.
 */

export type ExamQuestionType = 'choose' | 'reorder' | 'explain' | 'code';

export interface StudyFile {
  /** Ruta relativa a la carpeta del estudio (p. ej. "notas/neurona.md"). */
  path: string;
  title: string;
  content: string;
}

export interface ExamTopic {
  id: string;
  title: string;
  file: string;
  /** Archivos del mismo tema. Opcional en grafos guardados anteriormente. */
  files?: string[];
  /** ids de temas que deberían dominarse antes (grafo de prerrequisitos). */
  prereqs: string[];
}

export interface ExamQuestion {
  id: string;
  topicId: string;
  type: ExamQuestionType;
  prompt: string;
  /** Archivo y línea de los que sale la pregunta (la maqueta lo cita). */
  source?: { file: string; line?: number; quote?: string };
  /** choose/code: opciones y la correcta. reorder: items en orden correcto. */
  options?: string[];
  answerIndex?: number;
  orderItems?: string[];
  /** code: el fragmento que se muestra. */
  code?: string;
  /** explain: la idea que debería poder explicar el estudiante. */
  idea?: string;
}

export type AnswerResult = 'correct' | 'partial' | 'unknown' | 'self';

export interface ExamAnswer {
  questionId: string;
  topicId: string;
  type: ExamQuestionType;
  result: AnswerResult;
  /** 0=Adiviné · 1=Algo · 2=Bastante · 3=Totalmente. */
  confidence: 0 | 1 | 2 | 3;
}

export type MasteryLabel = 'sabes' | 'reforzar' | 'nuevo' | 'sin-evaluar';

export interface TopicMastery {
  topicId: string;
  /** 0..1; null cuando solo hubo preguntas «con tus palabras» (sin evaluar). */
  score: number | null;
  label: MasteryLabel;
}

export interface PlanStep {
  topicId: string;
  title: string;
  reason: string;
}

export interface ExamResult {
  version: 1;
  finishedAt: string;
  questionCount: number;
  topics: TopicMastery[];
  plan: PlanStep[];
  /** Orden 9 del 24-nov: ruta desde cero sin examen (el examen es opcional). */
  skipped?: boolean;
}

export interface StoredExam {
  version: 1;
  /** null mientras el examen está en curso (no bloquea la ruta). */
  result: ExamResult | null;
  answers: ExamAnswer[];
  /** Grafo de temas detectado, para pintar el mapa sin re-escanear. */
  topics?: ExamTopic[];
}

// ------------------------------------------------------------- utilidades

const TOPIC_FILE_RE = /\.(md|markdown|txt|py|js|jsx|ts|tsx|zig|c|h|cpp|hpp|rs|go|java|rb|php|swift|kt|cs)$/i;
const NOTE_FILE_RE = /\.(md|markdown|txt)$/i;
// Además de los directorios de dependencias clásicos, se saltan
// los de build/cache del propio ecosistema Zig (.zig-cache, zig-out, target)
// y los entornos virtuales — una carpeta de estudio real los trae a veces y
// su contenido nunca es material de estudio.
const SKIP_DIR_RE = /(^|\/)(node_modules|\.git|dist|build|\.student[^/]*|__pycache__|zig-out|\.zig-cache|\.venv|venv|target|\.cache|coverage)(\/|$)/i;
/** Tope duro de coincidencias que el escaneo llega a considerar (memoria y tiempo). */
const SCAN_HARD_CAP = 5000;

/** Lectura del estudio para examen, ruta, lecciones, práctica,
 * laboratorio y chuleta. Antes eran 3 niveles y 40 archivos: una carpeta
 * grande salía de una muestra. El tope de tiempo evita colgar la interfaz. */
export const STUDY_READ = { maxDepth: 8, maxFiles: 400, timeBudgetMs: 6000 } as const;

/** Relevancia de un archivo para el estudio: notas y texto primero, código
 * después. Solo se escanean extensiones legibles (TOPIC_FILE_RE), así que
 * imágenes, PDF y binarios ni siquiera entran en la lista — el "antes que"
 * del encargo se resuelve por exclusión + este orden. */
export function studyFileRank(path: string): number {
  if (NOTE_FILE_RE.test(path)) return 2;
  return 1;
}

export interface StudyScan {
  /** Rutas relativas ordenadas por relevancia (notas antes que código). */
  rels: string[];
  /** Total de archivos legibles encontrados dentro de los límites del escaneo. */
  total: number;
}

/**
 * Recorre una carpeta (BFS) con tope de profundidad, de archivos y de
 * TIEMPO (`timeBudgetMs`, por defecto 6 s: una carpeta grande no puede
 * dejar la interfaz colgada). Devuelve además `total`, el número de
 * archivos legibles encontrados — la pantalla lo usa para decir
 * «leídos X de Y».
 */
export async function scanStudyFolderStats(
  listDir: (path: string) => Promise<{ entries: Array<{ name: string; path: string; isDir: boolean }> }>,
  root: string,
  opts: { maxDepth?: number; maxFiles?: number; timeBudgetMs?: number } = {},
): Promise<StudyScan> {
  const maxDepth = opts.maxDepth ?? 3;
  const maxFiles = opts.maxFiles ?? 40;
  const deadline = Date.now() + (opts.timeBudgetMs ?? 6000);
  const found: Array<{ rel: string; rank: number }> = [];
  const queue: Array<{ dir: string; rel: string; depth: number }> = [{ dir: root, rel: '', depth: 0 }];
  let total = 0;
  while (queue.length && total < SCAN_HARD_CAP && Date.now() < deadline) {
    const { dir, rel, depth } = queue.shift()!;
    let entries: Array<{ name: string; path: string; isDir: boolean }> = [];
    try {
      entries = (await listDir(dir)).entries;
    } catch {
      continue;
    }
    for (const e of entries) {
      if (total >= SCAN_HARD_CAP || Date.now() >= deadline) break;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (SKIP_DIR_RE.test(childRel)) continue;
      if (e.isDir) {
        if (depth + 1 <= maxDepth) queue.push({ dir: e.path, rel: childRel, depth: depth + 1 });
      } else if (TOPIC_FILE_RE.test(e.name)) {
        total += 1;
        if (found.length < maxFiles * 4) found.push({ rel: childRel, rank: studyFileRank(childRel) });
      }
    }
  }
  // A igual relevancia, lo más general primero (menos carpetas) y luego por
  // nombre: por ruta completa, «a/b/c/tema.md» salía antes que «tema.md».
  const depth = (rel: string) => rel.split('/').length;
  found.sort((a, b) => b.rank - a.rank || depth(a.rel) - depth(b.rel) || a.rel.localeCompare(b.rel));
  return { rels: found.slice(0, maxFiles).map((f) => f.rel), total };
}

/** Recorre una carpeta de forma superficial (BFS, tope de profundidad y archivos). */
export async function scanStudyFolder(
  listDir: (path: string) => Promise<{ entries: Array<{ name: string; path: string; isDir: boolean }> }>,
  root: string,
  opts: { maxDepth?: number; maxFiles?: number; timeBudgetMs?: number } = {},
): Promise<string[]> {
  return (await scanStudyFolderStats(listDir, root, opts)).rels;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function stem(path: string): string {
  return baseName(path).replace(/\.[^.]+$/, '');
}

/** Título del tema: primer encabezado # del contenido o el nombre del archivo. */
export function topicTitle(path: string, content: string): string {
  const h1 = content.match(/^#\s+(.+)$/m);
  if (h1) return h1[1].trim().slice(0, 80);
  const h2 = content.match(/^##\s+(.+)$/m);
  if (h2) return h2[1].trim().slice(0, 80);
  return stem(path).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 60);
}

/**
 * Grafo de prerrequisitos: un enlace explícito del archivo A a B
 * (`[texto](b.md)`, `[[b]]`, o mención del nombre de archivo de B) crea la
 * arista A→B (B es prerrequisito de A). Si un tema no enlaza a nadie, se
 * encadena con el tema anterior por orden de carpeta para que el plan
 * siempre tenga un orden honesto. Tope de 12 temas.
 */
export function buildTopics(files: StudyFile[]): ExamTopic[] {
  const groups = new Map<StudyFile, StudyFile[]>();
  const isNote = (f: StudyFile) => /\.(md|markdown|txt)$/i.test(f.path);
  const concept = (f: StudyFile) => stem(f.path).toLowerCase().replace(/[-_\s]+/g, ' ');
  const folder = (path: string) => path.replace(/\\/g, '/').split('/').slice(0, -1).join('/').toLowerCase();
  const notes = files.filter(isNote);
  for (const file of files) {
    const matches = isNote(file) ? [] : notes.filter((note) => concept(note) === concept(file));
    const nearby = matches.filter((note) => folder(note.path) === folder(file.path));
    const primary = (nearby.length === 1 ? nearby[0] : matches.length === 1 ? matches[0] : undefined) ?? file;
    const group = groups.get(primary) ?? [];
    group.push(file);
    groups.set(primary, group);
  }
  const entries = [...groups].slice(0, 12);
  const topics = entries.map(([primary, group], i) => ({
    id: `t${i}`,
    title: topicTitle(primary.path, primary.content),
    file: primary.path,
    files: group.map((f) => f.path),
    prereqs: [] as string[],
  }));
  topics.forEach((topic, i) => {
    const contents = entries[i][1].map((f) => f.content.toLowerCase());
    for (const other of topics) {
      if (other.id === topic.id) continue;
      const referenced = other.files.some((path) => {
        const otherFile = path.toLowerCase();
        const base = stem(otherFile);
        const mention = new RegExp(`\\b${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
        return contents.some((lower) => lower.includes(`](${otherFile})`) ||
          lower.includes(`](${baseName(otherFile)})`) || lower.includes(`](${base})`) ||
          lower.includes(`[[${base}`) || (base.length >= 4 && mention.test(lower)));
      });
      if (referenced) topic.prereqs.push(other.id);
    }
    // Sin aristas salientes: el tema depende del anterior (orden de carpeta).
    if (topic.prereqs.length === 0 && i > 0) topic.prereqs.push(topics[i - 1].id);
  });
  // Dedup + solo prereqs existentes y sin self-loops.
  const indexOf = new Map(topics.map((t, i) => [t.id, i]));
  const ids = new Set(topics.map((t) => t.id));
  for (const t of topics) {
    t.prereqs = [...new Set(t.prereqs)].filter((p) => ids.has(p) && p !== t.id);
  }
  // Ciclos de 2 (A depende de B y B de A): se queda la arista que respeta el
  // orden de carpeta — el prerrequisito explícito hacia un tema posterior
  // cede ante la cadena. El plan topológico tolera residuos de todos modos.
  for (const t of topics) {
    t.prereqs = t.prereqs.filter((p) => {
      const other = topics.find((x) => x.id === p);
      return !(other && other.prereqs.includes(t.id) && indexOf.get(p)! > indexOf.get(t.id)!);
    });
  }
  return topics;
}

// ------------------------------------------------------- generación (F3)

/** Término clave de un tema: primer **negrita** o identificador en código. */
function keyTerm(content: string, topicTitle_: string): string {
  const bold = content.match(/\*\*([^*\n]{3,60})\*\*/);
  if (bold) return bold[1].trim();
  const codeId = content.match(/`([a-zA-Z_][a-zA-Z0-9_]{2,30})`/);
  if (codeId) return codeId[1];
  return topicTitle_;
}

function lineOf(content: string, needle: string): number | undefined {
  const idx = content.indexOf(needle);
  if (idx < 0) return undefined;
  return content.slice(0, idx).split('\n').length;
}

/** Pasos ordenados de una lista numerada o con viñetas del archivo. */
function orderedSteps(content: string): string[] {
  const lines = content.split('\n');
  const items: string[] = [];
  for (const l of lines) {
    const m = l.match(/^\s*(?:\d+[.)]|[-*])\s+(.{4,90})$/);
    if (m && !/^https?/.test(m[1])) items.push(m[1].trim());
    if (items.length >= 6) break;
  }
  return items;
}

function firstCodeBlock(content: string): string | null {
  const m = content.match(/```[^\n]*\n([\s\S]*?)```/);
  return m ? m[1].trim().slice(0, 600) : null;
}

/** Mezcla determinista (Fisher-Yates con semilla del id): reproducible. */
export function seededShuffle<T>(arr: readonly T[], seed: string): T[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    const j = (h >>> 0) % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Vista de tus apuntes: una pregunta por tema como mínimo, repartiendo los
 * cuatro tipos de forma determinista. Segunda pregunta por tema solo si el
 * tema tiene material (lista ordenada o bloque de código).
 */
export function generateQuestions(topics: ExamTopic[], files: StudyFile[]): ExamQuestion[] {
  const byFile = new Map(files.map((f) => [f.path, f]));
  const terms = topics.map((t) => {
    const f = byFile.get(t.file);
    return { topic: t, term: f ? keyTerm(f.content, t.title) : t.title, file: f };
  });
  const pool: ExamQuestion[] = [];
  const TYPES: ExamQuestionType[] = ['choose', 'reorder', 'explain', 'code'];

  terms.forEach(({ topic, term, file }, i) => {
    const content = file?.content ?? '';
    const src = file ? { file: file.path, line: lineOf(content, term) } : undefined;
    const type = TYPES[i % TYPES.length];

    if (type === 'choose' || type === 'code') {
      // Distractores: términos de otros temas (nunca el correcto). Con pocos
      // temas puede haber menos de 3: se completa con «Ninguna de las
      // anteriores», que también es una respuesta legítima.
      const distractors = seededShuffle(
        terms.filter((x) => x.topic.id !== topic.id).map((x) => x.term),
        topic.id,
      )
        .filter((d, j, a) => a.indexOf(d) === j && d !== term)
        .slice(0, 3);
      if (distractors.length >= 2) {
        const options = seededShuffle([term, ...distractors], topic.id + type);
        while (options.length < 4) options.push('Ninguna de las anteriores');
        pool.push({
          id: `${topic.id}-q1`,
          topicId: topic.id,
          type,
          prompt:
            type === 'code'
              ? `En «${topic.title}», ¿cuál es el papel de \`${term}\`?`
              : `Según «${topic.title}», ¿qué es ${term}?`,
          source: src,
          options,
          answerIndex: options.indexOf(term),
          code: type === 'code' ? firstCodeBlock(content) ?? undefined : undefined,
        });
      }
    }
    if (type === 'reorder') {
      const steps = orderedSteps(content);
      if (steps.length >= 3) {
        const shown = seededShuffle(steps, topic.id + 'ord');
        pool.push({
          id: `${topic.id}-q1`,
          topicId: topic.id,
          type: 'reorder',
          prompt: `Ordena los pasos de «${topic.title}», de principio a fin.`,
          source: src,
          orderItems: steps,
        });
        // El panel baraja al mostrar; aquí guardamos el orden correcto.
        void shown;
      }
    }
    if (type === 'explain') {
      pool.push({
        id: `${topic.id}-q1`,
        topicId: topic.id,
        type: 'explain',
        prompt: `Con tus palabras: ¿qué es ${term} y para qué sirve en «${topic.title}»?`,
        source: src,
        idea: term,
      });
    }
  });

  // Segunda ronda: completar temas sin pregunta con 'choose' si hay
  // distractores, y una pregunta extra 'code' donde haya bloque de código.
  for (const { topic, term, file } of terms) {
    if (pool.some((q) => q.topicId === topic.id)) continue;
    const others = terms.filter((x) => x.topic.id !== topic.id).map((x) => x.term);
    const distractors = [...new Set(others)].filter((d) => d !== term).slice(0, 3);
    if (distractors.length >= 2) {
      const options = seededShuffle([term, ...distractors], topic.id + 'fill');
      while (options.length < 4) options.push('Ninguna de las anteriores');
      pool.push({
        id: `${topic.id}-q2`,
        topicId: topic.id,
        type: 'choose',
        prompt: `Según «${topic.title}», ¿qué es ${term}?`,
        source: file ? { file: file.path, line: lineOf(file.content, term) } : undefined,
        options,
        answerIndex: options.indexOf(term),
      });
    }
  }
  return pool;
}

/**
 * Los modelos suelen poner la respuesta correcta la primera: una pregunta de
 * elegir con las opciones en el orden del modelo premia «pulsar siempre la
 * primera» (recorrido real del 24-nov: 4/4 «correctas» así). Baraja las
 * opciones y recoloca `answerIndex` en la nueva posición de la correcta.
 */
export function shuffleChoices(q: ExamQuestion): ExamQuestion {
  if (!q.options || q.answerIndex === undefined || q.options.length < 2) return q;
  const correct = q.options[q.answerIndex];
  const options = seededShuffle(q.options, `${q.id}\u0000${q.prompt}`);
  return { ...q, options, answerIndex: options.indexOf(correct) };
}

// ------------------------------------------------------------- corrección

/** Puntúa una respuesta contra su pregunta. Devuelve el registro honesto. */
export function gradeAnswer(
  q: ExamQuestion,
  answer: { optionIndex?: number; order?: string[]; text?: string; confidence: 0 | 1 | 2 | 3 },
): ExamAnswer {
  let result: AnswerResult = 'unknown';
  if (q.type === 'choose' || q.type === 'code') {
    result = answer.optionIndex === q.answerIndex ? 'correct' : 'unknown';
    if (answer.optionIndex === undefined) result = 'unknown';
  } else if (q.type === 'reorder') {
    const given = answer.order ?? [];
    const correct = q.orderItems ?? [];
    if (given.length === correct.length && given.every((v, i) => v === correct[i])) {
      result = 'correct';
    } else {
      // Parcial: cuenta posiciones exactas; >=60% es "partial", si no unknown.
      const hits = given.filter((v, i) => v === correct[i]).length;
      result = correct.length && hits / correct.length >= 0.6 ? 'partial' : 'unknown';
    }
  } else {
    // 'explain': nadie la corrige automáticamente → sin evaluar.
    result = 'self';
  }
  return { questionId: q.id, topicId: q.topicId, type: q.type, result, confidence: answer.confidence };
}

const RESULT_SCORE: Record<AnswerResult, number | null> = {
  correct: 1,
  partial: 0.5,
  unknown: 0,
  self: null,
};

/**
 * Dominio por tema: media de respuestas corregibles; si acertó pero con
 * confianza baja (adivinó), el tema queda «reforzar», no «sabes».
 */
export function topicMastery(answers: ExamAnswer[]): TopicMastery[] {
  const byTopic = new Map<string, ExamAnswer[]>();
  for (const a of answers) {
    const list = byTopic.get(a.topicId) ?? [];
    list.push(a);
    byTopic.set(a.topicId, list);
  }
  const out: TopicMastery[] = [];
  for (const [topicId, list] of byTopic) {
    const scored = list.filter((a) => RESULT_SCORE[a.result] !== null);
    if (scored.length === 0) {
      out.push({ topicId, score: null, label: 'sin-evaluar' });
      continue;
    }
    let score = scored.reduce((s, a) => s + (RESULT_SCORE[a.result] ?? 0), 0) / scored.length;
    // Acierto con poca confianza no cuenta como dominio.
    const lucky = scored.some((a) => a.result === 'correct' && a.confidence <= 1);
    if (lucky && score > 0.6) score = Math.min(score, 0.6);
    const label: MasteryLabel = score >= 0.75 ? 'sabes' : score >= 0.4 ? 'reforzar' : 'nuevo';
    out.push({ topicId, score: Math.round(score * 100) / 100, label });
  }
  return out;
}

// ------------------------------------------------------- plan topológico

/** Kahn sobre el grafo de prerrequisitos; solo temas no dominados. */
export function studyPlan(topics: ExamTopic[], mastery: TopicMastery[]): PlanStep[] {
  const mastered = new Set(mastery.filter((m) => m.label === 'sabes').map((m) => m.topicId));
  const included = topics.filter((t) => !mastered.has(t.id));
  const ids = new Set(included.map((t) => t.id));
  const indeg = new Map<string, number>();
  const edges = new Map<string, string[]>();
  for (const t of included) {
    const deps = t.prereqs.filter((p) => ids.has(p));
    indeg.set(t.id, deps.length);
    for (const d of deps) {
      const l = edges.get(d) ?? [];
      l.push(t.id);
      edges.set(d, l);
    }
  }
  // Orden inicial determinista por id.
  const queue = included.filter((t) => (indeg.get(t.id) ?? 0) === 0).map((t) => t.id).sort();
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const next of (edges.get(id) ?? []).sort()) {
      const d = (indeg.get(next) ?? 0) - 1;
      indeg.set(next, d);
      if (d === 0) queue.push(next);
    }
    queue.sort();
  }
  // Ciclos residuales: se añaden al final en orden de id (nunca se pierde tema).
  for (const t of included) if (!order.includes(t.id)) order.push(t.id);

  const masteryOf = new Map(mastery.map((m) => [m.topicId, m]));
  const titleOf = new Map(topics.map((t) => [t.id, t.title]));
  const skipped = topics.filter((t) => mastered.has(t.id)).map((t) => t.title);
  return order.map((id, i) => {
    const m = masteryOf.get(id);
    const reason =
      m?.label === 'reforzar'
        ? 'Lo respondiste pero con dudas: conviene repasarlo pronto.'
        : m?.label === 'nuevo'
          ? (i === 0 ? 'El examen no lo midió como sabido: empieza por aquí.'
            : 'El examen no lo midió como sabido: estúdialo en este punto de la ruta.')
          : i === 0 && skipped.length
            ? `Primer tema pendiente; ya dominas ${skipped.slice(0, 2).join(' y ')}.`
            : 'Sigue el orden de prerrequisitos del estudio.';
    return { topicId: id, title: titleOf.get(id) ?? id, reason };
  });
}

/**
 * Orden 9 del 24-nov (prueba del usuario): el examen de nivel es OPCIONAL. Sin
 * él, la ruta empieza por el primer tema y todos cuentan como «nuevo»; no hace
 * falta modelo (los temas salen de los archivos con buildTopics).
 */
export function skipExamResult(topics: ExamTopic[], now = new Date()): ExamResult {
  const mastery: TopicMastery[] = topics.map((t) => ({ topicId: t.id, score: null, label: 'nuevo' }));
  const plan = studyPlan(topics, mastery).map((p, i) => ({
    ...p,
    reason: i === 0 ? 'Empiezas desde cero: este es el primer tema.' : 'Sigue el orden de prerrequisitos del estudio.',
  }));
  return { version: 1, finishedAt: now.toISOString(), questionCount: 0, topics: mastery, plan, skipped: true };
}

// ------------------------------------------------- selección adaptativa

/**
 * Elige la siguiente pregunta: primero cobertura (un tema sin preguntar),
 * luego el tema con peor dominio estimado hasta ahora (reforzar/nuevo antes
 * que sabes). Determinista: desempata por id de pregunta.
 */
export function nextQuestion(
  pool: ExamQuestion[],
  askedIds: ReadonlySet<string>,
  topics: ExamTopic[],
  masterySoFar: TopicMastery[],
): ExamQuestion | null {
  const pending = pool.filter((q) => !askedIds.has(q.id));
  if (!pending.length) return null;
  const askedTopics = new Set(pool.filter((q) => askedIds.has(q.id)).map((q) => q.topicId));
  const uncovered = pending.filter((q) => !askedTopics.has(q.topicId));
  if (uncovered.length) return uncovered.sort((a, b) => a.id.localeCompare(b.id))[0];
  const rank: Record<MasteryLabel, number> = { nuevo: 0, 'sin-evaluar': 1, reforzar: 2, sabes: 3 };
  const mOf = new Map(masterySoFar.map((m) => [m.topicId, m.label]));
  const topicOrder = new Map(topics.map((t, i) => [t.id, i]));
  return pending.sort((a, b) => {
    const ra = rank[mOf.get(a.topicId) ?? 'sin-evaluar'];
    const rb = rank[mOf.get(b.topicId) ?? 'sin-evaluar'];
    if (ra !== rb) return ra - rb;
    const ta = topicOrder.get(a.topicId) ?? 99;
    const tb = topicOrder.get(b.topicId) ?? 99;
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  })[0];
}

// ------------------------------------------------------- persistencia

export function parseStoredExam(raw: unknown): StoredExam {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const result = (o.result && typeof o.result === 'object' ? o.result : null) as ExamResult | null;
  const answers = Array.isArray(o.answers) ? (o.answers as ExamAnswer[]) : [];
  const topics = Array.isArray(o.topics)
    ? (o.topics as ExamTopic[]).filter((t) => t && typeof t.id === 'string' && typeof t.title === 'string')
    : [];
  return {
    version: 1,
    result: result && typeof result.finishedAt === 'string' ? result : null,
    answers: answers.filter((a) => a && typeof a.questionId === 'string'),
    topics,
  };
}

/**
 * LA REGLA DE BLOQUEO (F3, mutación obligatoria): la ruta del estudio no se
 * puede ver hasta que el examen de nivel terminó o se omitió (orden 9 del
 * 24-nov: `skipExamResult` también deja finishedAt). Devuelve true solo si hay
 * un resultado guardado con finishedAt. Cualquier otra situación — sin
 * examen, examen a medias, archivo corrupto — bloquea.
 */
export function routeAllowed(exam: StoredExam | null | undefined): boolean {
  return !!exam?.result?.finishedAt;
}
