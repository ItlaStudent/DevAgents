// F3 (D5): examen de nivel — grafo de prerrequisitos, cuatro tipos de
// pregunta, dominio honesto por tema, plan topológico y la REGLA DE BLOQUEO
// de la ruta. Todo el motor es puro: se prueba sin DOM.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
  }).outputText, filename);
};
const {
  buildTopics,
  generateQuestions,
  gradeAnswer,
  topicMastery,
  studyPlan,
  nextQuestion,
  routeAllowed,
  skipExamResult,
  parseStoredExam,
  scanStudyFolder,
  scanStudyFolderStats,
  STUDY_READ,
} = require('../src/student/student_exam.ts');

// ---- Material de estudio de ejemplo (red neuronal, como la maqueta) ----
const FILES = [
  { path: 'notas/vectores.md', title: 'vectores.md', content: '# Vectores\n\nUn **vector** es una lista de números.\n\nPasos:\n1. Definir las entradas\n2. Multiplicar por pesos\n3. Sumar los productos' },
  { path: 'notas/neurona.md', title: 'neurona.md', content: '# La neurona\n\nVer [vectores](vectores.md) para los conceptos base.\n\nUna neurona aplica la **suma ponderada** y luego una función de activación.\n```python\ndef relu(x):\n    return max(0, x)\n```' },
  { path: 'notas/retro.md', title: 'retro.md', content: '# Retropropagación\n\nComo en [neurona](neurona.md), el error se propaga hacia atrás.\n\nPasos:\n1. Calcular el error de salida\n2. Derivar la pérdida\n3. Actualizar los pesos' },
];

const topics = buildTopics(FILES);
assert.equal(topics.length, 3);
assert.deepEqual(topics[0].prereqs, []);
// neurona enlaza a vectores → vectores es prerrequisito de neurona.
assert(topics[1].prereqs.includes(topics[0].id), 'enlace explícito crea arista');
// retro enlaza a neurona.
assert(topics[2].prereqs.includes(topics[1].id));

// ---- Pool de preguntas: cuatro tipos presentes ----
const pool = generateQuestions(topics, FILES);
assert(pool.length >= 3, `pool con al menos una pregunta por tema: ${pool.length}`);
const types = new Set(pool.map((q) => q.type));
for (const t of types) assert(['choose', 'reorder', 'explain', 'code'].includes(t));
// Toda pregunta cita su fuente.
for (const q of pool) assert(q.source?.file, `pregunta ${q.id} sin fuente`);
// Las choose tienen opciones y una respuesta válida dentro del rango.
for (const q of pool.filter((x) => x.type === 'choose' || x.type === 'code')) {
  assert.equal(q.options.length, 4, `${q.id}: 4 opciones`);
  assert(q.answerIndex >= 0 && q.answerIndex < 4);
}
// Reproducibilidad: misma entrada → mismo pool.
assert.deepEqual(generateQuestions(topics, FILES), pool);

// ---- Corrección honesta por tipo ----
const chooseQ = pool.find((q) => q.type === 'choose') ?? pool.find((q) => q.type === 'code');
assert(chooseQ, 'hay pregunta de opción');
assert.equal(gradeAnswer(chooseQ, { optionIndex: chooseQ.answerIndex, confidence: 3 }).result, 'correct');
assert.equal(gradeAnswer(chooseQ, { optionIndex: (chooseQ.answerIndex + 1) % 4, confidence: 3 }).result, 'unknown');
assert.equal(gradeAnswer(chooseQ, { confidence: 3 }).result, 'unknown', 'sin respuesta = unknown');

const reorderQ = pool.find((q) => q.type === 'reorder');
if (reorderQ) {
  assert.equal(gradeAnswer(reorderQ, { order: reorderQ.orderItems, confidence: 3 }).result, 'correct');
  const half = reorderQ.orderItems.slice();
  [half[0], half[1]] = [half[1], half[0]];
  const partial = gradeAnswer(reorderQ, { order: half, confidence: 2 }).result;
  assert(['partial', 'unknown'].includes(partial), `orden cambiado no puede ser correct: ${partial}`);
}

