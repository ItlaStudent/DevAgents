// student_practice.test.cjs — F5: ejercicios deterministas, «sin auditar», pistas/solución.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..', '..', '..');
const TS = path.join(ROOT, 'shell', 'webui', 'src', 'student', 'student_practice.ts');
const WEBUI = path.join(ROOT, 'shell', 'webui');

function loadModule() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-prac-'));
  const outFile = path.join(outDir, 'student_practice.js');
  execSync(`npx tsc "${TS}" --outDir "${outDir}" --module commonjs --target es2020 --esModuleInterop --skipLibCheck`, { cwd: WEBUI, stdio: 'pipe' });
  return require(outFile);
}

const FILES = [
  {
    path: 'notas/neurona.md',
    title: 'neurona',
    content: [
      '# La neurona',
      'Una neurona recibe entradas y produce una salida.',
      '',
      '```python',
      'def relu(z):',
      '    return max(0, z)',
      '',
      'assert relu(3) == 3',
      'assert relu(-2) == 0',
      '```',
      '',
      'Pasos para calcularla:',
      '1. Multiplica cada entrada por su peso',
      '2. Suma los productos',
      '3. Añade el sesgo',
      '4. Aplica la función de activación',
    ].join('\n'),
  },
  {
    path: 'notas/calculo.md',
    title: 'calculo',
    content: '# Cálculo\nLa suma ponderada: z = 2*3 + 4 = 10.\nOtro ejemplo: y = 5+5 = 10.',
  },
  {
    path: 'notas/pasos.md',
    title: 'pasos',
    content: '# Pasos\nCómo se entrena una red:\n1. Inicializar pesos al azar\n2. Pasar los datos por la red\n3. Comparar la salida con la esperada\n4. Ajustar los pesos con el gradiente\n5. Repetir hasta converger',
  },
];
const TOPICS = [
  { id: 't0', title: 'La neurona', file: 'notas/neurona.md', prereqs: [] },
  { id: 't1', title: 'Calculo', file: 'notas/calculo.md', prereqs: ['t0'] },
  { id: 't2', title: 'Pasos', file: 'notas/pasos.md', prereqs: ['t1'] },
];

test('genera ejercicios según el contenido real (code, order, numeric, case/written)', () => {
  const m = loadModule();
  const exs = m.generateExercises(TOPICS, FILES);
  assert.ok(exs.length >= 2);
  const kinds = exs.map((e) => e.kind);
  assert.ok(kinds.includes('code'), 'el apunte con def+asserts debe dar ejercicio de código');
  assert.ok(kinds.includes('order'), 'la lista de pasos debe dar ejercicio de ordenar');
  const code = exs.find((e) => e.kind === 'code');
  assert.ok(code.code.tests.length >= 2);
  assert.ok(code.solution.includes('def relu'));
  const num = exs.find((e) => e.kind === 'numeric');
  if (num) assert.ok(Math.abs(num.numeric.answer - 10) < 0.01 || Math.abs(num.numeric.answer - 20) < 0.01);
});

test('determinista: misma entrada, mismos ejercicios', () => {
  const m = loadModule();
  assert.deepEqual(m.generateExercises(TOPICS, FILES), m.generateExercises(TOPICS, FILES));
});

test('order: comprobación determinista correcta/parcial/incorrecta', () => {
  const m = loadModule();
  const order = m.generateExercises(TOPICS, FILES).find((e) => e.kind === 'order');
  const checks = m.deterministicChecks(order, { order: order.orderItems });
  assert.equal(checks[0].ok, true);
  const mal = [...order.orderItems].reverse();
  const checksMal = m.deterministicChecks(order, { order: mal });
  assert.equal(checksMal[0].ok, false);
});

test('numeric: tolerancia y rechazo', () => {
  const m = loadModule();
  const num = m.generateExercises(TOPICS, FILES).find((e) => e.kind === 'numeric');
  if (!num) return; // el fixture puede no producir numérico en otra variante
  const ok = m.deterministicChecks(num, { numericText: String(num.numeric.answer) });
  assert.equal(ok[0].ok, true);
  const mal = m.deterministicChecks(num, { numericText: '999999' });
  assert.equal(mal[0].ok, false);
});

test('MUTACIÓN: sin auditor utilizable la revisión dice «sin auditar», nunca aprobado', () => {
  const m = loadModule();
  const written = {
    id: 'w1', kind: 'written', topicId: 't0', topic: 'x',
    statement: 'Explica x.', hints: [], keywords: ['neurona', 'peso', 'sesgo'],
  };
  // Caso: auditor vacío → unavailable.
  const checks = m.deterministicChecks(written, { text: 'La neurona usa pesos y sesgo para calcular.' });
  assert.ok(checks.some((c) => c.ok === null), 'la parte escrita queda pendiente del auditor');
  const r1 = m.combineVerdict(checks, null, false);
  assert.equal(r1.verdict, 'unavailable');
  assert.equal(r1.auditLabel, 'sin auditar');
  // Caso: auditor del MISMO proveedor que el plan → tampoco cuenta.
  assert.equal(m.auditAvailable({ provider: 'openai', model: 'gpt-x', planProvider: 'openai' }), false);
  assert.equal(m.auditAvailable({ provider: '', model: 'm', planProvider: 'openai' }), false);
  assert.equal(m.auditAvailable({ provider: 'cohere', model: 'cmd-x', planProvider: 'openai' }), true);
  // Con auditor de otro fabricante sí se puede cerrar.
  const r2 = m.combineVerdict(checks, 'correct', true);
  assert.equal(r2.verdict, 'correct');
  const r3 = m.combineVerdict(checks, 'suspensa: falta el sesgo', true);
  assert.equal(r3.verdict, 'wrong');
});

test('pista antes que solución; la solución existe pero no se regala', () => {
  const m = loadModule();
  const exs = m.generateExercises(TOPICS, FILES);
  for (const e of exs) {
    assert.ok(Array.isArray(e.hints) && e.hints.length >= 1, `${e.id} sin pistas`);
    if (e.solution !== undefined) assert.ok(e.solution.length > 0);
  }
});

test('parseStoredPractice tolera basura y conserva registros válidos', () => {
  const m = loadModule();
  const p = m.parseStoredPractice({ records: [{ id: 'a', state: 'solved', attempts: [{ at: 'x' }] }, { id: 5 }, 'basura'] });
  assert.equal(p.records.length, 1);
  assert.equal(p.records[0].id, 'a');
  const empty = m.parseStoredPractice(null);
  assert.equal(empty.records.length, 0);
});
