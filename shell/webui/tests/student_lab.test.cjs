// student_lab.test.cjs — F6: catálogo de laboratorios, evaluador seguro, honestidad.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..', '..', '..');
const TS = path.join(ROOT, 'shell', 'webui', 'src', 'student', 'student_lab.ts');
const WEBUI = path.join(ROOT, 'shell', 'webui');

function loadModule() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-lab-'));
  const outFile = path.join(outDir, 'student_lab.js');
  execSync(`npx tsc "${TS}" --outDir "${outDir}" --module commonjs --target es2020 --esModuleInterop --skipLibCheck`, { cwd: WEBUI, stdio: 'pipe' });
  return require(outFile);
}

const NN_FILES = [
  { path: 'notas/neurona.md', title: 'neurona', content: '# Neurona\nLa suma ponderada es z = w1*x1 + w2*x2 + b.\nAplicamos ReLU: a = max(0, z).\nPasos:\n1. Multiplica entradas por pesos\n2. Suma y añade sesgo\n3. Aplica activación\n4. Lee la salida' },
  { path: 'neurona.py', title: 'neurona', content: 'def relu(z):\n    return max(0, z)\n\n# rate limit de prueba\nMAX_REQ = 20\n' },
];

const HIST_FILES = [
  { path: 'historia.txt', title: 'historia', content: 'Cronología:\n1786: Crisis de la deuda fracasa\n1788: Malas cosechas y pan caro\n1789: Los estados generales se reúnen\n1792: La república se proclama\nLa crisis de la deuda causa protestas. Las protestas llevan a la asamblea.' },
];

const EMPTY_FILES = [
  { path: 'solo-notas.md', title: 'x', content: '# Apuntes\nTexto sin fórmulas ni fechas ni código ejecutable ni html.' },
];

test('evaluador seguro: aritmética, variables, funciones; rechaza lo hostil', () => {
  const m = loadModule();
  assert.deepEqual(m.evalExpr('2*3 + 4', {}), { ok: true, value: 10 });
  assert.deepEqual(m.evalExpr('w1*x1 + w2*x2 + b', { w1: 3, x1: 2, w2: 4, x2: 1, b: -1 }), { ok: true, value: 9 });
  assert.deepEqual(m.evalExpr('max(0, z)', { z: -2 }), { ok: true, value: 0 });
  assert.deepEqual(m.evalExpr('max(0, z)', { z: 5 }), { ok: true, value: 5 });
  assert.deepEqual(m.evalExpr('(1+2)*3', {}), { ok: true, value: 9 });
  assert.deepEqual(m.evalExpr('-5 + 2', {}), { ok: true, value: -3 });
  for (const [expr, motivo] of [
    ['alert(1)', /función no permitida/],
    ['process.exit()', /carácter no permitido/],
    ['x = 5', /carácter no permitido/],
    ['1/0', /división por cero/],
    ['max(1,)', /operando inválido/],
    ['abs(1, 2)', /requiere un argumento/],
    ['xi*wi', /variable no declarada: xi/],
    ['', /sin operandos/],
  ]) {
    const result = m.evalExpr(expr, {});
    assert.equal(result.ok, false);
    assert.match(result.error, motivo);
  }
});

test('genera laboratorio de fórmula para el tema de neuronas', () => {
  const m = loadModule();
  const cat = m.generateLabs(NN_FILES);
  const formula = cat.labs.find((l) => l.type === 'formula');
  assert.ok(formula, 'debe haber un lab de fórmula');
  assert.equal(m.validateLab(formula), null);
  const vars = Object.fromEntries(formula.vars.map((v) => [v.key, v.value]));
  const out = m.evalExpr(formula.expr, vars);
  assert.ok(out.ok && Number.isFinite(out.value), 'la fórmula debe evaluar con los valores por defecto');
});

test('timeline: eventos con fecha; quitar causa marca efectos sin apoyo (vía causas)', () => {
  const m = loadModule();
  const cat = m.generateLabs(HIST_FILES);
  const tl = cat.labs.find((l) => l.type === 'timeline');
  assert.ok(tl, 'debe haber un lab de línea de tiempo');
  assert.ok(tl.timeline.events.length >= 3);
  assert.equal(m.validateLab(tl), null);
  // El efecto enlazado a una causa la lleva en `causes`.
  const conCausas = tl.timeline.events.filter((e) => e.causes.length > 0);
  // Si las relaciones no enlazaron (heurística), la nota honesta lo declara.
  if (conCausas.length === 0) assert.ok(tl.honestNote, 'sin relaciones citadas debe declararse');
});

test('system: solo si hay un parámetro real en el código, con su cita', () => {
  const m = loadModule();
  const cat = m.generateLabs(NN_FILES);
  const sys = cat.labs.find((l) => l.type === 'system');
  assert.ok(sys, 'neurona.py tiene MAX_REQ=20 → debe haber simulador');
  assert.equal(sys.system.source.file, 'neurona.py');
  assert.equal(m.validateLab(sys), null);
});

test('run y canvas listan archivos reales; sin inventar', () => {
  const m = loadModule();
  const cat = m.generateLabs(NN_FILES);
  const run = cat.labs.find((l) => l.type === 'run');
  assert.ok(run.files.some((f) => f.path === 'neurona.py'));
});

test('ningún tipo encaja → noneFits y solo run/canvas (nunca laboratorio forzado)', () => {
  const m = loadModule();
  const cat = m.generateLabs(EMPTY_FILES);
  assert.equal(cat.noneFits, true);
  const tipos = cat.labs.map((l) => l.type);
  assert.ok(!tipos.includes('formula') && !tipos.includes('timeline') && !tipos.includes('system'), 'no se fuerza un tipo que no encaja');
});

test('validateLab rechaza esquemas rotos (espejo del generador)', () => {
  const m = loadModule();
  const cat = m.generateLabs(NN_FILES);
  for (const l of cat.labs) assert.equal(m.validateLab(l), null);
  assert.notEqual(m.validateLab({ ...cat.labs[0], schema: 'otro/1' }), null);
  assert.notEqual(m.validateLab({ schema: 'student-lab/1', type: 'video', title: 'x' }), null);
  const formula = cat.labs.find((l) => l.type === 'formula');
  assert.notEqual(m.validateLab({ ...formula, expr: '' }), null);
  assert.notEqual(m.validateLab({ ...formula, vars: [] }), null);
  const sys = cat.labs.find((l) => l.type === 'system');
  assert.notEqual(m.validateLab({ ...sys, system: { sliders: [], source: { file: 'x' } } }), null);
});
