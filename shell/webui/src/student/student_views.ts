import { escapeAttribute as attr, escapeText as esc } from '../design/html';
import type { ExamResult, ExamTopic, MasteryLabel } from './student_exam';
import { evalExpr, type ExprResult, type LabSource, type LabVar, type StudentLab } from './student_lab';
import { STEP_KIND_LABEL, type StudentLesson } from './student_lesson';
import type { PracticeCheck, PracticeExercise, PracticeVerdict } from './student_practice';
import { GRADE_LABEL, type SrsCard, type SrsGrade } from './student_srs';

const MASTERY = {
  sabes: ['Sabes', 'ok'],
  reforzar: ['Por reforzar', 'warn'],
  nuevo: ['Nuevo', 'bad'],
  'sin-evaluar': ['Sin evaluar', 'neutral'],
} as const satisfies Record<MasteryLabel, readonly [string, string]>;

function percent(score: number): number {
  return Number.isFinite(score) ? Math.round(100 * Math.max(0, Math.min(1, score))) : 0;
}

function meter(score: number, label: string): string {
  return `<meter class="stv-meter" min="0" max="100" value="${percent(score)}" aria-label="${attr(label)}"></meter>`;
}

function sourceHtml(source: LabSource): string {
  return `<cite class="stv-source" title="${attr(source.quote)}">${esc(source.file)}${source.line === undefined ? '' : `:${esc(source.line)}`}</cite>`;
}

export function examResultHtml(result: ExamResult, topics: ExamTopic[]): string {
  const mastery = new Map(result.topics.map((entry) => [entry.topicId, entry]));
  const rows = topics.map((topic) => ({ topic, entry: mastery.get(topic.id) }));
  const summary = Object.entries(MASTERY).map(([key, [label, tone]]) => {
    const count = rows.filter(({ entry }) => (entry?.label ?? 'sin-evaluar') === key).length;
    return `<span class="stv-pill stv-${tone}">${count} · ${label}</span>`;
  }).join('');
  return `<section class="stv-card stv-exam">
    <header><h2>Resultado del examen de nivel</h2><p class="stv-muted">${esc(result.questionCount)} preguntas · ${rows.length} temas</p></header>
    <div class="stv-actions">${summary}</div>
    <ul class="stv-mastery">${rows.map(({ topic, entry }) => {
      const [label, tone] = MASTERY[entry?.label ?? 'sin-evaluar'];
      const score = entry?.score;
      const evaluated = score != null && entry?.label !== 'sin-evaluar';
      return `<li class="stv-${tone}"><b>${esc(topic.title)}</b>${evaluated ? meter(score, topic.title) : '<span class="stv-unevaluated" aria-hidden="true"></span>'}
        <span>${label}${evaluated ? ` · ${percent(score)} %` : ''}</span></li>`;
    }).join('')}</ul>
    <div class="stv-callout"><h3>TU RUTA</h3>
      ${result.plan.length ? `<ol>${result.plan.map((item) => `<li><b>${esc(item.title)}</b> · ${esc(item.reason)}</li>`).join('')}</ol>` : '<p>El diagnóstico no dejó lecciones pendientes.</p>'}
    </div>
    <div class="stv-actions"><button type="button" class="btn btn--primary" data-st-goto="route">Ir a tu ruta</button><button type="button" class="btn" data-st="exam-restart">Repetir examen</button></div>
  </section>`;
}

/** Medidas fijas del diagrama de la lección (ronda 4: no se escala con el panel). */
const NODE_W = 144;
const NODE_H = 62;
/** Separación mínima entre columnas (caja de 144 + 28 de flecha). */
const COL_GAP = 172;
/** Separación máxima: con sitio de sobra, el flujo se reparte hasta aquí para llenar el lienzo. */
const COL_SPREAD = 240;
const ROW_GAP = 104;

/**
 * Diagrama de la lección. Ronda 4 (maqueta del 24-nov): las cajas y la letra
 * tienen tamaño fijo y el SVG se dibuja a su tamaño real, centrado en el lienzo;
 * si el ancho disponible no alcanza para el flujo en horizontal, se dibuja en
 * vertical (por capas de arriba abajo). Nunca se encoge la letra para que quepa.
 */
function lessonDiagram(lesson: StudentLesson, index: number, playing: boolean, avail: number): string {
  const step = lesson.steps[index];
  const visible = new Set(step.nodes);
  const active = new Set(step.edgeIdx);
  const flow = new Set(step.flow);
  const layer = new Map(lesson.nodes.map((node) => [node.id, 0]));
  const incoming = new Map(lesson.nodes.map((node) => [node.id, 0]));
  const outgoing = new Map(lesson.nodes.map((node) => [node.id, [] as string[]]));
  for (const [from, to] of lesson.edges) {
    outgoing.get(from)?.push(to);
    incoming.set(to, (incoming.get(to) ?? 0) + 1);
  }
  const placed = new Set<string>();
  const queue = lesson.nodes.filter((node) => incoming.get(node.id) === 0).map((node) => node.id);
  for (const id of queue) {
    placed.add(id);
    for (const target of outgoing.get(id) ?? []) {
      layer.set(target, Math.max(layer.get(target) ?? 0, (layer.get(id) ?? 0) + 1));
      const remaining = (incoming.get(target) ?? 1) - 1;
      incoming.set(target, remaining);
      if (remaining === 0) queue.push(target);
    }
  }
  // D3: un ciclo en `edges` deja nodos que el Kahn nunca alcanza — sin este
  // paso caen todos a la capa 0 y se apilan con las raices del diagrama. Se
  // colocan en capas crecientes rompiendo el ciclo por orden de declaracion.
  for (const node of lesson.nodes) {
    if (placed.has(node.id)) continue;
    let base = -1;
    for (const [from, to] of lesson.edges) {
      if (to === node.id && placed.has(from)) base = Math.max(base, layer.get(from) ?? 0);
    }
    if (base < 0) base = Math.max(0, ...layer.values());
    layer.set(node.id, base + 1);
    placed.add(node.id);
  }
  const columns = new Map<number, string[]>();
  for (const [id, depth] of layer) {
    const column = columns.get(depth) ?? [];
    column.push(id);
    columns.set(depth, column);
  }
  const depths = Math.max(0, ...columns.keys()) + 1;
  const breadth = Math.max(1, ...Array.from(columns.values(), (column) => column.length));
  const room = Number.isFinite(avail) && avail > 0 ? avail : 900;
  const horizontal = depths * COL_GAP <= room || depths <= breadth;
  const width = horizontal
    ? Math.max(NODE_W + 40, depths * COL_GAP, Math.min(room, depths * COL_SPREAD))
    : Math.max(NODE_W + 40, breadth * (NODE_W + 26));
  const height = horizontal ? Math.max(NODE_H + 60, breadth * 94) : Math.max(NODE_H + 60, depths * ROW_GAP);
  const positions = new Map<string, { x: number; y: number }>();
  for (const [depth, column] of columns) {
    column.forEach((id, i) => positions.set(id, horizontal
      ? { x: depths > 1 ? 90 + depth * (width - 180) / (depths - 1) : width / 2, y: height * (i + 0.5) / column.length }
      : { x: width * (i + 0.5) / column.length, y: depths > 1 ? 50 + depth * (height - 100) / (depths - 1) : height / 2 }));
  }
  const edges = lesson.edges.map(([from, to], i) => {
    const a = positions.get(from);
    const b = positions.get(to);
    if (!a || !b) return '';
    let path: string;
    if (horizontal) {
      if (a.x === b.x) {
        const start = a.x + 72;
        path = `M${start} ${a.y - 8} C${start + 44} ${a.y - 45},${start + 44} ${b.y + 45},${start} ${b.y + 8}`;
      } else {
        const direction = Math.sign(b.x - a.x);
        const start = a.x + direction * 72;
        const end = b.x - direction * 78;
        const middle = (start + end) / 2;
        path = `M${start} ${a.y} C${middle} ${a.y},${middle} ${b.y},${end} ${b.y}`;
      }
    } else if (a.y === b.y) {
      const start = a.y + 31;
      path = `M${a.x - 8} ${start} C${a.x - 45} ${start + 40},${b.x + 45} ${start + 40},${b.x + 8} ${start}`;
    } else {
      const direction = Math.sign(b.y - a.y);
      const start = a.y + direction * 31;
      const end = b.y - direction * 37;
      const middle = (start + end) / 2;
      path = `M${a.x} ${start} C${a.x} ${middle},${b.x} ${middle},${b.x} ${end}`;
    }
    const moving = flow.has(i);
    const dim = step.edgeIdx && !active.has(i) && !moving;
    return `<path class="stv-edge${moving ? ' stv-flow' : ''}${dim ? ' stv-dim' : ''}" d="${path}" marker-end="url(#stv-lesson-arrow)"/>
      ${moving ? `<circle class="stv-packet" r="5" style="offset-path:path('${path}');animation-delay:${-(i % 5) * 0.23}s"></circle>` : ''}`;
  }).join('');
  return `<div class="stv-diagram-scroll" data-stv-orient="${horizontal ? 'h' : 'v'}"><svg class="stv-diagram${playing ? ' stv-playing' : ''}" width="${Math.round(width)}" height="${Math.round(height)}" viewBox="0 0 ${Math.round(width)} ${Math.round(height)}" role="img" aria-label="Diagrama de la lección">
    <defs><marker id="stv-lesson-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path class="stv-arrow" d="M0 0L10 5L0 10Z"/></marker></defs>
    ${edges}${lesson.nodes.map((node) => {
      const point = positions.get(node.id)!;
      return `<g class="stv-diagram-node${visible.size && !visible.has(node.id) ? ' stv-dim' : ''}" transform="translate(${point.x} ${point.y})">
        <title>${esc(node.label)}${node.sub ? ` · ${esc(node.sub)}` : ''}</title><rect x="-72" y="-31" width="${NODE_W}" height="${NODE_H}" rx="12"/>
        <foreignObject x="-67" y="-28" width="134" height="56"><div xmlns="http://www.w3.org/1999/xhtml"><b>${esc(node.label)}</b>${node.sub ? `<small>${esc(node.sub)}</small>` : ''}</div></foreignObject></g>`;
    }).join('')}
  </svg></div>`;
}

