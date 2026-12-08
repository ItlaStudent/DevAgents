const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');

require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
  }).outputText, filename);
};

const {
  examResultHtml, lessonHtml, lessonSourceExcerpt, practiceHtml, labHtml, notesHtml, STUDENT_VIEWS_CSS,
} = require('../src/student/student_views.ts');
const { evalExpr } = require('../src/student/student_lab.ts');

const hostile = '<img onerror="alert(1)">';
const escaped = '&lt;img onerror=&quot;alert(1)&quot;&gt;';
const source = { file: 'notas/neurona.md', line: 18 };
const subjects = ['Vectores', 'Suma ponderada', 'Sesgo', 'Activación ReLU', 'Capas', 'Derivadas', 'Retropropagación'];
const topics = subjects.map((title, i) => ({
  id: `t${i}`, title, file: source.file, prereqs: i ? [`t${i - 1}`] : [],
}));
const plan = topics.slice(1).map((topic) => ({
  topicId: topic.id, title: topic.title, reason: 'Requiere la base anterior.',
}));
const mastery = [
  { topicId: 't0', score: 0.92, label: 'sabes' },
  { topicId: 't1', score: 0.35, label: 'reforzar' },
  { topicId: 't2', score: 0.15, label: 'nuevo' },
  { topicId: 't3', score: null, label: 'sin-evaluar' },
];
const exercise = {
  id: 'relu', kind: 'code', topic: 'Implementa ReLU', topicId: 't3',
  statement: 'Aplica ReLU a la suma ponderada más el sesgo.',
  source, hints: ['Comprueba el sesgo b.', 'Suma b antes de ReLU.'], solution: 'return max(0, z + b)',
  code: { file: 'practica_relu.py', tests: [{ label: 'neurona((2,1),(3,4),−1) == 9', expr: 'neurona((2,1),(3,4),-1) == 9' }] },
};
const practiceArgs = { exercise, code: '', review: null, hintsShown: 0, busy: false, msg: '', genBy: '' };

function events(html, ...names) {
  for (const name of names) assert.ok(html.includes(`data-st="${name}"`), `falta el evento ${name}`);
}

function escapedImage(html) {
  assert.ok(html.includes(escaped), 'el texto hostil debe aparecer escapado');
  assert.doesNotMatch(html, /<img\b/i);
}

test('resultado del examen: cuatro estados, temas sin respuesta y plan real en orden', () => {
  const input = [{ ...topics[0], title: hostile }, ...topics.slice(1)];
  const html = examResultHtml({ version: 1, finishedAt: '2026-11-23', questionCount: 8, topics: mastery, plan }, input);
  escapedImage(html);
  assert.match(html, /<header>[\s\S]*8 preguntas · 7 temas/);
  for (const label of ['Sabes', 'Por reforzar', 'Nuevo', 'Sin evaluar']) assert.ok(html.includes(label), label);
  assert.equal((html.match(/<meter\b/g) ?? []).length, 3);
  assert.equal((html.match(/class="stv-unevaluated"/g) ?? []).length, 4);
  assert.match(html, /value="92"/);
  assert.match(html, /TU RUTA[\s\S]*Suma ponderada[\s\S]*Sesgo[\s\S]*Retropropagación/);
  // Ronda 4: la ruta tiene pestaña propia.
  assert.match(html, /data-st-goto="route"/);
  events(html, 'exam-restart');
});

// La ruta (pág. 4) vive en student_route.ts y se prueba en student_route.test.cjs.

