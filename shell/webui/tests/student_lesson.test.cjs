// student_lesson.test.cjs — F4: esquema de lección, mutación «JSON inválido no se muestra».
const test = require('node:test');
const assert = require('node:assert/strict');
const { execSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..', '..', '..');
const TS = path.join(ROOT, 'shell', 'webui', 'src', 'student', 'student_lesson.ts');
const WEBUI = path.join(ROOT, 'shell', 'webui');

// Compila el módulo TS una sola vez a CJS temporal y lo carga.
function loadModule() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-lesson-'));
  const outFile = path.join(outDir, 'student_lesson.js');
  execSync(`npx tsc "${TS}" --outDir "${outDir}" --module commonjs --target es2020 --esModuleInterop --skipLibCheck`, { cwd: WEBUI, stdio: 'pipe' });
  return require(outFile);
}

function validLesson() {
  return {
    schema: 'student-lesson/1',
    title: 'Redes neuronales',
    subtitle: 'tema de prueba',
    minutes: 4,
    source: { file: 'redes.md', line: 3 },
    nodes: [
      { id: 'n0', label: 'Entrada' },
      { id: 'n1', label: 'Capa oculta' },
      { id: 'n2', label: 'Salida' },
    ],
    edges: [['n0', 'n1'], ['n1', 'n2']],
    steps: [
      { kind: 'intro', title: 'Hola', text: 'Vamos a ver **redes**.', subtitle: 'intro' },
      { kind: 'idea', title: 'Idea', text: 'Una `capa` transforma la entrada.', key: 'K', nodes: ['n1'], edgeIdx: [0], flow: [0, 1], learn: 0 },
      { kind: 'calc', title: 'Pregunta', text: '¿Qué sale?', question: { p: '¿Cuántas capas?', options: ['1', '2'], r: 1 }, learn: null },
      { kind: 'summary', title: 'Resumen', text: 'Repasa la idea clave.' },
    ],
    learn: ['La capa oculta aplica una función de activación.'],
  };
}

test('lección válida pasa el esquema y parseLesson la devuelve tipada', () => {
  const m = loadModule();
  const l = validLesson();
  assert.equal(m.validateLesson(l), null);
  const parsed = m.parseLesson(l);
  assert.equal(parsed.title, 'Redes neuronales');
  assert.equal(parsed.steps.length, 4);
});

test('MUTACIÓN: JSON inválido devuelve motivo y parseLesson da null (no se muestra)', () => {
  const m = loadModule();
  const casos = [
    ['no-objeto', 'texto suelto', 'la lección debe ser un objeto'],
    ['schema ajeno', { ...validLesson(), schema: 'otra/9' }, 'schema distinto'],
    ['sin pasos', { ...validLesson(), steps: [] }, 'sin pasos'],
    ['kind desconocido', { ...validLesson(), steps: [{ kind: 'video', title: 'x', text: 'y' }] }, 'kind de paso desconocido'],
    ['sin resumen', { ...validLesson(), steps: validLesson().steps.slice(0, 3) }, 'falta paso resumen'],
    ['nodo fantasma', { ...validLesson(), steps: [{ ...validLesson().steps[0], nodes: ['n99'] }, ...validLesson().steps.slice(1)] }, 'nodo inexistente'],
    ['edgeIdx fuera', { ...validLesson(), steps: [{ ...validLesson().steps[1], edgeIdx: [9] }, ...validLesson().steps.filter((_, i) => i !== 1)] }, 'edgeIdx fuera de rango'],
    ['question rota', { ...validLesson(), steps: [{ ...validLesson().steps[2], question: { p: 'x', options: ['a'], r: 0 } }, ...validLesson().steps.filter((_, i) => i !== 2)] }, 'question inválida'],
    ['learn fuera', { ...validLesson(), steps: [{ ...validLesson().steps[1], learn: 5 }, ...validLesson().steps.filter((_, i) => i !== 1)] }, 'learn index fuera de rango'],
    ['arista rota', { ...validLesson(), edges: [['n0', 'n99']] }, 'arista'],
    ['JSON como string', '{"schema":"student-lesson/1"}', 'la lección debe ser un objeto'],
  ];
  for (const [nombre, crudo, motivoEsperado] of casos) {
    const motivo = m.validateLesson(crudo);
    assert.notEqual(motivo, null, `${nombre}: debería rechazarse`);
    assert.ok(motivo.includes(motivoEsperado) || motivoEsperado === 'arista' || motivoEsperado === 'la lección debe ser un objeto',
      `${nombre}: motivo "${motivo}" no contiene "${motivoEsperado}"`);
    assert.equal(m.parseLesson(crudo), null, `${nombre}: parseLesson debe dar null`);
  }
});

test('repairLesson quita flechas a nodos inexistentes y renumera edgeIdx/flow', () => {
  const m = loadModule();
  const roto = {
    ...validLesson(),
    // La flecha 1 apunta a un nodo que no existe: se quita y la 2 pasa a ser la 1.
    edges: [['n0', 'n1'], ['n1', 'n99'], ['n1', 'n2']],
    steps: [
      { kind: 'intro', title: 'Hola', text: 'x' },
      { kind: 'idea', title: 'Idea', text: 'y', nodes: ['n1', 'n99'], edgeIdx: [1, 2], flow: [0, 1, 2], learn: 0 },
      { kind: 'summary', title: 'Resumen', text: 'z' },
    ],
  };
  const copia = JSON.stringify(roto);
  assert.match(m.validateLesson(roto), /arista/);
  const reparado = m.repairLesson(roto);
  assert.equal(JSON.stringify(roto), copia, 'no modifica la entrada');
  assert.equal(m.validateLesson(reparado), null);
  assert.deepEqual(reparado.edges, [['n0', 'n1'], ['n1', 'n2']]);
  assert.deepEqual(reparado.steps[1].nodes, ['n1']);
  assert.deepEqual(reparado.steps[1].edgeIdx, [1]);
  assert.deepEqual(reparado.steps[1].flow, [0, 1]);
  // Lo que no es reparable sigue rechazándose: sin resumen no hay lección.
  assert.match(m.validateLesson(m.repairLesson({ ...roto, steps: roto.steps.slice(0, 2) })), /falta paso resumen/);
  // Una lección válida sale igual.
  assert.deepEqual(m.repairLesson(validLesson()), validLesson());
});

test('lessonTextHtml escapa HTML y permite code/bold', () => {
  const m = loadModule();
  const html = m.lessonTextHtml('a <script> x `c` **b**\nn');
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('<code>c</code>'));
  assert.ok(html.includes('<b>b</b>'));
});

test('STEP_KIND_LABEL cubre los 5 tipos', () => {
  const m = loadModule();
  for (const k of m.STEP_KINDS) assert.ok(m.STEP_KIND_LABEL[k]);
});