function lessonBody(text: string): string {
  // Delimitadores del documento de lección. El contenido de cada tramo se escapa.
  return text.split(/(```[\s\S]*?```|`[^`\n]+`|\*\*[^*\n]+\*\*)/).map((part, index) => {
    if (index % 2 === 0) return esc(part).replace(/\r?\n/g, '<br>');
    if (part.startsWith('```')) return `<pre>${esc(part.slice(3, -3).replace(/^\r?\n/, ''))}</pre>`;
    if (part.startsWith('`')) return `<code>${esc(part.slice(1, -1))}</code>`;
    return `<b>${esc(part.slice(2, -2))}</b>`;
  }).join('');
}

/** Archivo leído para la lección (lo que el modelo vio). */
export interface LessonSourceFile { path: string; content: string }

const normPath = (p: string) => p.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase();

/**
 * «En tus fuentes» (ronda 4): el archivo que cita el paso, con su línea
 * resaltada. La línea sale de la cita del paso (`source.line`) o, si no la
 * trae, de buscar la frase citada en el archivo. Si el archivo no está entre
 * los leídos o la cita no aparece, se dice; no se inventa una línea.
 */
export function lessonSourceExcerpt(source: { file: string; quote?: string; line?: number } | undefined, files: LessonSourceFile[], around = 6): { file: string; start: number; lines: string[]; hl: number; found: 'line' | 'quote' | 'none' | 'missing' } | null {
  if (!source?.file) return null;
  const want = normPath(source.file);
  const f = files.find((x) => normPath(x.path) === want) ?? files.find((x) => normPath(x.path).endsWith('/' + want) || want.endsWith('/' + normPath(x.path)));
  if (!f) return { file: source.file, start: 1, lines: [], hl: -1, found: 'missing' };
  const all = f.content.replace(/\r\n/g, '\n').split('\n');
  let hl = -1;
  let found: 'line' | 'quote' | 'none' = 'none';
  if (Number.isInteger(source.line) && source.line! >= 1 && source.line! <= all.length) {
    hl = source.line! - 1;
    found = 'line';
  } else if (source.quote && source.quote.trim()) {
    const q = source.quote.trim().slice(0, 60).toLowerCase();
    hl = all.findIndex((l) => l.toLowerCase().includes(q));
    if (hl >= 0) found = 'quote';
  }
  const center = hl >= 0 ? hl : 0;
  const start = Math.max(0, center - around);
  const end = Math.min(all.length, center + around + 1);
  return { file: f.path, start: start + 1, lines: all.slice(start, end), hl: hl >= 0 ? hl + 1 : -1, found };
}

function sourcePanelHtml(source: { file: string; quote?: string; line?: number } | undefined, files: LessonSourceFile[]): string {
  const ex = lessonSourceExcerpt(source, files);
  if (!ex) return '';
  const head = `<div class="stv-src-head"><b>En tus fuentes</b><span class="stv-source" title="${attr(ex.file)}">${esc(ex.file)}${ex.hl > 0 ? `:${ex.hl}` : ''}</span></div>`;
  if (ex.found === 'missing') return `<section class="stv-card stv-src">${head}<p class="stv-muted">El archivo citado no está entre los que se leyeron para esta lección.</p></section>`;
  const lines = ex.lines.map((l, i) => {
    const n = ex.start + i;
    return `<span class="stv-src-ln${n === ex.hl ? ' is-hl' : ''}"><i>${n}</i>${esc(l) || ' '}</span>`;
  }).join('');
  return `<section class="stv-card stv-src">${head}<pre class="stv-src-code">${lines}</pre>
    ${ex.found === 'none' ? '<p class="stv-muted" style="margin:6px 0 0">La cita no indica línea y su frase no aparece tal cual: se muestra el principio del archivo.</p>' : ''}</section>`;
}