const lesson = {
  schema: 'student-lesson/1', title: 'De suma a activación', minutes: 7, source,
  nodes: [{ id: 'left', label: 'Entradas', sub: '(2, 1)' }, { id: 'sum', label: 'Suma + sesgo', sub: 'z = 9' },
    { id: 'out', label: 'ReLU', sub: '9' }],
  edges: [['left', 'sum'], ['sum', 'out']],
  steps: [
    { kind: 'idea', title: 'Entradas y pesos', text: 'Multiplica cada entrada por su peso.', nodes: ['left'], learn: 0 },
    { kind: 'calc', title: 'Suma ponderada', subtitle: 'Suma también el sesgo', text: 'Calcula `z = 2·3 + 1·4 − 1 = 9`. ' + hostile,
      key: 'El sesgo desplaza el umbral.', nodes: ['left', 'sum'], edgeIdx: [0], flow: [0],
      changes: [['+', 'z = 9']], learn: 1, question: { p: '¿Cuánto vale z?', options: ['9', '10'], r: 0 }, source },
    { kind: 'summary', title: 'Aplica ReLU', text: 'ReLU(9) = 9', learn: 2 },
  ],
  learn: ['Pesar entradas', 'Incluir el sesgo', 'Aplicar ReLU'],
};

test('lección: paso solicitado, nodos SVG, paquete, subtítulo, repaso y controles', () => {
  const html = lessonHtml({ lesson, step: 1, playing: true, genBy: 'Tutor local', crumb: 'La neurona / Lección 2 de 3' });
  escapedImage(html);
  assert.match(html, /<svg class="stv-diagram stv-playing"/);
  assert.match(html, /class="stv-edge stv-flow"[^>]+marker-end=/);
  assert.match(html, /<circle class="stv-packet"[^>]+offset-path:path/);
  assert.match(html, /class="stv-diagram-node stv-dim"/);
  assert.match(html, /data-stv-step="1">Paso 2 \/ 3/);
  assert.match(html, /data-st-lstep="1" aria-current="step"/);
  assert.match(html, /class="stv-subtitle">Suma también el sesgo/);
  assert.match(html, /<code>z = 2·3 \+ 1·4 − 1 = 9<\/code>/);
  assert.match(html, /Idea clave[\s\S]*Qué cambió[\s\S]*¿Cuánto vale z\?/);
  assert.match(html, /data-st-q="0"><input[^>]+data-right="1"/);
  assert.equal((html.match(/class="stv-learn-done"/g) ?? []).length, 2);
  assert.match(html, /Aprenderás[\s\S]*Pendiente[^]*Aplicar ReLU/);
  events(html, 'lesson-play', 'lesson-repeat', 'lesson-prev', 'lesson-next', 'lesson-close');
  for (const key of ['←', '→', 'R', 'Espacio']) assert.ok(html.includes(`<kbd>${key}</kbd>`));
  const end = lessonHtml({ lesson, step: 99, playing: false, genBy: '', crumb: '' });
  assert.match(end, /Paso 3 \/ 3[\s\S]*Marcar como hecha/);
  assert.doesNotMatch(end, /stv-playing/);
});

test('práctica de código: editor, líneas, pistas progresivas y fallos con línea y pista', () => {
  const html = practiceHtml({
    ...practiceArgs, code: `def relu(z):\r\n    return max(0, z)\r\n# ${hostile}`,
    review: { verdict: 'wrong', auditLabel: 'sin auditar', explanation: 'La función devuelve 10.',
      checks: [{ label: 'Falta b', ok: false, line: 6, detail: 'Se esperaba 9.', hint: 'Revisa la suma.' },
        { label: 'Prueba del sesgo', ok: false, detail: 'Línea 8: falta el sesgo.' }] },
    hintsShown: 1, msg: 'neurona = 10; se esperaba 9', genBy: 'Tutor local',
  });
  escapedImage(html);
  assert.match(html, /class="stv-gutter"[^>]*>1\n2\n3<\/pre><textarea data-st="practice-code"/);
  assert.match(html, /notas\/neurona\.md:18/);
  assert.match(html, /Línea 6\.[\s\S]*Se esperaba 9\.[\s\S]*Pista\.[\s\S]*Revisa la suma/);
  assert.match(html, /<b>Línea 8\.<\/b>/);
  assert.match(html, /Auditor: sin auditar/);
  assert.match(html, /Comprueba el sesgo b\./);
  assert.doesNotMatch(html, /Suma b antes de ReLU|return max\(0, z \+ b\)/);
  events(html, 'practice-code', 'practice-run', 'practice-submit', 'practice-open', 'practice-hint', 'practice-solution', 'practice-back');
  const busy = practiceHtml({ ...practiceArgs, busy: true, solutionSeen: true, hintsShown: 2 });
  assert.match(busy, /data-st="practice-run" disabled/);
  assert.match(busy, /data-st="practice-submit" disabled/);
  assert.match(busy, /<h4>Solución<\/h4><pre>return max\(0, z \+ b\)/);
  assert.doesNotMatch(busy, /data-st="practice-(hint|solution)"/);
});

