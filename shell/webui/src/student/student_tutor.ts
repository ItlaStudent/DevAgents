/**
 * student_tutor — F7 (D13, D5, D11): chat del tutor del estudio.
 *
 * El tutor responde con `core.complete` (la misma pila de proveedores,
 * presupuesto y gobernanza de la cabina) con otras instrucciones de
 * sistema: contexto del estudio, regla de fuentes (archivo:línea o
 * «sin fuente») y un formato cerrado de PROPUESTAS que el usuario aplica
 * solo con clic. Nada se aplica sin confirmación.
 *
 * Persistencia: `.student/studies/<slug>/tutor.json` (mensajes +
 * propuestas con su estado) e investigación en `.student/research/`
 * como Markdown con fuente y fecha (D10).
 */

export type TutorRole = 'user' | 'assistant';

export type ProposalKind =
  | 'models_policy' // política de modelos del tutor (D11)
  | 'practice_density' // más/menos práctica en la ruta
  | 'level_hint' // sugerencia de nivel para el examen
  | 'folder_note'; // nota sobre la carpeta del estudio (informativa)

export interface TutorProposal {
  id: string;
  kind: ProposalKind;
  /** Texto visible de la propuesta («Modelos del tutor: solo locales»). */
  label: string;
  /** Detalle opcional visible bajo la etiqueta. */
  detail?: string;
  /** Datos concretos a aplicar; los valida `validateProposal`. */
  payload: Record<string, unknown>;
  status: 'pending' | 'applied' | 'rejected';
}

export interface TutorMessage {
  role: TutorRole;
  text: string;
  /** Fuentes citadas por la respuesta (`archivo:línea` o ruta de research). */
  sources?: string[];
  proposals?: TutorProposal[];
  at: string;
  /** Orden 8 (24-nov): fallo del modelo; `text` es la línea corta y esto el detalle plegado. */
  error?: string;
}

export interface TutorState {
  messages: TutorMessage[];
  proposals: TutorProposal[];
}

const KINDS: ReadonlySet<string> = new Set([
  'models_policy',
  'practice_density',
  'level_hint',
  'folder_note',
]);
const MODELS_POLICIES: ReadonlySet<string> = new Set(['free-local', 'hybrid', 'paid-first']);
const DENSITIES: ReadonlySet<string> = new Set(['more', 'less', 'balanced']);
const LEVELS: ReadonlySet<string> = new Set(['principiante', 'intermedio', 'avanzado']);

export function emptyTutorState(): TutorState {
  return { messages: [], proposals: [] };
}

/** Parser tolerante: lo que no encaja se descarta, nunca rompe el chat. */
export function parseTutorState(raw: unknown): TutorState {
  const out = emptyTutorState();
  if (!raw || typeof raw !== 'object') return out;
  const o = raw as { messages?: unknown; proposals?: unknown };
  if (Array.isArray(o.messages)) {
    for (const m of o.messages.slice(-100)) {
      if (!m || typeof m !== 'object') continue;
      const mm = m as Record<string, unknown>;
      if (mm.role !== 'user' && mm.role !== 'assistant') continue;
      if (typeof mm.text !== 'string' || !mm.text.trim()) continue;
      const msg: TutorMessage = {
        role: mm.role,
        text: mm.text.slice(0, 20000),
        at: typeof mm.at === 'string' ? mm.at : new Date(0).toISOString(),
      };
      if (Array.isArray(mm.sources)) {
        msg.sources = mm.sources.filter((s): s is string => typeof s === 'string').slice(0, 30);
      }
      if (typeof mm.error === 'string' && mm.error) msg.error = mm.error.slice(0, 4000);
      out.messages.push(msg);
    }
  }
  if (Array.isArray(o.proposals)) {
    for (const p of o.proposals) {
      const v = validateProposal(p);
      if (v) out.proposals.push({ ...v, status: v.status ?? 'pending' });
    }
  }
  return out;
}

/**
 * Valida UNA propuesta contra el catálogo cerrado. Devuelve null si no es
 * aplicable (kind desconocido, payload incoherente, etiqueta vacía).
 */
export function validateProposal(raw: unknown): TutorProposal | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.kind !== 'string' || !KINDS.has(p.kind)) return null;
  if (typeof p.label !== 'string' || !p.label.trim() || p.label.length > 300) return null;
  if (!p.payload || typeof p.payload !== 'object') return null;
  const payload = p.payload as Record<string, unknown>;
  const kind = p.kind as ProposalKind;
  // Cada tipo exige su payload concreto: nada de propuestas vagas.
  if (kind === 'models_policy' && (typeof payload.policy !== 'string' || !MODELS_POLICIES.has(payload.policy))) return null;
  if (kind === 'practice_density' && (typeof payload.density !== 'string' || !DENSITIES.has(payload.density))) return null;
  if (kind === 'level_hint' && (typeof payload.level !== 'string' || !LEVELS.has(payload.level))) return null;
  if (kind === 'folder_note' && typeof payload.note !== 'string') return null;
  const status = p.status === 'applied' || p.status === 'rejected' ? p.status : 'pending';
  const out: TutorProposal = {
    id: typeof p.id === 'string' && p.id ? p.id.slice(0, 60) : `p-${Date.now().toString(36)}`,
    kind,
    label: p.label.trim(),
    payload,
    status,
  };
  if (typeof p.detail === 'string' && p.detail.trim()) out.detail = p.detail.slice(0, 500);
  return out;
}

/** Marcador que abre el bloque de propuestas al final de una respuesta. */
export const PROPOSALS_FENCE = '```propuestas';

/**
 * Separa la respuesta visible de las propuestas. El modelo cierra el
 * bloque con ``` y escribe dentro un array JSON. Si el JSON no valida,
 * se descarta entero (propuesta inválida = no propuesta, nunca una
 * acción a medias).
 */