export function lessonHtml(args: { lesson: StudentLesson; step: number; playing: boolean; genBy: string; crumb: string; files?: LessonSourceFile[]; width?: number }): string {
  const { lesson, playing, genBy, crumb } = args;
  const total = lesson.steps.length;
  if (!total) return '<section class="stv-card"><p role="alert">La lección no tiene pasos.</p><button type="button" class="btn" data-st="lesson-close">Volver a la ruta</button></section>';
  const index = Math.min(total - 1, Math.max(0, Number.isFinite(args.step) ? Math.trunc(args.step) : 0));
  const step = lesson.steps[index];
  const learned = new Set(lesson.steps.slice(0, index + 1).map((item) => item.learn));
  const counters = lesson.nodes.filter((node) => node.sub && (!step.nodes?.length || step.nodes.includes(node.id)));
  const stateOf = (i: number) => (i < index ? 'hecho' : i === index ? 'ahora' : 'después');
  return `<div class="stv-lesson stv-full">
    <div class="stv-lmain">
      <header class="stv-lhead"><div class="stv-lhead-t"><p class="stv-muted">${esc(crumb)}</p><h2>${esc(lesson.title)}</h2>
        ${lesson.subtitle ? `<p class="stv-muted">${esc(lesson.subtitle)}</p>` : ''}</div>
        <div class="stv-lhead-r"><span class="stv-pill">${total} pasos</span>${lesson.minutes ? `<span class="stv-pill">${esc(lesson.minutes)} min</span>` : ''}
          <button type="button" class="btn" data-st="lesson-close" title="Volver a la ruta (la lección sigue abierta en Aprender)">← Ruta</button></div></header>
      <div class="stv-counters">${counters.map((node) => labReading(node.label, node.sub ?? '')).join('')}${labReading('Paso', `${index + 1} / ${total}`)}</div>
      <section class="stv-stage">
        ${lessonDiagram(lesson, index, playing, args.width ?? 900)}
        <p class="stv-subtitle">${esc(step.subtitle ?? step.title)}</p>
        <div class="stv-legend"><span>Conexión</span><span>Dato que viaja</span></div>
      </section>
      <section class="stv-stepper">
        <div class="stv-stepper-top"><b class="stv-k">EN ESTA LECCIÓN</b>${meter((index + 1) / total, 'Progreso de la lección')}<span class="stv-muted">Paso ${index + 1} de ${total}</span>
          <span class="stv-muted stv-keys"><kbd>←</kbd> <kbd>→</kbd> paso · <kbd>R</kbd> repite · <kbd>Espacio</kbd> reproduce o pausa</span>
          <span class="stv-controls-btns"><button type="button" class="btn btn--primary" data-st="lesson-play" aria-pressed="${playing}">${playing ? 'Pausa' : '▶ Reproducir'}</button>
          <button type="button" class="btn" data-st="lesson-repeat">Repetir</button></span></div>
        <nav class="stv-step-list" aria-label="Pasos de la lección">
          ${lesson.steps.map((item, i) => `<button type="button" class="stv-st${i < index ? ' stv-step-done' : i === index ? ' is-on' : ''}" data-st-lstep="${i}"${i === index ? ' aria-current="step"' : ''}><b>${i < index ? '✓' : i + 1}</b><span>${esc(item.title)}</span></button>`).join('')}
        </nav>
      </section>
    </div>
    <aside class="stv-laside">
      <section class="stv-card stv-lstep"><div class="stv-between"><span data-stv-step="${index}">Paso ${index + 1} / ${total}</span><span class="stv-pill stv-info">${STEP_KIND_LABEL[step.kind]}</span></div>
        <h3>${esc(step.title)}</h3><div class="stv-lesson-text">${lessonBody(step.text)}</div>
        ${step.key ? `<div class="stv-callout"><h4>Idea clave</h4><p>${esc(step.key)}</p></div>` : ''}
        ${step.changes?.length ? `<div class="stv-changes"><h4>Qué cambió</h4><ul>${step.changes.map(([sign, value]) =>
          `<li class="${sign === '+' ? 'stv-ok' : 'stv-warn'}"><span aria-hidden="true">${sign === '+' ? '+' : '~'}</span> ${esc(value)}</li>`).join('')}</ul></div>` : ''}
        ${step.question ? `<fieldset class="stv-question"><legend>${esc(step.question.p)}</legend>${step.question.options.map((option, i) =>
          `<label class="st-q-opt" data-st-q="${i}"><input type="radio" name="stq"${i === step.question?.r ? ' data-right="1"' : ''}> ${esc(option)}</label>`).join('')}</fieldset>` : ''}
        <div class="stv-between"><button type="button" class="btn" data-st="lesson-prev"${index === 0 ? ' disabled' : ''}>← Atrás</button>
          <button type="button" class="btn btn--primary" data-st="lesson-next">${index === total - 1 ? 'Marcar como hecha' : `Siguiente: ${esc(lesson.steps[index + 1].title)} →`}</button></div>
      </section>
      ${sourcePanelHtml(step.source ?? lesson.source, args.files ?? [])}
      <section class="stv-card stv-where"><h3>Dónde estás</h3>
        <ul class="stv-where-list">${lesson.steps.map((item, i) => `<li class="${i === index ? 'is-now' : ''}"><span>${esc(item.title)}</span><em>${stateOf(i)}</em></li>`).join('')}</ul>
        ${lesson.learn.length ? `<h4 class="stv-k" style="margin:10px 0 4px">Aprenderás</h4><ul class="stv-learn">${lesson.learn.map((item, i) =>
          `<li${learned.has(i) ? ' class="stv-learn-done"' : ''}><span aria-label="${learned.has(i) ? 'Visto' : 'Pendiente'}">${learned.has(i) ? '✓' : '○'}</span> ${esc(item)}</li>`).join('')}</ul>` : ''}</section>
      <section class="stv-card stv-ask"><div><b>¿No te queda claro?</b><p class="stv-muted" style="margin:2px 0 0">Pregúntale al tutor: lo explica con tus fuentes.</p></div>
        <button type="button" class="btn" data-st-ask-open="${attr(`No entiendo el paso «${step.title}» de la lección «${lesson.title}». Explícamelo de otra forma, con un ejemplo, citando las fuentes.`)}">No lo entiendo: explícamelo</button></section>
      ${genBy ? `<p class="stv-muted stv-genby">${esc(genBy)}${/· guardada$/.test(genBy) ? ' <button type="button" class="stv-linkbtn" data-st="lesson-regen" title="Pide al modelo una versión nueva de esta lección y la guarda en lugar de la anterior">Escribirla de nuevo</button>' : ''}</p>` : ''}
    </aside>
  </div>`;
}

const PRACTICE_KIND = { code: 'Código', order: 'Ordenar', numeric: 'Cálculo', case: 'Caso', written: 'Respuesta escrita' };
const VERDICT = {
  correct: ['Correcto', 'ok'], partial: ['Parcial', 'warn'], wrong: ['Requiere corrección', 'bad'],
  'needs-audit': ['Pendiente de auditoría', 'warn'], unavailable: ['Revisión no disponible', 'neutral'],
};

type ReviewCheck = PracticeCheck & { line?: number; hint?: string };
type PracticeViewReview = {
  verdict: PracticeVerdict; auditLabel: string; checks: ReviewCheck[]; explanation: string;
};

function reviewCheckHtml(check: ReviewCheck): string {
  const line = check.line ?? Number(check.detail?.match(/\b(?:l[ií]nea|line)\s+(\d+)\b/i)?.[1]);
  const status = check.ok === true ? ['✓', 'ok', 'Superada'] : check.ok === false ? ['✕', 'bad', 'Fallida'] : ['?', 'neutral', 'Sin verificar'];
  const lineHtml = check.ok === false && Number.isSafeInteger(line) && line > 0 ? `<b>Línea ${line}.</b> ` : '';
  return `<li class="stv-check stv-${status[1]}"><span aria-label="${status[2]}">${status[0]}</span><div>
    ${lineHtml}<b>${esc(check.label)}</b>${check.detail ? `<p>${esc(check.detail)}</p>` : ''}
    ${check.hint ? `<p><b>Pista.</b> ${esc(check.hint)}</p>` : ''}
  </div></li>`;
}