test('práctica sin código: quedan disponibles los controles y su estado', () => {
  const numeric = practiceHtml({ ...practiceArgs, exercise: { ...exercise, kind: 'numeric', code: undefined }, numeric: hostile });
  assert.ok(numeric.includes(`data-st-practice-num value="${escaped}"`));
  for (const kind of ['case', 'written']) {
    const written = practiceHtml({ ...practiceArgs, exercise: { ...exercise, kind, code: undefined }, answerText: hostile });
    escapedImage(written);
    assert.match(written, /data-st-practice-text/);
  }
  const order = practiceHtml({ ...practiceArgs, exercise: { ...exercise, kind: 'order', code: undefined,
    orderItems: [hostile, 'Sumar el sesgo', 'Aplicar ReLU'] }, order: [hostile] });
  assert.ok(order.includes(`data-stp-order="${escaped}"`));
  assert.match(order, /data-stp-order-add="Sumar el sesgo"/);
  assert.doesNotMatch(order, /data-stp-order-add="&lt;img/);
});

test('laboratorio de fórmula: controles, gráfica, lectura de z = 9 y error escapado', () => {
  const vars = { x1: 2, x2: 1, w1: 3, w2: 4, b: -1 };
  const lab = { schema: 'student-lab/1', type: 'formula', title: 'Juega con una neurona', expr: 'max(0, x1*w1+x2*w2+b)',
    vars: Object.entries(vars).map(([key, value]) => ({ key, label: key, min: -12, max: 12, value })), outLabel: 'ReLU(z)',
    sources: [{ ...source, quote: hostile }] };
  const state = { vars: { 'formula:x1': 2 }, causesOff: new Set(), result: evalExpr(lab.expr, vars) };
  assert.deepEqual(state.result, { ok: true, value: 9 });
  const html = labHtml(lab, state);
  escapedImage(html);
  assert.match(html, /class="stv-expr">max\(0, x1\*w1\+x2\*w2\+b\)/);
  assert.match(html, /value="2" data-lab-var="x1" data-lab-type="formula"/);
  assert.match(html, /class="stv-chart-line" d="M/);
  assert.match(html, /class="stv-chart-point"[^>]+><title>x1 = 2 · 9<\/title>/);
  assert.match(html, /<b>ReLU\(z\)<\/b><strong>9<\/strong>/);
  assert.match(html, /<meter/);
  const invalid = labHtml({ ...lab, expr: 'sqrt(-1)' }, { ...state, result: { ok: false, error: hostile } });
  assert.match(invalid, /role="alert"/);
  assert.doesNotMatch(invalid, /class="stv-chart-line"/);
});

test('laboratorio de línea de tiempo, simulador y archivos: estado y eventos', () => {
  const base = { schema: 'student-lab/1', title: 'Laboratorio', sources: [source] };
  const state = { vars: {}, causesOff: new Set(['timeline:peso']), result: { ok: true, value: 0 } };
  const timeline = labHtml({ ...base, type: 'timeline', timeline: { events: [
    { id: 'peso', date: 'Paso 1', title: 'Pesos', causes: [] },
    { id: 'suma', date: 'Paso 2', title: 'Suma', causes: ['peso'], source },
    { id: 'out', date: 'Paso 3', title: hostile, causes: ['suma'], source },
  ] } }, state);
  escapedImage(timeline);
  assert.match(timeline, /data-lab-cause="peso">/);
  assert.match(timeline, /data-lab-cause="suma" checked/);
  assert.equal((timeline.match(/>Sin apoyo</g) ?? []).length, 2);
  const system = labHtml({ ...base, type: 'system', system: { source,
    sliders: [{ key: 'rpm', label: 'Tráfico', min: 1, max: 60, value: 26 }, { key: 'lim', label: 'Límite', min: 5, max: 40, value: 20 }] },
  }, { ...state, vars: { 'system:rpm': 28 } });
  assert.match(system, /value="28" data-lab-var="rpm" data-lab-type="system"/);
  assert.match(system, /Atendidas<\/b><strong>20<\/strong>[\s\S]*Rechazadas \(429\)<\/b><strong>8<\/strong>/);
  const file = { path: hostile, name: 'neurona.py', runner: 'python' };
  const run = labHtml({ ...base, type: 'run', files: [file] }, state);
  assert.ok(run.includes(`data-st-lab-run="${escaped}" data-st-lab-runner="python"`));
  assert.ok(run.includes(`data-st-lab-open="${escaped}"`));
  const canvas = labHtml({ ...base, type: 'canvas', files: [file] }, state);
  assert.match(canvas, /Abrir en Canvas/);
});

test('apuntes: fichas y fuentes, repaso reversible y edición Markdown', () => {
  const reviewCard = { id: 'r1', kind: 'practice', title: 'ReLU', front: '¿Cuánto vale z?', back: 'z = 9',
    source: 'notas/neurona.md:18', state: 'new', difficulty: 5, stability: 1, reps: 0, lapses: 0, due: '2026-11-23' };
  const args = {
    notes: [{ path: hostile, name: 'Apunte de ReLU.md' }],
    fichas: [{ kind: 'Cálculo', q: 'ReLU', body: hostile, src: reviewCard.source }],
    reviewCard, reviewRevealed: false, queueLen: 2,
    editing: { path: 'notes/neurona.md', name: 'Neurona', text: hostile, isNew: false },
  };
  const html = notesHtml(args);
  escapedImage(html);
  assert.match(html, /class="stv-fichas"[\s\S]*Cálculo[\s\S]*notas\/neurona\.md:18/);
  assert.ok(html.includes(`data-st-note="${escaped}"`));
  events(html, 'new-note', 'note-save', 'note-cancel', 'note-text', 'review-show', 'review-skip');
  assert.doesNotMatch(html, /z = 9|data-st-grade=/);
  const revealed = notesHtml({ ...args, reviewRevealed: true });
  assert.match(revealed, /z = 9/);
  assert.doesNotMatch(revealed, /data-st="review-show"/);
  assert.deepEqual([...revealed.matchAll(/data-st-grade="(\d)"/g)].map((match) => match[1]), ['1', '2', '3', '4']);
});

test('CSS: paleta de Student, breakpoint de la cabina y movimiento reducido', () => {
  assert.doesNotMatch(STUDENT_VIEWS_CSS, /@media\s*\(\s*max-width|#[0-9a-f]{3,8}\b/i);
  const tokens = new Set([...STUDENT_VIEWS_CSS.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]));
  assert.deepEqual(tokens, new Set(['--st-bg', '--st-surface', '--st-surface-2', '--st-ink', '--st-muted',
    '--st-line', '--st-accent', '--st-ok', '--st-warn', '--st-bad', '--st-info']));
  assert.match(STUDENT_VIEWS_CSS, /html\[data-bp~='860'\]/);
  assert.match(STUDENT_VIEWS_CSS, /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation:none/);
  assert.match(STUDENT_VIEWS_CSS, /@keyframes stv-send-packet/);
});

test('prueba del usuario 23-nov: lección y apuntes como la maqueta (págs. 5 y 8)', () => {
  const html = lessonHtml({ lesson, step: 0, playing: false, genBy: '', crumb: 'Redes · Lección 1 de 2' });
  assert.match(html, /<div class="stv-counters">[\s\S]*Paso[\s\S]*<section class="stv-stage">/, 'tira de valores arriba, con el paso');
  assert.match(html, /stv-controls-btns[\s\S]*data-st="lesson-play"/, 'controles a la derecha del diagrama');
  assert.match(html, new RegExp(`Siguiente: ${lesson.steps[1].title}`), 'el botón dice cuál es el paso siguiente');
  assert.match(html, /Pregúntale al tutor[\s\S]*data-st-ask-open="No entiendo el paso/);
  const fichas = [
    { kind: 'FICHA', q: 'Sesgo', body: 'Desplaza', src: 'notes/a.md', topic: 't2' },
    { kind: 'CÁLCULO', q: 'Suma', body: 'z = 9', src: 'notes/b.md', topic: 't1' },
    { kind: 'MI DUDA', q: '¿Por qué ReLU?', body: '…', src: 'research/c.md' },
  ];
  const base = { notes: [{ path: 'p', name: 'notes/a.md' }], fichas, reviewCard: null, reviewRevealed: false, queueLen: 0, editing: null };
  const all = notesHtml({ ...base, topics: [{ id: 't1', title: 'Suma ponderada', count: 1 }, { id: 't2', title: 'Sesgo', count: 1 }] });
  assert.match(all, /Por tema[\s\S]*Todos<span>3<\/span>[\s\S]*Suma ponderada<span>1<\/span>/);
  assert.equal((all.match(/class="stv-card stv-ficha"/g) ?? []).length, 3);
  assert.match(all, /stv-pill stv-warn">CÁLCULO/, 'cada tipo con su color');
  const filtered = notesHtml({ ...base, topics: [{ id: 't1', title: 'Suma ponderada', count: 1 }], topicFilter: 't1' });
  assert.equal((filtered.match(/class="stv-card stv-ficha"/g) ?? []).length, 1, 'el tema filtra las fichas');
  assert.match(filtered, /data-st-ntopic="t1">Suma/);
  assert.match(filtered, /class="stv-topic is-on" data-st-ntopic="t1"/);
});

// Ronda 4 (maqueta del 24-nov, idea de byte-sized-algorithms).
test('ronda 4: lección a pantalla completa, pasos abajo y columna que sigue al paso', () => {
  const html = lessonHtml({ lesson, step: 1, playing: false, genBy: '', crumb: 'Redes · Lección 1 de 2', files: [] });
  assert.match(html, /class="stv-lesson stv-full"/);
  assert.match(html, /<section class="stv-stage">[\s\S]*<section class="stv-stepper">/, 'los pasos van debajo del lienzo');
  assert.match(html, /class="stv-st is-on" data-st-lstep="1" aria-current="step"><b>2<\/b>/);
  assert.match(html, /class="stv-st stv-step-done" data-st-lstep="0"><b>✓<\/b>/);
  assert.match(html, /<aside class="stv-laside">[\s\S]*Dónde estás[\s\S]*<em>ahora<\/em>/);
  assert.match(html, /data-st="lesson-close"[^>]*>← Ruta</);
  // Tamaño fijo: el SVG lleva su ancho y alto en px, no se estira.
  assert.match(html, /<svg class="stv-diagram" width="\d+" height="\d+"/);
  assert.doesNotMatch(html, /min-width:\d+px/);
});

test('ronda 4: el diagrama pasa a vertical si no cabe, sin encoger la letra', () => {
  const wide = lessonHtml({ lesson, step: 0, playing: false, genBy: '', crumb: '', width: 1200 });
  const narrow = lessonHtml({ lesson, step: 0, playing: false, genBy: '', crumb: '', width: 380 });
  assert.match(wide, /data-stv-orient="h"/);
  assert.match(narrow, /data-stv-orient="v"/);
  const w = (h) => Number(h.match(/<svg class="stv-diagram" width="(\d+)"/)[1]);
  assert.ok(w(narrow) < w(wide) && w(narrow) <= 380, 'en vertical cabe en el ancho');
  assert.match(narrow, /width="144" height="62"/, 'las cajas no cambian de tamaño');
  // Encontrado en la cabina (24-nov, 1920 px): una cadena de cinco pasos en 914 px salía en vertical
  // por 11 px; debe ir en horizontal y repartirse para llenar el lienzo.
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const chain = { ...lesson, nodes: ids.map((id) => ({ id, label: id.toUpperCase() })), edges: ids.slice(1).map((id, i) => [ids[i], id]),
    steps: lesson.steps.map((st) => ({ ...st, nodes: ['a'], edgeIdx: undefined, flow: undefined })) };
  const five = lessonHtml({ lesson: chain, step: 0, playing: false, genBy: '', crumb: '', width: 914 });
  assert.match(five, /data-stv-orient="h"/, 'cinco pasos caben en horizontal en 914 px');
  assert.ok(w(five) >= 860 && w(five) <= 914, `se reparte para llenar el lienzo: ${w(five)}`);
});

test('ronda 4: «En tus fuentes» resalta la línea citada y no la inventa', () => {
  const files = [{ path: 'notas/neurona.md', content: Array.from({ length: 30 }, (_, i) => `línea ${i + 1}`).join('\n') }];
  const byLine = lessonSourceExcerpt({ file: 'notas/neurona.md', line: 18 }, files);
  assert.equal(byLine.found, 'line');
  assert.equal(byLine.hl, 18);
  assert.ok(byLine.start <= 18 && byLine.start + byLine.lines.length > 18);
  const byQuote = lessonSourceExcerpt({ file: 'neurona.md', quote: 'línea 7' }, files);
  assert.equal(byQuote.found, 'quote', 'la ruta relativa al estudio también encaja');
  assert.equal(byQuote.hl, 7);
  assert.equal(lessonSourceExcerpt({ file: 'notas/neurona.md', quote: 'no aparece' }, files).found, 'none');
  assert.equal(lessonSourceExcerpt({ file: 'otra.md', line: 2 }, files).found, 'missing');
  assert.equal(lessonSourceExcerpt(undefined, files), null);
  const html = lessonHtml({ lesson, step: 1, playing: false, genBy: '', crumb: '', files });
  assert.match(html, /En tus fuentes[\s\S]*class="stv-src-ln is-hl"><i>18<\/i>línea 18/);
  const missing = lessonHtml({ lesson, step: 1, playing: false, genBy: '', crumb: '', files: [] });
  assert.match(missing, /no está entre los que se leyeron/);
  const withHostile = { ...lesson, steps: lesson.steps.map((st) => ({ ...st, source: { file: 'x.md', line: 1 } })) };
  assert.doesNotMatch(lessonHtml({ lesson: withHostile, step: 0, playing: false, genBy: '', crumb: '', files: [{ path: 'x.md', content: hostile }] }), /<img onerror/);
});

test('ronda 4: sin barras de desplazamiento visibles en la columna; una columna en estrecho', () => {
  assert.match(STUDENT_VIEWS_CSS, /\.stv-laside \{[^}]*overflow-y:auto/);
  assert.match(STUDENT_VIEWS_CSS, /html\[data-bp~='1024'\] \.stv-lesson\.stv-full \{ grid-template-columns:minmax\(0,1fr\)/);
});

test('D3: un ciclo en edges no apila los nodos del diagrama', () => {
  const cyclic = {
    title: 'Ciclo', learn: [],
    nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }],
    edges: [['a', 'b'], ['b', 'c'], ['c', 'b']],
    steps: [{ kind: 'idea', title: 'p', text: 't', nodes: ['a', 'b', 'c'], edgeIdx: [0], flow: [] }],
  };
  const html = lessonHtml({ lesson: cyclic, step: 0, playing: false, genBy: '', crumb: '', width: 900 });
  const pts = [...html.matchAll(/class="stv-diagram-node[^"]*" transform="translate\(([-\d.]+) ([-\d.]+)\)"/g)]
    .map((m) => `${m[1]},${m[2]}`);
  assert.equal(pts.length, 3, 'los tres nodos se dibujan');
  assert.equal(new Set(pts).size, 3, `coordenadas apiladas: ${pts}`);
  // El nodo atrapado en el ciclo (c) ya no cae a la columna de las raices.
  const xs = [...html.matchAll(/transform="translate\(([-\d.]+) [-\d.]+\)"/g)].map((m) => Number(m[1]));
  assert.equal(new Set(xs).size, 3, `nodos en la misma columna/capa: ${xs}`);
});