const explainQ = pool.find((q) => q.type === 'explain');
if (explainQ) {
  assert.equal(gradeAnswer(explainQ, { text: 'una explicación larga y razonable', confidence: 3 }).result, 'self',
    '«con tus palabras» nunca se corrige solo: queda sin evaluar');
}

// ---- Dominio por tema ----
const ans = (topicId, result, confidence = 3) => ({ questionId: `${topicId}-x`, topicId, type: 'choose', result, confidence });
const mAll = topicMastery([ans('t0', 'correct'), ans('t0', 'correct')]);
assert.equal(mAll[0].label, 'sabes');
// Acertar con «adiviné» no es dominio: queda por reforzar.
const mLucky = topicMastery([ans('t0', 'correct', 0), ans('t0', 'correct', 0)]);
assert.equal(mLucky[0].label, 'reforzar', 'acierto adivinado no cuenta como sabes');
const mBad = topicMastery([ans('t0', 'unknown')]);
assert.equal(mBad[0].label, 'nuevo');
const mSelf = topicMastery([ans('t0', 'self')]);
assert.equal(mSelf[0].label, 'sin-evaluar', 'solo «con tus palabras» = sin evaluar, nunca sabes');

// ---- Plan topológico ----
const masteryMixed = [
  { topicId: 't0', score: 0.9, label: 'sabes' },
  { topicId: 't1', score: 0.5, label: 'reforzar' },
  { topicId: 't2', score: 0.1, label: 'nuevo' },
];
const plan = studyPlan(topics, masteryMixed);
const planIds = plan.map((p) => p.topicId);
assert(!planIds.includes('t0'), 'tema dominado se salta del plan');
assert(planIds.includes('t1') && planIds.includes('t2'));
assert(planIds.indexOf('t1') < planIds.indexOf('t2'), 'prerrequisito antes que dependiente');
assert(plan.every((p) => p.reason.length > 0), 'cada paso explica por qué');

// Plan completo sin dominados: respeta el grafo (t1 antes que t2).
const planAll = studyPlan(topics, []);
assert(planAll.every((p) => ['t0', 't1', 't2'].includes(p.topicId)));
assert(planAll.findIndex((p) => p.topicId === 't0') < planAll.findIndex((p) => p.topicId === 't1'));
assert(planAll.findIndex((p) => p.topicId === 't1') < planAll.findIndex((p) => p.topicId === 't2'));

// ---- Selección adaptativa ----
const asked = new Set([pool[0].id]);
const q2 = nextQuestion(pool, asked, topics, []);
assert(q2 && !asked.has(q2.id), 'nunca repite pregunta');
// Con temas sin preguntar, prioriza cobertura.
const askedAllButOne = new Set(pool.slice(0, -1).map((q) => q.id));
const last = nextQuestion(pool, askedAllButOne, topics, []);
assert.equal(last.id, pool[pool.length - 1].id);
assert.equal(nextQuestion(pool, new Set(pool.map((q) => q.id)), topics, []), null, 'pool agotado → null');

// ---- LA REGLA DE BLOQUEO ----
assert.equal(routeAllowed(null), false);
assert.equal(routeAllowed(undefined), false);
assert.equal(routeAllowed({ version: 1, result: null, answers: [] }), false, 'examen sin terminar bloquea');
assert.equal(routeAllowed({ version: 1, result: null, answers: [{ questionId: 'x' }] }), false);
assert.equal(routeAllowed({ version: 1, result: { finishedAt: '' }, answers: [] }), false, 'finishedAt vacío no desbloquea');
assert.equal(routeAllowed(parseStoredExam({ result: { finishedAt: '2026-11-23T00:00:00Z' } })), true);
assert.equal(routeAllowed(parseStoredExam('basura')), false, 'exam.json corrupto bloquea');