function practiceAnswer(args: {
  exercise: PracticeExercise; code: string; order?: string[]; numeric?: string; answerText?: string;
}): string {
  const { exercise, code, order = [], numeric = '', answerText = '' } = args;
  if (exercise.kind === 'code') {
    const lines = code.split(/\r\n|\r|\n/);
    return `<div class="stv-code-editor"><pre class="stv-gutter" aria-hidden="true">${lines.map((_, i) => i + 1).join('\n')}</pre><textarea data-st="practice-code" aria-label="Código del ejercicio" spellcheck="false" autocapitalize="off" wrap="off" rows="12">\n${esc(code)}</textarea></div>`;
  }
  if (exercise.kind === 'numeric') {
    return `<label class="stv-stack">Tu resultado numérico<input class="input" inputmode="decimal" data-st-practice-num value="${attr(numeric)}"></label>`;
  }
  if (exercise.kind === 'order') {
    const options = [...(exercise.orderItems ?? [])];
    const seed = Array.from(exercise.id).reduce((hash, c) => (hash * 31 + c.charCodeAt(0)) >>> 0, 7);
    for (let i = options.length - 1; i > 0; i--) {
      const j = (seed + i * 13) % (i + 1);
      [options[i], options[j]] = [options[j], options[i]];
    }
    if (options.length > 1 && options.every((item, i) => item === exercise.orderItems?.[i])) {
      options.push(options.shift()!);
    }
    return `<div class="stv-stack"><span>Tu orden</span><div class="stv-actions">
      ${order.map((item, i) => `<button type="button" class="btn" data-stp-order="${attr(item)}">${i + 1}. ${esc(item)}</button>`).join('') || '<span class="stv-muted">Elige los pasos en orden.</span>'}</div>
      <span>Disponibles</span><div class="stv-actions">
      ${options.filter((item) => !order.includes(item)).map((item) => `<button type="button" class="btn" data-stp-order-add="${attr(item)}">${esc(item)}</button>`).join('')}</div></div>`;
  }
  return `<label class="stv-stack">${exercise.kind === 'case' ? 'Tu caso y su explicación' : 'Tu respuesta con tus palabras'}
    <textarea class="textarea" data-st-practice-text rows="6">\n${esc(answerText)}</textarea></label>`;
}

export function practiceHtml(args: {
  exercise: PracticeExercise; code: string; review: PracticeViewReview | null; hintsShown: number; busy: boolean;
  msg: string; genBy: string; order?: string[]; numeric?: string; answerText?: string; solutionSeen?: boolean;
}): string {
  const { exercise, review, hintsShown, busy, msg, genBy, solutionSeen } = args;
  const isCode = exercise.kind === 'code';
  const tests = exercise.code?.tests;
  const verdict = review ? VERDICT[review.verdict] : null;
  const disabled = busy ? ' disabled' : '';
  const hints = exercise.hints.slice(0, hintsShown);
  return `<div class="stv-practice${isCode ? ' stv-practice-code' : ''}">
    <section class="stv-card stv-practice-prompt">
      <button type="button" class="btn" data-st="practice-back">← Práctica</button>
      <div><span class="stv-pill stv-info">${PRACTICE_KIND[exercise.kind]}</span><h2>${esc(exercise.topic)}</h2></div>
      <p class="stv-preserve">${esc(exercise.statement)}</p>
      ${exercise.source ? `<p>Basado en ${sourceHtml(exercise.source)}</p>` : ''}
      ${tests?.length ? `<div><h3>Pruebas del ejercicio</h3><ul>${tests.map((test) => `<li><code>${esc(test.label)}</code></li>`).join('')}</ul></div>` : ''}
      ${genBy ? `<p class="stv-muted">${esc(genBy)}</p>` : ''}
    </section>
    <section class="stv-card stv-practice-answer">
      <h3>${isCode ? 'Editor de código' : 'Respuesta'}</h3>
      ${exercise.code?.file && isCode ? `<p class="stv-muted"><code>${esc(exercise.code.file)}</code></p>` : ''}
      ${practiceAnswer(args)}
      <div class="stv-actions">
        ${isCode ? `<button type="button" class="btn" data-st="practice-run"${disabled}>▶ Ejecutar</button>` : ''}
        <button type="button" class="btn btn--primary" data-st="practice-submit"${disabled}>Entregar para revisión</button>
        ${isCode && exercise.code?.file ? '<button type="button" class="btn" data-st="practice-open">Abrir en el editor</button>' : ''}
      </div>
      ${busy || msg ? `<p class="stv-console" role="status">${esc(msg || 'Revisión en curso…')}</p>` : ''}
    </section>
    <section class="stv-card stv-practice-review"><h3>Revisión</h3>
      ${review && verdict ? `<div class="stv-actions"><span class="stv-pill stv-${verdict[1]}">${verdict[0]}</span>
        <span class="stv-pill ${review.auditLabel === 'sin auditar' ? 'stv-warn' : ''}">Auditor: ${esc(review.auditLabel)}</span></div>
        ${review.explanation ? `<p class="stv-preserve">${esc(review.explanation)}</p>` : ''}
        <ul class="stv-checks">${review.checks.map(reviewCheckHtml).join('')}</ul>` : '<p class="stv-muted">Sin entrega todavía.</p>'}
      ${hints.map((hint, i) => `<p class="stv-callout"><b>Pista ${i + 1}.</b> ${esc(hint)}</p>`).join('')}
      <div class="stv-actions">
        ${exercise.hints.length > hintsShown ? `<button type="button" class="btn" data-st="practice-hint">${hintsShown ? 'Otra pista' : 'Ver pista'} (${hintsShown + 1}/${exercise.hints.length})</button>` : ''}
        ${exercise.solution && !solutionSeen ? '<button type="button" class="btn" data-st="practice-solution">Ver solución</button>' : ''}
      </div>
      ${exercise.solution && solutionSeen ? `<div class="stv-callout"><h4>Solución</h4><pre>${esc(exercise.solution)}</pre></div>` : ''}
    </section>
  </div>`;
}

const LAB_KIND = {
  formula: 'Fórmula con controles', timeline: 'Causas y efectos', system: 'Simulador de un sistema',
  run: 'Ejecutar código', canvas: 'Canvas',
};

function labValues(type: StudentLab['type'], sliders: LabVar[], vars: Record<string, number>): Record<string, number> {
  return Object.fromEntries(sliders.map((v) => {
    const qualified = `${type}:${v.key}`;
    const value = Object.prototype.hasOwnProperty.call(vars, qualified) ? vars[qualified]
      : Object.prototype.hasOwnProperty.call(vars, v.key) ? vars[v.key] : v.value;
    return [v.key, Number.isFinite(value) ? Math.min(v.max, Math.max(v.min, value)) : v.value];
  }));
}

function labSliders(lab: StudentLab, sliders: LabVar[], values: Record<string, number>): string {
  return sliders.map((v) => `<label class="stv-slider"><span>${esc(v.label)}</span>
    <input type="range" min="${attr(v.min)}" max="${attr(v.max)}" step="${lab.type === 'system' ? '1' : 'any'}"
      value="${attr(values[v.key])}" data-lab-var="${attr(v.key)}" data-lab-type="${attr(lab.type)}">
    <output>${esc(values[v.key])}</output></label>`).join('');
}

function labChart(expr: string, first: LabVar, values: Record<string, number>, result: ExprResult): { html: string; scale: number } {
  const samples = Array.from({ length: 49 }, (_, i) => {
    const t = i / 48;
    return evalExpr(expr, { ...values, [first.key]: first.min * (1 - t) + first.max * t });
  });
  const valid = samples.flatMap((sample) => sample.ok ? [sample.value] : []);
  if (result.ok) valid.push(result.value);
  if (!valid.length) return { html: '<p class="stv-muted">La fórmula no produce valores en el intervalo mostrado.</p>', scale: 1 };
  const scale = Math.max(1, ...valid.map(Math.abs));
  const min = Math.min(0, ...valid) / scale;
  const max = Math.max(0, ...valid) / scale;
  const chartY = (value: number) => 152 - 140 * (max === min ? 0.5 : (value / scale - min) / (max - min));
  const xScale = Math.max(1, Math.abs(first.min), Math.abs(first.max));
  const xMin = first.min / xScale;
  const xMax = first.max / xScale;
  const activeX = 12 + 616 * (xMax === xMin ? 0.5 : (values[first.key] / xScale - xMin) / (xMax - xMin));
  let startsPath = true;
  const path = samples.map((sample, i) => {
    if (!sample.ok) {
      startsPath = true;
      return '';
    }
    const command = startsPath ? 'M' : 'L';
    startsPath = false;
    return `${command}${12 + 616 * i / 48} ${chartY(sample.value).toFixed(2)}`;
  }).join(' ');
  return {
    html: `<figure class="stv-chart"><svg viewBox="0 0 640 164" role="img" aria-label="${attr(`Resultado al variar ${first.label}`)}">
      <path class="stv-axis" d="M12 ${chartY(0)}H628"/>${path.trim() ? `<path class="stv-chart-line" d="${path}"/>` : ''}
      ${result.ok ? `<path class="stv-chart-guide" d="M${activeX} ${chartY(0)}V${chartY(result.value)}"/>
        <circle class="stv-chart-point" cx="${activeX}" cy="${chartY(result.value)}" r="5"><title>${esc(first.label)} = ${esc(values[first.key])} · ${esc(result.value)}</title></circle>` : ''}
      </svg><figcaption>${esc(first.label)} · ${esc(first.min)} a ${esc(first.max)}</figcaption></figure>`,
    scale,
  };
}

