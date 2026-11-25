// Generación Student por el puerto del tutor, con material y respuestas realistas.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
  }).outputText, filename);
};

const {
  extractJson, validateCitations, generateExamWithModel, generateLessonWithModel,
  generateExercisesWithModel, generateLabsWithModel,
} = require('../src/student/student_gen.ts');
const { buildTopics, gradeAnswer, studyPlan } = require('../src/student/student_exam.ts');
const { validateLesson } = require('../src/student/student_lesson.ts');
const { deterministicChecks } = require('../src/student/student_practice.ts');
const { evalExpr, generateLabs, validateLab } = require('../src/student/student_lab.ts');

const FILES = [
  { path: 'neurona.md', title: 'Neurona', content: '# La neurona artificial\n\nCalcula la suma ponderada z = w1·x1 + w2·x2 + b. El sesgo desplaza el resultado.\nReLU devuelve max(0, z).\nCon x=(2,3), w=(1,2), b=1 → z = 9.' },
  { path: 'neurona.py', title: 'Implementación', content: 'def neurona(x, w, b):\n    z = sum(xi*wi for xi, wi in zip(x, w)) + b\n    return max(0, z)\n' },
];
const TOPICS = buildTopics(FILES);
const TOPIC = TOPICS[0];
const cite = (file, quote) => ({ file, quote });
const weighted = cite('neurona.md', 'suma ponderada z = w1·x1 + w2·x2 + b');
const relu = cite('neurona.md', 'ReLU devuelve max(0, z)');
const example = cite('neurona.md', 'Con x=(2,3), w=(1,2), b=1 → z = 9');
const python = cite('neurona.py', 'return max(0, z)');
const EXAM = { questions: [
  { id: 'suma', topicId: TOPIC.id, type: 'choose', prompt: '¿Cuánto vale z con x=(2,3), w=(1,2) y b=1?',
    options: ['8', '9', '10', '12'], answerIndex: 1, source: example },
  { id: 'sesgo', topicId: TOPIC.id, type: 'explain', prompt: '¿Qué cambia si aumenta b y mantienes entradas y pesos?',
    idea: 'La suma se desplaza en la misma cantidad antes de aplicar ReLU.', source: weighted },
  { id: 'relu', topicId: TOPIC.id, type: 'code', prompt: 'Si z vale −4, ¿qué devuelve esta línea?',
    code: 'return max(0, z)', options: ['−4', '0', '4'], answerIndex: 1, source: python },
] };
const LESSON = {
  schema: 'student-lesson/1', title: 'De las entradas a ReLU', source: weighted,
  nodes: [{ id: 'x', label: 'Entradas' }, { id: 'z', label: 'Suma' }, { id: 'y', label: 'Salida' }],
  edges: [['x', 'z'], ['z', 'y']], learn: ['Calcular z y aplicar ReLU'],
  steps: [
    { kind: 'intro', title: 'Qué vas a calcular', text: 'Las entradas influyen según su peso.', source: weighted },
    { kind: 'idea', title: 'El sesgo', text: 'Añade un desplazamiento fijo antes de activar.', source: weighted },
    { kind: 'calc', title: 'Suma con dos entradas', text: 'Multiplica 2×1 y 3×2. Suma 1: obtienes 9.', source: example, nodes: ['x', 'z'], edgeIdx: [0], flow: [0] },
    { kind: 'case', title: 'Entrada negativa', text: 'Si z es −3, la salida se queda en cero.', source: relu, nodes: ['z', 'y'], flow: [1] },
    { kind: 'summary', title: 'Dos operaciones', text: 'Primero pondera y añade el sesgo. Después aplica el umbral.', source: python, learn: 0 },
  ],
};
const EXERCISES = { exercises: [
  { id: 'calculo', kind: 'numeric', topicId: TOPIC.id, topic: TOPIC.title,
    statement: 'Calcula z con x=(2,3), w=(1,2), b=1. Escribe solo el resultado.', source: example,
    hints: ['Calcula los dos productos antes de añadir b.'], keywords: ['pesos', 'sesgo'],
    numeric: { answer: 9, tol: 0 }, solution: '2×1 + 3×2 + 1 = 9' },
  { id: 'activacion', kind: 'order', topicId: TOPIC.id, topic: TOPIC.title,
    statement: 'Ordena las acciones antes de devolver el resultado.', source: python,
    hints: ['El sesgo se incorpora antes de activar.'], keywords: ['suma', 'ReLU'],
    orderItems: ['Multiplicar cada entrada por su peso', 'Añadir el sesgo a la suma', 'Aplicar ReLU'] },
  { id: 'neurona-py', kind: 'code', topicId: TOPIC.id, topic: TOPIC.title,
    statement: 'Implementa la función neurona(x, w, b).', source: python,
    hints: ['Usa max para aplicar el umbral.'], keywords: ['pesos', 'ReLU'],
    code: { file: '../../otro.py', tests: [{ label: 'Con sesgo positivo', expr: 'neurona([2,3], [1,2], 1) == 9' }] },
    solution: FILES[1].content },
] };
const LAB = {
  schema: 'student-lab/1', type: 'formula', title: 'Prueba la neurona', sources: [weighted, relu],
  expr: 'max(0, x1*w1 + x2*w2 + b)',
  vars: Object.entries({ x1: 2, w1: 1, x2: 3, w2: 2, b: 1 })
    .map(([key, value]) => ({ key, value, min: -5, max: 5, label: key })),
};