// ---- Escaneo de carpeta ----
const fakeFs = {
  'estudio': [
    { name: 'notas', path: 'estudio/notas', isDir: true },
    { name: 'node_modules', path: 'estudio/node_modules', isDir: true },
    { name: '.student.copia', path: 'estudio/.student.copia', isDir: true },
    { name: 'leer.txt', path: 'estudio/leer.txt', isDir: false },
  ],
  'estudio/notas': [
    { name: 'a.md', path: 'estudio/notas/a.md', isDir: false },
    { name: 'b.py', path: 'estudio/notas/b.py', isDir: false },
    { name: 'img.png', path: 'estudio/notas/img.png', isDir: false },
  ],
  'estudio/.student.copia': [{ name: 'viejo.md', path: 'estudio/.student.copia/viejo.md', isDir: false }],
  'estudio/node_modules': [{ name: 'x.md', path: 'estudio/node_modules/x.md', isDir: false }],
};
const listDir = async (p) => ({ entries: fakeFs[p] ?? [] });
(async () => {
  const found = await scanStudyFolder(listDir, 'estudio');
  assert(found.includes('leer.txt') && found.includes('notas/a.md') && found.includes('notas/b.py'), `escaneo: ${found}`);
  assert(!found.some((f) => f.includes('node_modules')), 'node_modules excluido');
  assert(!found.some((f) => f.endsWith('.png')), 'binarios excluidos');
  assert(!found.some((f) => f.includes('.student')), 'recorrido 23-nov: una copia .student.* no cuenta como fuente');
  // Orden 9 (24-nov): sin examen, ruta desde el primer tema y todo «nuevo».
  {
    const tps = [
      { id: 'b', title: 'Capas', file: 'b.md', prereqs: ['a'] },
      { id: 'a', title: 'Neurona', file: 'a.md', prereqs: [] },
    ];
    const r = skipExamResult(tps, new Date('2026-11-24T10:00:00Z'));
    assert.equal(r.skipped, true);
    assert.equal(r.questionCount, 0);
    assert.deepEqual(r.plan.map((p) => p.topicId), ['a', 'b'], 'orden de prerrequisitos, empezando por la base');
    assert.ok(r.topics.every((m) => m.label === 'nuevo'));
    assert.match(r.plan[0].reason, /desde cero/);
    assert.equal(routeAllowed({ version: 1, result: r, answers: [] }), true, 'la ruta se abre sin examen');
    assert.equal(parseStoredExam({ result: r, answers: [] }).result.skipped, true, 'se guarda y se relee');
  }
  // Árbol sintético GRANDE y MIXTO — carpetas de build y
  // dependencias, binarios, profundidad real y relevancia notas>código.
  {
    const big = {};
    const add = (p, isDir, name) => { (big[p] = big[p] || []).push({ name, path: `${p}/${name}`, isDir }); };
    add('estudio', false, 'portada.md');
    add('estudio', true, 'src');
    add('estudio/src', true, 'profundo');
    add('estudio/src/profundo', true, 'mas');
    add('estudio/src/profundo/mas', false, 'nivel7.py'); // profundidad 4 > maxDepth 3
    for (let i = 0; i < 60; i++) add('estudio/src', false, `mod${String(i).padStart(2, '0')}.ts`);
    add('estudio', true, 'docs');
    for (let i = 0; i < 30; i++) add('estudio/docs', false, `nota${String(i).padStart(2, '0')}.md`);
    for (const d of ['node_modules', '.git', 'zig-out', '.zig-cache', '.student', '.venv', 'target', '__pycache__']) {
      add('estudio', true, d);
      add(`estudio/${d}`, false, 'trampa.md');
    }
    add('estudio', false, 'foto.png');
    add('estudio', false, 'datos.bin');
    const bigList = async (p) => ({ entries: big[p] ?? [] });
    const scan = await scanStudyFolderStats(bigList, 'estudio', { maxDepth: 8, maxFiles: 400 });
    // 1 portada + 60 código + 30 notas + 1 nivel7 = 92 legibles; ni una trampa.
    assert.equal(scan.total, 92, `total encontrado: ${scan.total}`);
    assert.equal(scan.rels.length, 92);
    assert(scan.rels.includes('src/profundo/mas/nivel7.py'), 'profundidad 8 alcanza lo que 3 no veía');
    assert(!scan.rels.some((f) => /node_modules|\.git|zig-out|\.zig-cache|\.student|\.venv|target|__pycache__|trampa/.test(f)), 'ignorados fuera');
    assert(!scan.rels.some((f) => /\.(png|bin)$/.test(f)), 'binarios fuera');
    // Relevancia: las notas van ANTES que el código aunque 'docs/' ordene después.
    const firstCode = scan.rels.findIndex((f) => f.endsWith('.ts'));
    const lastNote = scan.rels.map((f, i) => (f.endsWith('.md') ? i : -1)).filter((i) => i >= 0).pop();
    assert(firstCode > lastNote, 'notas antes que código');
    // Tope de tiempo: presupuesto 0 → no recorre nada pero responde.
    const fast = await scanStudyFolderStats(bigList, 'estudio', { maxDepth: 8, maxFiles: 400, timeBudgetMs: 0 });
    assert.equal(fast.rels.length, 0);
    assert.equal(fast.total, 0);
    // Y la envoltura antigua sigue devolviendo solo rutas.
    const relsOnly = await scanStudyFolder(bigList, 'estudio', { maxDepth: 8, maxFiles: 5 });
    assert.equal(relsOnly.length, 5);
    assert(relsOnly.every((f) => typeof f === 'string'));
    // La ruta empieza por lo más general: a igual relevancia, menos carpetas
    // primero (antes, por ruta completa, «a/b/c/tema.md» iba delante de «tema.md»).
    const rutaTree = { ruta: [{ name: 'a', path: 'ruta/a', isDir: true }, { name: 'tema.md', path: 'ruta/tema.md', isDir: false }], 'ruta/a': [{ name: 'b', path: 'ruta/a/b', isDir: true }], 'ruta/a/b': [{ name: 'tema.md', path: 'ruta/a/b/tema.md', isDir: false }] };
    const order = await scanStudyFolderStats(async (p) => ({ entries: rutaTree[p] ?? [] }), 'ruta', { maxDepth: 8, maxFiles: 10 });
    assert.deepEqual(order.rels, ['tema.md', 'a/b/tema.md'], 'lo general antes que lo profundo');
    // Validación del 25-nov (Opus): el panel usa de verdad esta lectura. La
    // entrega de D1 cambió la función pero dejó las llamadas en 3 niveles y
    // 40 archivos.
    const deep = await scanStudyFolderStats(bigList, 'estudio', STUDY_READ);
    assert(deep.rels.includes('src/profundo/mas/nivel7.py'), 'STUDY_READ alcanza la profundidad real');
    const panelSrc = fs.readFileSync(require.resolve('../src/student/student_panel.ts'), 'utf8');
    const calls = panelSrc.match(/readStudyFiles\(s, \{[^}]*\}/g) || [];
    // Solo el tutor (extractos cortos) y Empresa (selección propia) leen distinto.
    const shallow = calls.filter((c) => !c.includes('...STUDY_READ') && !/maxDepth: 2, maxFiles: 20|pickEmpresaFiles/.test(c));
    assert(calls.length >= 8, `llamadas encontradas: ${calls.length}`);
    assert.deepEqual(shallow, [], 'toda lectura del estudio usa STUDY_READ');
    // Tope duro: una carpeta enorme no se cuenta entera.
    const huge = { estudio: Array.from({ length: 6000 }, (_, i) => ({ name: `f${i}.md`, path: `estudio/f${i}.md`, isDir: false })) };
    const capped = await scanStudyFolderStats(async (p) => ({ entries: huge[p] ?? [] }), 'estudio', STUDY_READ);
    assert.equal(capped.total, 5000, `total con tope: ${capped.total}`);
    assert.equal(capped.rels.length, 400);
  }
  console.log('student_exam.test.cjs: TODO VERDE');
})();