function labReading(label: string, value: string | number): string {
  return `<div class="stv-reading"><b>${esc(label)}</b><strong>${esc(value)}</strong></div>`;
}

export function labHtml(lab: StudentLab, state: {
  vars: Record<string, number>; causesOff: Set<string>; result: ExprResult;
}): string {
  let body: string;
  if (lab.type === 'formula') {
    const sliders = lab.vars ?? [];
    const values = labValues(lab.type, sliders, state.vars);
    const expr = lab.expr ?? '';
    const chart = sliders[0] ? labChart(expr, sliders[0], values, state.result) : null;
    body = `<div class="stv-split stv-lab-split"><div class="stv-stack"><code class="stv-expr">${esc(expr)}</code>
      ${labSliders(lab, sliders, values)}</div><div class="stv-stack">${chart?.html ?? ''}
      ${state.result.ok ? `${labReading(lab.outLabel ?? 'Resultado', Number(state.result.value.toPrecision(8)))}
        ${chart ? meter(Math.abs(state.result.value) / chart.scale, 'Magnitud del resultado en el intervalo mostrado') : ''}`
        : `<p class="stv-bad" role="alert">No se pudo evaluar la fórmula. ${esc(state.result.error)}</p>`}</div></div>`;
  } else if (lab.type === 'timeline' && lab.timeline) {
    const { events } = lab.timeline;
    const causes = new Set(events.flatMap((event) => event.causes));
    const off = new Set(events.filter((event) => state.causesOff.has(`timeline:${event.id}`) || state.causesOff.has(event.id)).map((event) => event.id));
    const unsupported = new Set<string>();
    // Un efecto sin apoyo tampoco sostiene sus efectos posteriores.
    for (let added = true; added;) {
      added = false;
      for (const event of events) {
        if (event.causes.length && !unsupported.has(event.id) && event.causes.every((id) => off.has(id) || unsupported.has(id))) {
          unsupported.add(event.id);
          added = true;
        }
      }
    }
    const titles = new Map(events.map((event) => [event.id, event.title]));
    body = `<div class="stv-split stv-lab-split"><div class="stv-stack"><h4>Causas</h4><p class="stv-muted">Desmarca una causa para ver qué efectos se quedan sin apoyo.</p>
      ${events.filter((event) => causes.has(event.id)).map((event) => `<label class="stv-toggle"><input type="checkbox" data-lab-cause="${attr(event.id)}"${off.has(event.id) ? '' : ' checked'}> ${esc(event.title)}</label>`).join('')}
      </div><ol class="stv-timeline">${events.map((event) => `<li${off.has(event.id) || unsupported.has(event.id) ? ' class="stv-unsupported"' : ''}>
        <span class="stv-muted">${esc(event.date || 'Sin fecha')}</span><b>${esc(event.title)}</b>
        ${unsupported.has(event.id) ? '<span class="stv-pill stv-warn">Sin apoyo</span>' : off.has(event.id) ? '<span class="stv-pill">Desactivada</span>' : ''}
        ${event.causes.length ? `<span class="stv-muted">Causas: ${esc(event.causes.map((id) => titles.get(id) ?? id).join(', '))}</span>` : ''}
        ${event.source ? sourceHtml(event.source) : ''}</li>`).join('')}</ol></div>`;
  } else if (lab.type === 'system' && lab.system) {
    const { sliders, source } = lab.system;
    const values = labValues(lab.type, sliders, state.vars);
    const rpm = values.rpm;
    const limit = values.lim;
    const citedLimit = sliders.find((slider) => slider.key === 'lim');
    let simulation = '<p role="alert">El simulador necesita parámetros de tráfico y límite.</p>';
    if (Number.isFinite(rpm) && Number.isFinite(limit)) {
      const served = Math.min(Math.max(0, rpm), Math.max(1, limit));
      const rejected = Math.max(0, rpm - served);
      const total = Math.max(rpm, 1);
      simulation = `<div class="stv-stack">
        ${labReading('Atendidas', served)}${meter(served / total, 'Proporción de peticiones atendidas')}
        ${labReading('Rechazadas (429)', rejected)}<div class="stv-bad">${meter(rejected / total, 'Proporción de peticiones rechazadas')}</div>
        ${labReading('Qué ve el usuario', rejected ? 'Errores 429' : 'Todas las peticiones atendidas')}</div>`;
    }
    body = `<div class="stv-split stv-lab-split"><div class="stv-stack">${labSliders(lab, sliders, values)}
      <p>Límite citado en ${sourceHtml(source)}${citedLimit ? ` · ${esc(citedLimit.value)}` : ''}</p>
      </div>${simulation}</div>`;
  } else if (lab.type === 'run' || lab.type === 'canvas') {
    const files = lab.files ?? [];
    body = files.length ? `<ul class="stv-files">${files.map((file) => `<li><span><b>${esc(file.name)}</b><br><small>${esc(file.path)}</small></span><div class="stv-actions">
      ${lab.type === 'run' && file.runner ? `<button type="button" class="btn" data-st-lab-run="${attr(file.path)}" data-st-lab-runner="${attr(file.runner)}">Ejecutar</button>` : ''}
      <button type="button" class="btn" data-st-lab-open="${attr(file.path)}">${lab.type === 'canvas' ? 'Abrir en Canvas' : 'Abrir'}</button></div></li>`).join('')}</ul>`
      : '<p class="stv-muted">Este laboratorio no tiene archivos.</p>';
  } else {
    body = '<p role="alert">Faltan los datos de este laboratorio.</p>';
  }
  return `<section class="stv-card stv-lab"><header><span class="stv-pill stv-info">${LAB_KIND[lab.type]}</span><h3>${esc(lab.title)}</h3>
    ${lab.subtitle ? `<p class="stv-muted">${esc(lab.subtitle)}</p>` : ''}</header>${body}
    ${lab.honestNote ? `<p class="stv-callout">${esc(lab.honestNote)}</p>` : ''}
    <p class="stv-muted">${lab.sources.length ? `Fuentes: ${lab.sources.map(sourceHtml).join(' · ')}` : 'Sin fuente citada.'}</p></section>`;
}

/** Color de la etiqueta de cada tipo de ficha (maqueta pág. 8). */
const FICHA_TONE: Record<string, string> = {
  FICHA: 'stv-info', 'CÁLCULO': 'stv-warn', 'MI DUDA': 'stv-neutral', RESUMEN: 'stv-ok', CHULETA: 'stv-warn', 'ERROR FRECUENTE': 'stv-bad',
};