function port(value) {
  return { async completeText(prompt, system) {
    assert.match(prompt, /6000 caracteres por archivo/);
    assert.match(system, /solo JSON válido/);
    return {
      ok: true, provider: 'proveedor-prueba', model: 'tutor-prueba',
      text: 'Aquí va el resultado.\n' + '\x60\x60\x60json\n' + JSON.stringify(value) + '\n\x60\x60\x60',
    };
  } };
}

test('examen citado, corregible y con metadatos del tutor', async () => {
  const result = await generateExamWithModel(port(EXAM), TOPICS, FILES);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.provider, 'proveedor-prueba');
  assert.equal(result.model, 'tutor-prueba');
  assert.equal(result.questions.length, EXAM.questions.length);
  result.questions.forEach((q, i) => {
    const original = EXAM.questions[i];
    // Mismo contenido; las opciones solo cambian de orden y la correcta sigue siendo la misma.
    assert.deepEqual({ ...q, options: undefined, answerIndex: undefined }, { ...original, options: undefined, answerIndex: undefined });
    if (original.options) {
      assert.deepEqual([...q.options].sort(), [...original.options].sort());
      assert.equal(q.options[q.answerIndex], original.options[original.answerIndex]);
    }
  });
  const suma = result.questions[0];
  assert.equal(gradeAnswer(suma, { optionIndex: suma.answerIndex, confidence: 3 }).result, 'correct');
});

test('pulsar siempre la primera opción no aprueba un examen con las correctas delante', async () => {
  // Recorrido real del 24-nov: el modelo puso la correcta la primera y 4/4 salieron «correctas» así.
  const first = { questions: ['a', 'b', 'c', 'd'].map((id, i) => ({
    id: 'q' + id, topicId: TOPIC.id, type: 'choose', prompt: `Pregunta ${i + 1}: ¿cuánto vale z con x=(2,3), w=(1,2) y b=1?`,
    options: ['9', '8', '10', '12'], answerIndex: 0, source: example,
  })).slice(0, 3) };
  const result = await generateExamWithModel(port(first), TOPICS, FILES);
  assert.equal(result.ok, true, result.error);
  for (const q of result.questions) assert.equal(q.options[q.answerIndex], '9');
  const aciertos = result.questions.filter((q) => gradeAnswer(q, { optionIndex: 0, confidence: 3 }).result === 'correct');
  assert.ok(aciertos.length < result.questions.length, 'con la primera opción siempre no se aprueba todo');
});