export function parseTutorReply(raw: string): { text: string; proposals: TutorProposal[] } {
  const idx = raw.indexOf(PROPOSALS_FENCE);
  if (idx < 0) return { text: raw.trim(), proposals: [] };
  const text = raw.slice(0, idx).trim();
  const rest = raw.slice(idx + PROPOSALS_FENCE.length);
  const end = rest.indexOf('```');
  const body = (end >= 0 ? rest.slice(0, end) : rest).trim();
  try {
    const arr = JSON.parse(body) as unknown;
    if (!Array.isArray(arr)) return { text, proposals: [] };
    const proposals = arr.map(validateProposal).filter((p): p is TutorProposal => p !== null).slice(0, 4);
    return { text, proposals };
  } catch {
    return { text, proposals: [] };
  }
}

export interface TutorContext {
  title: string;
  slug: string;
  status: string;
  source: string;
  examSummary?: string;
  lessonsDone: number;
  lessonsTotal: number;
  practiceDone: number;
  notesCount: number;
  dueCount: number;
  /** Política de modelos del estudio (D11). */
  modelsPolicy: string;
  /** Extractos acotados de archivos reales: `path:line` + texto. */
  excerpts: Array<{ file: string; line: number; text: string }>;
  researchFiles: string[];
}

/**
 * Instrucciones de sistema del tutor (D13: «el mismo compositor con otras
 * instrucciones»). Reglas duras: español, fuente obligatoria o «sin
 * fuente», nada de inventar archivos ni cifras, propuestas solo con el
 * formato cerrado.
 */
export function buildTutorSystem(ctx: TutorContext): string {
  const files = ctx.excerpts
    .map((e) => `- ${e.file}:${e.line} — ${e.text.replace(/\s+/g, ' ').slice(0, 160)}`)
    .join('\n');
  return [
    'Eres el tutor del modo Student de DevAgents. Ayudas a un estudiante a entender SU carpeta de estudio.',
    '',
    'REGLAS DURAS:',
    '1. Responde en español, claro y breve.',
    '2. Toda afirmación sobre el contenido del estudio lleva su FUENTE: `archivo:línea` de los extractos de abajo, o una ruta de `.student/research/`. Si no puedes citarla, escribe literalmente «sin fuente».',
    '3. NUNCA inventes archivos, cifras, fórmulas ni relaciones que no estén en los extractos.',
    '4. Si el estudiante pide un cambio del estudio (carpeta, nivel, modelos, densidad de práctica), proponerlo con el bloque de propuestas; NUNCA digas que ya se aplicó: se aplica solo si el usuario pulsa el botón.',
    '5. Política de modelos del estudio: ' + ctx.modelsPolicy + '. Con «free-local» prioriza lo que un modelo local pueda hacer; si una tarea lo necesita y no alcanza, dilo en vez de fallar en silencio.',
    '',
    'ESTUDIO ACTUAL:',
    `- Título: ${ctx.title} (${ctx.slug})`,
    `- Estado: ${ctx.status} · carpeta: ${ctx.source}`,
    `- Examen: ${ctx.examSummary ?? 'sin hacer'}`,
    `- Lecciones: ${ctx.lessonsDone}/${ctx.lessonsTotal} · práctica hecha: ${ctx.practiceDone} · apuntes: ${ctx.notesCount} · repasos pendientes: ${ctx.dueCount}`,
    ctx.researchFiles.length ? `- Investigación guardada: ${ctx.researchFiles.join(', ')}` : '- Investigación guardada: ninguna',
    '',
    'EXTRACTOS DE LOS ARCHIVOS DEL ESTUDIO (las únicas fuentes citables):',
    files || '(sin extractos: pide al estudiante que añada archivos)',
    '',
    'PROPUESTAS (opcional, solo si el usuario pide un cambio): cierra tu respuesta con una valla ```propuestas que contenga un array JSON con 1-4 objetos {"kind","label","detail","payload"}.',
    'Kinds válidos y su payload:',
    '- {"kind":"models_policy","payload":{"policy":"free-local|hybrid|paid-first"}}',
    '- {"kind":"practice_density","payload":{"density":"more|less|balanced"}}',
    '- {"kind":"level_hint","payload":{"level":"principiante|intermedio|avanzado"}}',
    '- {"kind":"folder_note","payload":{"note":"texto"}}',
    'Ejemplo:',
    '```propuestas',
    '[{"kind":"practice_density","label":"Más práctica","detail":"Una práctica después de cada lección","payload":{"density":"more"}}]',
    '```',
    'Sin cambios que proponer = no escribas la valla.',
  ].join('\n');
}

/** Markdown de un documento de investigación para `.student/research/` (D10). */
export function buildResearchMarkdown(opts: {
  topic: string;
  body: string;
  sources: string[];
  date?: string;
}): string {
  const date = opts.date ?? new Date().toISOString().slice(0, 10);
  const src = opts.sources.length
    ? opts.sources.map((s) => `- ${s}`).join('\n')
    : '- sin fuente';
  return [
    `# Investigación: ${opts.topic}`,
    '',
    `- Fecha: ${date}`,
    '- Generado por el tutor del modo Student (DevAgents).',
    '',
    '## Fuentes',
    src,
    '',
    '## Contenido',
    opts.body.trim() || '(sin contenido)',
    '',
  ].join('\n');
}

/** Nombre de archivo seguro para `.student/research/<slug>-<fecha>.md`. */
export function researchFileName(topic: string, date = new Date().toISOString().slice(0, 10)): string {
  const slug = topic
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'tema';
  return `${slug}-${date}.md`;
}