export function notesHtml(args: {
  notes: Array<{ path: string; name: string }>;
  fichas: Array<{ kind: string; q: string; body: string; src: string; topic?: string }>;
  reviewCard: SrsCard | null | undefined; reviewRevealed: boolean; queueLen: number;
  editing: { path: string; name: string; text: string; isNew: boolean } | null;
  reviewIndex?: number; canCreate?: boolean;
  /** Maqueta pág. 8: temas con cuántas fichas tiene cada uno; pulsar filtra. */
  topics?: Array<{ id: string; title: string; count: number }>;
  topicFilter?: string | null;
  /** Herramientas propias (chuleta del tema), dentro de la columna izquierda. */
  toolsHtml?: string;
}): string {
  const { notes, fichas, reviewCard, reviewRevealed, queueLen, editing, reviewIndex, canCreate = true } = args;
  const topics = args.topics ?? [];
  const filter = args.topicFilter ?? null;
  return `<div class="stv-notes stv-split">
    <aside class="stv-stack">
      <section class="stv-card"><h3>Por tema</h3>
        <ul class="stv-topic-list">
          <li><button type="button" class="stv-topic${filter ? '' : ' is-on'}" data-st-ntopic="">Todos<span>${esc(fichas.length)}</span></button></li>
          ${topics.map((t) => `<li><button type="button" class="stv-topic${filter === t.id ? ' is-on' : ''}" data-st-ntopic="${attr(t.id)}">${esc(t.title)}<span>${esc(t.count)}</span></button></li>`).join('')}
        </ul>
        <button type="button" class="btn" data-st="new-note"${canCreate ? '' : ' disabled'} style="margin-top:8px">+ Nota propia</button>
        ${args.toolsHtml ?? ''}
        ${notes.length ? `<details class="stv-note-files"><summary>Archivos (${esc(notes.length)})</summary><ul class="stv-note-list">${notes.map((note) => `<li><button type="button" class="btn" data-st-note="${attr(note.path)}">${esc(note.name)}</button></li>`).join('')}</ul></details>` : ''}
      </section>
      <section class="stv-card stv-review-today"><h3>Repaso de hoy</h3>
        <p class="stv-muted">${queueLen ? `${esc(queueLen)} ${queueLen === 1 ? 'ficha en la cola' : 'fichas en la cola'}` : 'Nada que repasar hoy.'}</p>
        ${reviewCard ? `<span class="stv-pill stv-info">${esc(({ note: 'Apunte', lesson: 'Lección', practice: 'Práctica' })[reviewCard.kind])}</span>
          <h4>${esc(reviewCard.front)}</h4>${reviewRevealed ? `<p class="stv-preserve">${esc(reviewCard.back)}</p>` : ''}
          ${reviewCard.source ? `<cite class="stv-source">${esc(reviewCard.source)}</cite>` : ''}
          <div class="stv-actions">${reviewRevealed
            ? ([1, 2, 3, 4] as SrsGrade[]).map((grade) => `<button type="button" class="btn" data-st-grade="${grade}">${GRADE_LABEL[grade]}</button>`).join('')
            : '<button type="button" class="btn btn--primary" data-st="review-show">Mostrar respuesta</button>'}
          <button type="button" class="btn" data-st="review-skip">Saltar</button></div>
          ${reviewIndex === undefined ? '' : `<p class="stv-muted">${esc(reviewIndex + 1)} de ${esc(queueLen)}</p>`}`
          : queueLen ? '<p>Terminaste de recorrer la cola de esta sesión.</p>' : ''}
      </section>
    </aside>
    <div class="stv-stack">
      ${editing ? `<section class="stv-card"><h3>${editing.isNew ? 'Nota nueva' : 'Editar apunte'} · ${esc(editing.name)}</h3>
        <label class="stv-stack">Texto del apunte (Markdown)<textarea class="textarea" data-st="note-text" rows="12">\n${esc(editing.text)}</textarea></label>
        <div class="stv-actions"><button type="button" class="btn btn--primary" data-st="note-save">Guardar</button>
          <button type="button" class="btn" data-st="note-cancel">Cancelar</button></div></section>` : ''}
      ${fichas.length ? `<div class="stv-fichas">${fichas.filter((ficha) => !filter || (ficha as { topic?: string }).topic === filter).map((ficha) => `<article class="stv-card stv-ficha"><span class="stv-pill ${FICHA_TONE[ficha.kind] ?? 'stv-info'}">${esc(ficha.kind)}</span>
        <h3>${esc(ficha.q)}</h3><p class="stv-preserve">${esc(ficha.body)}</p>${ficha.src ? `<cite class="stv-source">${esc(ficha.src)}</cite>` : ''}</article>`).join('')}</div>`
        : '<p class="stv-card stv-muted">Aquí aparecen las fichas de tus apuntes, lecciones y prácticas.</p>'}
    </div>
  </div>`;
}

/**
 * Ronda 4 (petición del usuario del 24-nov): en Student no se ven barras de
 * desplazamiento. En cada zona que se desplaza, si queda contenido abajo,
 * aparece una flechita pequeña que lo indica y baja al pulsarla. Se puede
 * llamar después de cada pintado: no duplica la flecha ni los observadores.
 */
export function attachScrollHints(root: HTMLElement): void {
  const zones = root.querySelectorAll<HTMLElement>('.st-list, .st-content, .st-tutor-pane, .stv-laside, .stv-raside, .stv-diagram-scroll, .stv-src-code');
  zones.forEach((el) => {
    if (el.dataset.stvMore === '1') {
      el.dispatchEvent(new Event('scroll'));
      return;
    }
    el.dataset.stvMore = '1';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'st-more';
    btn.setAttribute('aria-label', 'Hay más contenido abajo');
    btn.title = 'Hay más abajo';
    btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
    btn.addEventListener('click', () => el.scrollBy({ top: Math.max(80, el.clientHeight * 0.8), behavior: 'smooth' }));
    const update = () => {
      if (!btn.isConnected) el.appendChild(btn);
      btn.classList.toggle('is-on', el.scrollHeight - el.clientHeight - el.scrollTop > 8);
    };
    el.addEventListener('scroll', update, { passive: true });
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(update).observe(el);
    update();
  });
}