test('lección citada con cinco pasos reproducibles', async () => {
  const result = await generateLessonWithModel(port(LESSON), TOPIC, FILES);
  assert.equal(result.ok, true, result.error);
  assert.equal(validateLesson(result.lesson), null);
  assert.equal(result.lesson.steps.length, 5);
  assert.deepEqual(result.lesson.steps[2].flow, [0]);
});

test('lección con una flecha a un nodo inexistente se repara en vez de fallar', async () => {
  // Caso real de la captura del 23-nov: «arista debe ser par [a,b] con nodos existentes».
  const broken = structuredClone(LESSON);
  broken.edges = [['x', 'z'], ['z', 'fantasma'], ['z', 'y']];
  broken.steps[3].flow = [2];
  broken.steps[3].nodes = ['z', 'y', 'fantasma'];
  const result = await generateLessonWithModel(port(broken), TOPIC, FILES);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.lesson.edges, [['x', 'z'], ['z', 'y']]);
  assert.deepEqual(result.lesson.steps[3].flow, [1]);
  assert.deepEqual(result.lesson.steps[3].nodes, ['z', 'y']);
});

test('práctica citada con rúbrica, corrección determinista y ruta local', async () => {
  const result = await generateExercisesWithModel(port(EXERCISES), TOPICS, FILES);
  assert.equal(result.ok, true, result.error);
  const [numeric, order, code] = result.exercises;
  assert.ok(deterministicChecks(numeric, { numericText: '9' }).every((check) => check.ok));
  assert.ok(deterministicChecks(order, { order: order.orderItems }).every((check) => check.ok));
  assert.deepEqual(numeric.keywords, ['pesos', 'sesgo']);
  assert.equal(code.code.file, '.student/practice/neurona-py.py');
  assert.equal(code.solution, undefined);
  assert.equal(code.code.referenceSolution, FILES[1].content);
  assert.equal(code.code.tests[0].expr, 'globals()["neurona"]([2,3], [1,2], 1) == 9');
  assert.ok(deterministicChecks(code, { codeOutput: 'CHECK prueba 1: Con sesgo positivo OK' })[0].ok);
});

test('laboratorio citado y evaluable; el tutor puede devolver noneFits', async () => {
  const result = await generateLabsWithModel(port(LAB), TOPIC, FILES);
  assert.equal(result.ok, true, result.error);
  assert.equal(validateLab(result.lab), null);
  const values = Object.fromEntries(result.lab.vars.map(({ key, value }) => [key, value]));
  assert.deepEqual(evalExpr(result.lab.expr, values), { ok: true, value: 9 });
  const none = await generateLabsWithModel(port({ noneFits: true }), TOPIC, FILES);
  assert.equal(none.ok, true, none.error);
  assert.equal(none.noneFits, true);
});

test('rechaza una cita inventada con su archivo y motivo', async () => {
  const bad = structuredClone(EXAM);
  bad.questions[0].source.quote = 'El resultado siempre es 42';
  const result = await generateExamWithModel(port(bad), TOPICS, FILES);
  assert.equal(result.ok, false, 'una cita inventada no debe llegar al panel');
  assert.match(result.error, /neurona\.md.*la cita no aparece/);
});

