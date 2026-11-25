// Prueba del usuario del 24-nov (instalación limpia): cola de Student, aviso
// «no responde» de los agentes externos, anillo de contexto y botón libro/chat.
// Desde shell/webui: node tests/prueba_dueno_24nov.test.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
  }).outputText, filename);
};

const pf = require('../src/student/student_prefetch.ts');
const { parseStudentSettings, STUDENT_DEFAULTS } = require('../src/student/student_settings.ts');
const { modelHealthAlert } = require('../src/chat_activity.ts');
const { indicadorContextoHtml } = require('../src/panes/context_usage.ts');

const plan = [
  { topicId: 'a', title: 'A' }, { topicId: 'b', title: 'B' }, { topicId: 'c', title: 'C' },
  { topicId: 'd', title: 'D' }, { topicId: 'e', title: 'E' },
];
const keys = (jobs) => jobs.map(pf.prefetchKey);

test('«Una por una» es el valor por defecto y no prepara nada por su cuenta', () => {
  assert.equal(STUDENT_DEFAULTS.routeGen, 'one');
  assert.equal(parseStudentSettings(null).routeGen, 'one');
  assert.equal(parseStudentSettings('{"routeGen":"raro"}').routeGen, 'one');
  assert.equal(parseStudentSettings('{"routeGen":"ahead"}').routeGen, 'ahead');
  assert.equal(parseStudentSettings('{"routeGen":"all"}').routeGen, 'all');
  assert.deepEqual(pf.prefetchJobs('one', plan, [], () => true, new Set()), []);
});

test('«Ir adelantando»: las abiertas y la siguiente (tope 3), la práctica y el laboratorio del tema que toca', () => {
  const open = new Set(['a', 'b']);
  assert.deepEqual(keys(pf.prefetchJobs('ahead', plan, [], (id) => open.has(id), new Set())),
    ['lesson:a', 'lesson:b', 'lesson:c', 'practice', 'lab:a']);
  // Lo hecho no se prepara y lo ya guardado tampoco.
  assert.deepEqual(keys(pf.prefetchJobs('ahead', plan, ['a'], (id) => open.has(id), new Set(['lesson:b', 'practice']))),
    ['lesson:c', 'lab:b']);
  // Con muchas abiertas no pasa de tres lecciones por delante.
  assert.equal(pf.prefetchJobs('ahead', plan, [], () => true, new Set()).filter((j) => j.kind === 'lesson').length, pf.AHEAD_LESSONS);
});

test('«Toda la ruta»: todas las lecciones pendientes, la práctica y un laboratorio por tema', () => {
  assert.deepEqual(keys(pf.prefetchJobs('all', plan, ['a'], () => false, new Set())),
    ['lesson:b', 'lesson:c', 'lesson:d', 'lesson:e', 'practice', 'lab:a', 'lab:b', 'lab:c', 'lab:d', 'lab:e']);
});

test('lo preparado se guarda en archivos del estudio con nombre seguro', () => {
  assert.equal(pf.prefetchFile({ kind: 'lesson', topicId: 'notas/neurona.md#2' }), 'lessons/notas_neurona_md_2.json');
  assert.equal(pf.prefetchFile({ kind: 'lab', topicId: '../../x' }), 'labs/x.json');
  assert.equal(pf.prefetchFile({ kind: 'practice', topicId: '' }), 'exercises.json');
  assert.equal(pf.safeTopicFile('///'), 'tema');
});

test('el estado de la cola se dice en una línea y no aparece en «Una por una»', () => {
  const job = { kind: 'lesson', topicId: 'b', title: 'Sesgo' };
  assert.equal(pf.prefetchStatus({ mode: 'one', current: job, done: 0, total: 3, waiting: false, error: '' }), '');
  assert.match(pf.prefetchStatus({ mode: 'ahead', current: job, done: 1, total: 3, waiting: false, error: '' }), /lección «Sesgo» \(2 de 3\)/);
  assert.match(pf.prefetchStatus({ mode: 'ahead', current: job, done: 1, total: 3, waiting: true, error: '' }), /En pausa/);
  assert.match(pf.prefetchStatus({ mode: 'all', current: null, done: 3, total: 3, waiting: false, error: '' }), /3 de 3/);
  assert.match(pf.prefetchStatus({ mode: 'all', current: job, done: 0, total: 3, waiting: false, error: 'sin cupo' }), /No pude adelantar: sin cupo/);
});

test('un fallo local de Codex u OpenCode no se avisa como «el proveedor no responde»', () => {
  assert.equal(modelHealthAlert({ agent: true, error: 'GitFailed' }).raise, false);
  assert.equal(modelHealthAlert({ agent: true, error: 'InstructionsNotInherited' }).raise, false);
  assert.equal(modelHealthAlert({ agent: true, error: 'RateLimited' }).raise, true);
  assert.equal(modelHealthAlert({ agent: true, error: 'Timeout' }).raise, true);
  const direct = modelHealthAlert({ error_name: 'BudgetDenied' });
  assert.equal(direct.raise, true);
  assert.equal(direct.why, 'BudgetDenied');
});

test('el contexto del compositor es un anillo; el número y «Estimado» van en el aviso al pasar el ratón', () => {
  const html = indicadorContextoHtml({ pct: 42, tokens: 1200, chars: 4800 }, { puedeCompactar: false, compactando: false });
  assert.match(html, /<svg class="ctx-meter__ring"/);
  assert.match(html, /class="ctx-meter__fill"[^>]*stroke-dasharray:42 100/);
  assert.match(html, /<span class="ctx-meter__tip" aria-hidden="true"><span class="ctx-meter__pct" data-ctx-pct>42 %<\/span><span class="ctx-meter__label">Estimado<\/span>/);
  assert.match(html, /tabindex="0"/, 'con teclado también se ve el aviso');
  assert.doesNotMatch(html, / title="/, 'sin el title nativo, que sacaba un segundo aviso');
  const css = fs.readFileSync(path.join(__dirname, '../src/design/stylesheet.ts'), 'utf8');
  assert.match(css, /\.ctx-meter__tip \{[^}]*opacity: 0;/);
  assert.match(css, /\.ctx-meter__gauge:hover \.ctx-meter__tip, \.ctx-meter__gauge:focus-visible \.ctx-meter__tip \{ opacity: 1;/);
});

test('el botón libro/chat de Student no toca la línea de las pestañas', () => {
  const css = fs.readFileSync(path.join(__dirname, '../src/design/stylesheet.ts'), 'utf8');
  const rule = /\.st-ropen \{([^}]*)\}/.exec(css)?.[1] ?? '';
  const srch = /\.st-srch \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(srch, /margin-bottom: 6px/);
  assert.match(rule, /align-self: center/);
  assert.match(rule, /margin: 0 0 6px 8px/, 'el mismo margen inferior que la búsqueda');
});