export const STUDENT_VIEWS_CSS: string = `
.stv-exam,.stv-lesson,.stv-practice,.stv-lab,.stv-notes {
  min-width:0; color:var(--st-ink); line-height:1.5;
}
.stv-exam,.stv-lab { display:grid; gap:14px }
.stv-card {
  min-width:0; padding:16px; background:var(--st-surface); border:1px solid var(--st-line);
  border-radius:12px; overflow-wrap:anywhere;
}
.stv-card h2,.stv-card h3,.stv-card h4,.stv-card p,.stv-lesson h2,.stv-lesson header p { margin:0 }
.stv-card > :where(h2,h3,h4,p,div,ul,ol,details,fieldset,label) + * { margin-top:10px }
.stv-card h3 + p,.stv-card h4 + p { margin-top:4px }
.stv-card :where(ul,ol) { padding-inline-start:1.4em; margin-block-end:0 }
.stv-stack { display:grid; min-width:0; gap:12px; align-content:start }
.stv-split {
  display:grid; min-width:0; grid-template-columns:minmax(0,1.8fr) minmax(240px,1fr); gap:16px; align-items:start;
}
.stv-actions,.stv-between { display:flex; gap:8px; flex-wrap:wrap; align-items:center }
.stv-between { justify-content:space-between }
.stv-muted,.stv-neutral { color:var(--st-muted) }
.stv-ok { color:var(--st-ok) }
.stv-warn { color:var(--st-warn) }
.stv-bad { color:var(--st-bad) }
.stv-info { color:var(--st-info) }
.stv-pill {
  display:inline-flex; align-items:center; border:1px solid var(--st-line); border-radius:999px;
  padding:.16em .65em; font-size:.85em; font-weight:650; background:var(--st-surface-2);
}
.stv-source { color:var(--st-info); font-size:.86em; font-style:normal; overflow-wrap:anywhere }
.stv-callout { padding:10px 12px; background:var(--st-surface-2); border-inline-start:3px solid var(--st-accent); border-radius:6px }
.stv-callout ol { display:grid; gap:4px; margin-block-start:6px }
.stv-preserve,.stv-console { white-space:pre-wrap; overflow-wrap:anywhere }
.stv-meter {
  display:block; width:100%; height:9px; appearance:none; border:0; border-radius:999px;
  background:var(--st-surface-2); color:inherit;
}
.stv-meter::-webkit-meter-bar { background:var(--st-surface-2); border:0; border-radius:999px }
.stv-meter::-webkit-meter-optimum-value { background:currentColor; border-radius:999px }
.stv-meter::-moz-meter-bar { background:currentColor; border-radius:999px }
.stv-mastery {
  display:grid; gap:10px; list-style:none; padding:0 !important;
}
.stv-mastery li {
  display:grid; gap:4px 12px; align-items:center; grid-template-columns:minmax(0,1fr) minmax(0,2fr) minmax(7.8em,auto);
}
.stv-mastery b { color:var(--st-ink) }
.stv-mastery li > :last-child { font-size:.87em }
.stv-unevaluated { height:8px; border:1px dashed var(--st-line); border-radius:999px }
.stv-review-today { border-color:var(--st-warn) }
.stv-stage { min-width:0; overflow:hidden; background:var(--st-bg); border:1px solid var(--st-line); border-radius:12px }
.stv-stage > .stv-meter { border-radius:0; height:5px }
.stv-controls,.stv-legend { padding:10px 12px }
.stv-controls { justify-content:space-between }
.stv-controls-btns { display:inline-flex; gap:8px; margin-left:auto }
.stv-k { font-size:11px !important; letter-spacing:.08em; text-transform:uppercase; color:var(--st-muted) }
.stv-topic-list { list-style:none; margin:0; padding:0; display:grid; gap:2px }
.stv-topic { display:flex; justify-content:space-between; gap:8px; width:100%; padding:6px 8px; border:0; border-radius:6px; background:transparent; color:var(--st-muted); font:inherit; font-size:12.5px; text-align:left; cursor:pointer }
.stv-topic:hover { background:var(--st-surface-2); color:var(--st-ink) }
.stv-topic.is-on { background:var(--st-surface-2); color:var(--st-ink) }
.stv-topic span { color:var(--st-muted) }
.stv-note-files { margin-top:10px; font-size:12px }
.stv-note-files summary { cursor:pointer; color:var(--st-muted) }
.stv-diagram-scroll { overflow:auto; max-height:440px }
.stv-diagram { display:block; font:inherit; margin:auto }
/* Ronda 4 (maqueta del 24-nov, idea de byte-sized-algorithms): la lección
   ocupa la altura de la ventana; el lienzo crece y el diagrama, de tamaño
   fijo, se centra sobre una cuadrícula; los pasos van abajo, numerados; la
   columna derecha sigue al paso (texto, fuente citada, dónde estás). */
.stv-lesson.stv-full { display:grid; grid-template-columns:minmax(0,1fr) 340px; gap:14px; height:100%; min-height:520px }
.stv-lmain { display:flex; flex-direction:column; gap:10px; min-width:0; min-height:0 }
.stv-lhead { display:flex; align-items:flex-start; gap:12px }
.stv-lhead-t { flex:1; min-width:0 }
.stv-lhead h2 { font-size:19px; line-height:1.25 }
.stv-lhead-r { display:flex; gap:6px; align-items:center; flex:0 0 auto; flex-wrap:wrap; justify-content:flex-end }
.stv-full .stv-counters { flex:0 0 auto }
.stv-full .stv-stage { flex:1; min-height:240px; display:flex; flex-direction:column;
  background:linear-gradient(var(--st-line) 1px,transparent 1px) 0 0/28px 28px, linear-gradient(90deg,var(--st-line) 1px,transparent 1px) 0 0/28px 28px, var(--st-bg) }
.stv-full .stv-diagram-scroll { flex:1; max-height:none; min-height:0; display:flex; padding:18px }
.stv-full .stv-subtitle, .stv-full .stv-legend { flex:0 0 auto }
.stv-stepper { flex:0 0 auto; background:var(--st-surface); border:1px solid var(--st-line); border-radius:12px; padding:10px 12px; display:grid; gap:8px }
.stv-stepper-top { display:flex; align-items:center; gap:10px; flex-wrap:wrap }
.stv-stepper-top .stv-meter { flex:0 1 160px; height:5px }
.stv-stepper .stv-keys { font-size:11px }
.stv-full .stv-step-list { flex-wrap:nowrap; gap:0; overflow-x:auto }
.stv-st { flex:1 0 110px; display:flex; flex-direction:column; align-items:center; gap:5px; position:relative; border:0; background:none; padding:2px 4px; color:var(--st-muted); font:inherit; font-size:11.5px; text-align:center; cursor:pointer }
.stv-st::before { content:""; position:absolute; top:14px; left:-50%; width:100%; height:2px; background:var(--st-line) }
.stv-st:first-child::before { display:none }
.stv-st b { width:28px; height:28px; border-radius:50%; border:2px solid var(--st-line); background:var(--st-surface-2); display:grid; place-items:center; color:var(--st-ink); position:relative; z-index:1; font-size:12px }
.stv-st.stv-step-done b { background:var(--st-ok); border-color:var(--st-ok); color:var(--st-bg) }
.stv-st.stv-step-done::before, .stv-st.is-on::before { background:var(--st-ok) }
.stv-st.is-on { color:var(--st-ink); font-weight:650 }
.stv-st.is-on b { background:var(--st-warn); border-color:var(--st-warn); color:var(--st-bg) }
.stv-laside { display:flex; flex-direction:column; gap:10px; min-width:0; min-height:0; overflow-y:auto }
.stv-laside > * { flex:0 0 auto }
.stv-lstep { border-color:var(--st-warn) }
.stv-lstep h3 { font-size:16px }
.stv-src { padding:0; overflow:hidden }
.stv-src-head { display:flex; align-items:center; gap:8px; padding:9px 12px; border-bottom:1px solid var(--st-line) }
.stv-src-head .stv-source { margin-left:auto; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:65% }
.stv-src > p { padding:0 12px 10px }
.stv-src-code { margin:0; padding:6px 0; font-size:11.5px; line-height:1.65; max-height:200px; overflow:auto }
.stv-src-ln { display:block; padding:0 12px; white-space:pre }
.stv-src-ln i { display:inline-block; width:2.6em; font-style:normal; color:var(--st-muted) }
.stv-src-ln.is-hl { background:var(--st-surface-2); box-shadow:inset 2px 0 0 var(--st-warn) }
.stv-where-list { list-style:none; margin:0; padding:0 }
.stv-where-list li { display:flex; justify-content:space-between; gap:8px; padding:5px 8px; border-radius:6px; font-size:12px }
.stv-where-list li.is-now { background:var(--st-surface-2) }
.stv-where-list em { font-style:normal; font-size:11px; padding:1px 7px; border-radius:5px; background:var(--st-surface-2); color:var(--st-muted) }
.stv-where-list li.is-now em { background:var(--st-warn); color:var(--st-bg) }
.stv-ask { display:flex; align-items:center; gap:10px }
.stv-ask > div { flex:1 }
.stv-genby { font-size:11px; margin:0 }
.stv-linkbtn { border:0; background:none; padding:0 0 0 6px; color:var(--st-accent); font:inherit; text-decoration:underline; cursor:pointer }
html[data-bp~='1100'] .stv-lesson.stv-full { grid-template-columns:minmax(0,1fr) 290px }
html[data-bp~='1024'] .stv-lesson.stv-full { grid-template-columns:minmax(0,1fr); height:auto }
html[data-bp~='1024'] .stv-full .stv-stage { min-height:360px }
html[data-bp~='1024'] .stv-laside { overflow:visible }
html[data-bp~='860'] .stv-stepper .stv-keys { display:none }
.stv-edge,.stv-axis,.stv-chart-line { fill:none; stroke:var(--st-info); stroke-width:2 }
.stv-arrow { fill:var(--st-info) }
.stv-edge.stv-flow { stroke:var(--st-warn); stroke-width:2.8 }
.stv-dim { opacity:.24 }
.stv-diagram-node rect { fill:var(--st-surface-2); stroke:var(--st-line); stroke-width:2 }
.stv-diagram-node foreignObject > div {
  display:flex; flex-direction:column; justify-content:center; height:100%; align-items:center;
  text-align:center; overflow:hidden; overflow-wrap:anywhere; font-size:13px; line-height:1.2; color:var(--st-ink);
}
.stv-diagram-node small { color:var(--st-muted); margin-top:4px }
.stv-packet { fill:var(--st-warn); offset-distance:45% }
.stv-playing .stv-packet { animation:stv-send-packet 1.55s linear infinite }
@keyframes stv-send-packet { from { offset-distance:0% } to { offset-distance:100% } }
.stv-subtitle { margin:0; padding:9px 12px; text-align:center; background:var(--st-surface-2); font-weight:600 }
.stv-legend { display:flex; gap:14px; flex-wrap:wrap; font-size:.83em; color:var(--st-muted) }
.stv-legend span::before {
  content:""; display:inline-block; width:.55em; height:.55em; margin-inline-end:.45em; border-radius:50%; background:var(--st-info);
}
.stv-legend span + span::before { background:var(--st-warn) }
.stv-counters { display:grid; gap:8px; grid-template-columns:repeat(auto-fit,minmax(min(126px,100%),1fr)) }
.stv-step-list { display:flex; gap:7px; flex-wrap:wrap }
.stv-step-list .btn[aria-current="step"] { border-color:var(--st-accent); color:var(--st-accent) }
.stv-step-list .btn.stv-step-done,.stv-learn-done > span { color:var(--st-ok) }
.stv-lesson-text pre,.stv-practice-review pre { white-space:pre-wrap; overflow-wrap:anywhere }
.stv-question { min-width:0; border:1px solid var(--st-line); border-radius:8px; padding:8px 10px }
.stv-question legend { font-weight:650 }
.stv-question .st-q-opt { display:block; padding:4px 6px }
.stv-question .st-q-opt.is-right { color:var(--st-ok) }
.stv-question .st-q-opt.is-wrong { color:var(--st-bad) }
.stv-card .stv-learn { display:grid; gap:6px; list-style:none; padding-inline-start:0 }
.stv-learn li > span { display:inline-block; width:1.1em }
/* Maqueta pág. 6: ejercicio | respuesta o editor | revisión, en todos los tipos. */
.stv-practice { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.7fr) minmax(0,1fr); gap:14px; align-items:start }
.stv-practice-prompt { grid-column:auto }
.stv-practice-code .stv-practice-prompt { grid-column:auto }
.stv-practice-answer textarea,.stv-notes textarea { width:100%; box-sizing:border-box; color:var(--st-ink); background:var(--st-bg) }
.stv-code-editor {
  display:grid; grid-template-columns:auto minmax(0,1fr); overflow:hidden;
  border:1px solid var(--st-line); border-radius:8px; background:var(--st-bg);
}
.stv-code-editor:focus-within { outline:2px solid var(--st-accent); outline-offset:2px }
.stv-code-editor pre,.stv-code-editor textarea {
  margin:0; padding:10px 8px; font:13px/1.6 ui-monospace,Consolas,monospace; border:0; box-sizing:border-box;
}
.stv-code-editor .stv-gutter {
  text-align:end; color:var(--st-muted); background:var(--st-surface-2); max-height:calc(12 * 1.6em + 20px);
  overflow:hidden; min-width:3ch; user-select:none;
}
.stv-code-editor textarea { resize:none; outline:0; white-space:pre; tab-size:4 }
.stv-console { padding:9px 10px; border-radius:7px; background:var(--st-bg); font: .9em/1.5 ui-monospace,monospace }
.stv-card .stv-checks { display:grid; gap:6px; list-style:none; padding-inline-start:0 }
.stv-check { display:grid; grid-template-columns:auto minmax(0,1fr); gap:8px; padding:7px; border:1px solid var(--st-line); border-radius:7px }
.stv-check p { color:var(--st-ink) }
.stv-lab-split { grid-template-columns:minmax(0,1fr) minmax(0,1.55fr) }
.stv-expr { display:block; font-size:clamp(1.15rem,2vw,1.65rem); color:var(--st-accent); overflow-wrap:anywhere }
.stv-slider { display:grid; grid-template-columns:minmax(0,1fr) minmax(50px,1.15fr) minmax(3ch,auto); gap:9px; align-items:center }
.stv-slider input { width:100%; min-width:0; accent-color:var(--st-accent) }
.stv-slider output { font-variant-numeric:tabular-nums; text-align:end; color:var(--st-ink) }
.stv-chart { margin:0; padding:8px; background:var(--st-bg); border:1px solid var(--st-line); border-radius:8px }
.stv-chart svg { display:block; width:100%; height:auto }
.stv-chart figcaption { padding:4px; color:var(--st-muted); text-align:center }
.stv-chart-line { stroke:var(--st-accent); stroke-width:3 }
.stv-chart-guide { fill:none; stroke:var(--st-warn); stroke-dasharray:4 4 }
.stv-chart-point { fill:var(--st-warn) }
.stv-axis { stroke:var(--st-line); stroke-width:1 }
.stv-reading { display:flex; gap:9px; justify-content:space-between; flex-wrap:wrap; padding:8px 10px; background:var(--st-surface-2); border-radius:8px }
.stv-reading strong { color:var(--st-accent); font-variant-numeric:tabular-nums }
.stv-toggle { display:flex; align-items:baseline; gap:6px }
.stv-toggle input { accent-color:var(--st-accent) }
.stv-timeline { display:grid; gap:12px; margin:0; list-style:none }
.stv-timeline li { display:grid; gap:3px; justify-items:start; padding-inline-start:10px; border-inline-start:3px solid var(--st-info) }
.stv-timeline .stv-unsupported { border-inline-start-color:var(--st-warn); color:var(--st-muted) }
.stv-card .stv-files,.stv-card .stv-note-list { list-style:none; padding-inline-start:0; display:grid; gap:7px }
.stv-files li { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px }
.stv-note-list button { width:100%; text-align:start; white-space:normal; overflow-wrap:anywhere }
.stv-notes { grid-template-columns:240px minmax(0,1fr) }
.stv-fichas { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:12px }
html[data-bp~='1100'] .stv-fichas { grid-template-columns:repeat(2,minmax(0,1fr)) }
html[data-bp~='860'] .stv-fichas { grid-template-columns:minmax(0,1fr) }
.stv-ficha { display:flex; flex-direction:column; gap:8px; align-items:flex-start }
.stv-ficha > * { margin:0 }
.stv-ficha .stv-source { margin-top:auto }
html[data-bp~='860'] :is(.stv-split,.stv-practice) { grid-template-columns:minmax(0,1fr) }
html[data-bp~='860'] .stv-mastery li { grid-template-columns:minmax(0,1fr) auto }
html[data-bp~='860'] .stv-mastery li > :nth-child(2) { grid-column:1/-1; grid-row:2 }
@media (prefers-reduced-motion: reduce) {
  .stv-playing .stv-packet { animation:none }
}
`;