test('valida las citas de práctica, de cada paso y del laboratorio', async () => {
  const lesson = structuredClone(LESSON);
  delete lesson.steps[1].source;
  const practice = structuredClone(EXERCISES);
  practice.exercises[0].source.file = 'fuera.md';
  const lab = structuredClone(LAB);
  lab.sources[0].quote = 'Normalización por lotes';
  const results = await Promise.all([
    generateLessonWithModel(port(lesson), TOPIC, FILES),
    generateLabsWithModel(port(lab), TOPIC, FILES),
  ]);
  for (const result of results) {
    assert.equal(result.ok, false);
    assert.match(result.error, /Citas inválidas/);
  }
  // Recorrido real 23-nov (4º): un ejercicio con la cita mal se descarta y el resto se queda.
  const tolerant = await generateExercisesWithModel(port(practice), TOPICS, FILES);
  assert.equal(tolerant.ok, true, tolerant.error);
  assert.equal(tolerant.exercises.length, EXERCISES.exercises.length - 1, 'solo cae el de la cita mala');
  assert.ok(!tolerant.exercises.some((ex) => ex.id === EXERCISES.exercises[0].id));
  // Si no queda ninguno, el error dice por qué.
  const allBad = structuredClone(EXERCISES);
  for (const ex of allBad.exercises) ex.source.file = 'fuera.md';
  const none = await generateExercisesWithModel(port(allBad), TOPICS, FILES);
  assert.equal(none.ok, false);
  assert.match(none.error, /Ningún ejercicio válido: #1: cita que no aparece en el material/);
  assert.deepEqual(validateCitations([{ source: cite('neurona.py', 'SUM(XI*WI   FOR XI, WI IN ZIP(X, W))') }], FILES), []);
});

test('extrae el primer bloque, respeta cadenas y explica cuando falta JSON', async () => {
  assert.deepEqual(extractJson('Etiqueta [nota]. {"s":"} y \\""} {"s":"otro"}'),
    { ok: true, value: { s: '} y "' } });
  assert.deepEqual(extractJson('Salida: [1, -2, true]'), { ok: true, value: [1, -2, true] });
  const result = await generateExamWithModel({ completeText: async () => ({ ok: true, text: 'Respuesta en prosa.' }) }, TOPICS, FILES);
  assert.equal(result.ok, false);
  assert.match(result.error, /no contiene un bloque JSON válido/);
});

test('conserva el motivo del proveedor y de una excepción del puerto', async () => {
  const unavailable = await generateLessonWithModel({ completeText: async () => ({ ok: false, error: 'Proveedor ocupado' }) }, TOPIC, FILES);
  const rejected = await generateLabsWithModel({ completeText: async () => { throw new Error('Sin conexión'); } }, TOPIC, FILES);
  assert.deepEqual(unavailable, { ok: false, error: 'sin modelo: no puedo generar la lección (2 intentos). Proveedor ocupado' });
  assert.deepEqual(rejected, { ok: false, error: 'sin modelo: no puedo generar el laboratorio (2 intentos). Sin conexión' });
  // Recorrido real 23-nov: un fallo transitorio («ModelNotFound») se reintenta una vez.
  let calls = 0;
  const flaky = await generateLabsWithModel({ completeText: async () => (++calls === 1
    ? { ok: false, error: 'ModelNotFound' }
    : { ok: true, provider: 'p', model: 'm', text: JSON.stringify({ noneFits: true }) }) }, TOPIC, FILES);
  assert.equal(calls, 2, 'un reintento tras el fallo transitorio');
  assert.equal(flaky.ok, true, flaky.error);
});

test('rechaza opciones sin respuesta, pruebas ejecutables libres y fórmulas ajenas al catálogo', async () => {
  const exam = structuredClone(EXAM);
  exam.questions[0].answerIndex = 9;
  const practice = structuredClone(EXERCISES);
  practice.exercises[2].code.tests[0].expr = 'neurona([2,3], [1,2], 1) == otras_funciones()';
  const lab = { ...LAB, expr: 'sum(xi*wi for xi, wi in zip(x, w))' };
  const results = await Promise.all([
    generateExamWithModel(port(exam), TOPICS, FILES),
    generateLabsWithModel(port(lab), TOPIC, FILES),
  ]);
  for (const result of results) assert.equal(result.ok, false);
  assert.match(results[1].error, /función no permitida: sum/);
  // La prueba ejecutable libre no llega nunca a la práctica: ese ejercicio se descarta.
  const prac = await generateExercisesWithModel(port(practice), TOPICS, FILES);
  assert.equal(prac.ok, true, prac.error);
  assert.ok(!prac.exercises.some((ex) => ex.id === EXERCISES.exercises[2].id), 'el ejercicio con prueba libre cae');
});

test('una respuesta inválida se reintenta diciéndole al modelo qué estaba mal', async () => {
  const prompts = [];
  const lab = { ...LAB, expr: 'sum(xi*wi for xi, wi in zip(x, w))' };
  const result = await generateLabsWithModel({ completeText: async (p) => {
    prompts.push(p);
    return { ok: true, provider: 'p', model: 'm', text: JSON.stringify(prompts.length === 1 ? lab : { noneFits: true }) };
  } }, TOPIC, FILES);
  assert.equal(prompts.length, 2, 'un reintento tras la respuesta inválida');
  assert.match(prompts[1], /Tu respuesta anterior no era válida: .*función no permitida: sum/);
  assert.equal(result.ok, true, result.error);
  // Si las dos fallan, el motivo llega con «(2 intentos)».
  const twice = await generateLabsWithModel(port(lab), TOPIC, FILES);
  assert.match(twice.error, /función no permitida: sum.*\(2 intentos\)/);
});

test('acepta el paso idea literal con question null del motor', () => {
  const engine = JSON.parse('{"schema":"student-lesson/1","title":"La neurona artificial","nodes":[{"id":"n0","label":"La neurona artificial"}],"edges":[],"learn":["La neurona artificial"],"steps":[{"kind":"intro","title":"La neurona artificial","subtitle":"","text":"Presentación","key":"","nodes":["n0"],"edgeIdx":[],"flow":[],"changes":[],"question":null,"learn":0},{"kind":"idea","title":"La neurona artificial","subtitle":"","text":"Fuente: neurona.md","key":"La idea central del tema, tal como la cuenta el archivo.","nodes":["n0"],"edgeIdx":[],"flow":[],"changes":[],"question":null,"learn":0},{"kind":"summary","title":"Resumen","subtitle":"","text":"Repaso","key":"","nodes":[],"edgeIdx":[],"flow":[],"changes":[],"question":null,"learn":0}]}');
  assert.equal(validateLesson(engine), null);
});

test('fusiona apunte y código en los dos órdenes, y recomienda iniciar una vez', () => {
  for (const inputs of [FILES, [...FILES].reverse()]) {
    const topics = buildTopics(inputs);
    assert.equal(topics.length, 1);
    assert.equal(topics[0].title, 'La neurona artificial');
    assert.equal(topics[0].file, 'neurona.md');
    assert.deepEqual([...topics[0].files].sort(), FILES.map((file) => file.path));
    assert.deepEqual(topics[0].prereqs, []);
  }
  const topics = buildTopics([...FILES, { path: 'red.md', title: 'Red', content: 'Usa [neurona](neurona.py).' }]);
  assert.deepEqual(topics[1].prereqs, [topics[0].id]);
  const steps = studyPlan(topics, topics.map(({ id }) => ({ topicId: id, label: 'nuevo', score: 0 })));
  assert.match(steps[0].reason, /empieza por aquí/);
  assert.doesNotMatch(steps[1].reason, /empieza por aquí/);
  assert.equal(generateLabs([FILES[1]]).labs.some((lab) => lab.type === 'formula'), false);
});

test('valida las citas dentro del fragmento que realmente recibió el tutor', async () => {
  // 23-nov (integración): los archivos del tema reciben 6000 caracteres; la
  // cita queda pasado ese límite, fuera de lo que el tutor recibió.
  const long = { ...FILES[0], content: '.'.repeat(7000) + example.quote };
  const exam = { questions: [EXAM.questions[0]] };
  const result = await generateExamWithModel(port(exam), TOPICS, [long, FILES[1]]);
  assert.equal(result.ok, false);
  assert.match(result.error, /la cita no aparece/);
});
