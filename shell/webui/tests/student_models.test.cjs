// Modo Student — modelo del tutor (23-nov, prueba del usuario): opciones del
// selector, CLIs de respaldo y aviso cuando no hay con qué responder.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
  }).outputText, filename);
};
const { tutorModelOptions, tutorCliFallbacks, noModelAdvice, studentModelError, modelErrorSections, studentErrorView, modelPickGroups } = require('../src/student/student_models.ts');

const providers = [
  { name: 'pago', enabled: true, is_free_tier: false, keys: [{ status: 'active' }], models: [{ name: 'grande', is_free: false }] },
  { name: 'libre', enabled: true, is_free_tier: true, keys: [{ status: 'active' }], models: [{ name: 'chat', is_free: true }, { name: 'embed-1', text_gen: false }, { name: 'caido', available: false }, { name: 'nemotron-de-pago', is_free: false }] },
  { name: 'local', enabled: true, local: true, keys: [], models: [{ name: 'llama' }] },
  { name: 'agotada', enabled: true, keys: [{ status: 'exhausted' }], models: [{ name: 'x' }] },
  { name: 'apagado', enabled: false, keys: [{ status: 'active' }], models: [{ name: 'y' }] },
];
const opts = tutorModelOptions(providers);
assert.deepEqual(opts.map((o) => o.id), ['local/llama', 'libre/chat', 'libre/nemotron-de-pago', 'pago/grande'], 'locales, luego gratuitos, luego de pago; solo con clave activa, texto y disponibles');
// Prueba del usuario 24-nov: un modelo de pago de un proveedor «free tier» (OpenRouter) no sale «(gratis)».
assert.doesNotMatch(opts.find((o) => o.id === 'libre/nemotron-de-pago').label, /gratis/);
assert.equal(opts.find((o) => o.id === 'libre/nemotron-de-pago').free, false);
assert.match(opts[0].label, /\(local\)/);
assert.match(opts[1].label, /\(gratis\)/);

const agents = [
  { cli: 'opencode', display: 'OpenCode', version: '1.2.3', session: 'sin_sesion', models: [{ slug: 'opencode/x', free: true }] },
  { cli: 'codex', display: 'Codex', version: '0.170.0', session: 'suscripcion', models: [] },
  { cli: 'roto', display: 'Roto', version: null, session: 'suscripcion', models: [] },
  { cli: 'sin', display: 'Sin', version: '1', session: 'sin_sesion', models: [{ slug: 'p', free: false }] },
];
assert.deepEqual(tutorCliFallbacks(agents), ['OpenCode', 'Codex'], 'CLIs instaladas con modelos gratuitos o suscripción');

assert.equal(noModelAdvice(opts, []), null);
assert.equal(noModelAdvice([], ['OpenCode']), null, 'con una CLI de respaldo no hay aviso');
const advice = noModelAdvice([], []);
assert.match(advice, /OpenCode/);
assert.match(advice, /clave API de un proveedor que ofrezca modelos gratuitos/);
assert.doesNotMatch(advice, /openrouter|groq|gemini|mistral|deepseek/i, 'no recomienda ningún proveedor concreto');

// Recorrido real 23-nov: el aviso de Codex remitía a un botón que Student no tiene.
const motor = 'sin modelo: Cohere/x: RateLimited; Codex (gpt) no pudo planificar: Codex no arrancó porque tienes instrucciones personales (AGENTS.md en tu carpeta de Codex) y DevAgents, por defecto, no se las pasa a los agentes externos. Pulsa «Heredar mis instrucciones» para usar tu configuración tal como funciona en tu terminal, o «Ahora no» para dejarlo así; puedes cambiarlo cuando quieras en Configuración › Agentes externos.';
const limpio = studentModelError(motor);
assert.doesNotMatch(limpio, /Pulsa «Heredar|Ahora no/, 'sin botones que en Student no existen');
assert.match(limpio, /activa «Heredar mis instrucciones personales» en Configuración › Agentes externos/);
assert.ok(limpio.includes('Cohere/x: RateLimited'), 'el resto del motivo se conserva');
assert.deepEqual(modelErrorSections(limpio).map((x) => x.id), ['providers', 'agents']);
assert.deepEqual(modelErrorSections('sin modelo: OpenRouter/x: Timeout').map((x) => x.id), ['providers']);
assert.deepEqual(modelErrorSections(''), []);

// Orden 8 (24-nov): el texto de la captura 5 del usuario, en una línea + detalle sin repetir.
{
  const raw = 'No puedo generar el examen con el modelo: sin modelo: no puedo generar el examen (2 intentos). el modelo elegido no respondió (RateLimited); OpenRouter/openrouter/free: RateLimited, Cohere/command-r7b-12-2024: RateLimited; Codex (gpt-6.2-sol) no pudo planificar: Codex no arrancó porque tienes instrucciones personales; OpenCode (opencode/beam-free) no pudo planificar: OpenCode no pudo arrancar (detalle técnico: SnapshotToolLarge).';
  const v = studentErrorView(raw);
  assert.equal(v.short, 'No hay ningún modelo disponible ahora mismo.');
  assert.ok(v.detail.includes('SnapshotToolLarge') && v.detail.includes('RateLimited'), 'el detalle conserva lo técnico');
  assert.equal(v.detail.toLowerCase().split('no puedo generar el examen').length - 1, 1, 'la frase repetida sale una vez');
  assert.deepEqual(v.sections.map((x) => x.id), ['providers', 'agents']);
  assert.equal(studentErrorView('E_LIST_ROOT_NOT_AUTHORIZED: Carpeta no autorizada').short, 'DevAgents ya no tiene permiso para leer la carpeta de este estudio.');
  assert.deepEqual(studentErrorView('E_LIST_ROOT_NOT_AUTHORIZED: Carpeta no autorizada').sections, []);
  assert.equal(studentErrorView('la lección no pasa el esquema: falta steps').short, 'El modelo respondió, pero con un formato que no se puede usar.');
  assert.ok(studentErrorView('Algo raro pasó en el disco. Y más texto').short.length <= 110);
  // Recorrido real 24-nov: respuesta con citas inventadas → su propia línea, sin «Proveedores».
  const cites = studentErrorView('No puedo generar el examen con el modelo: Citas inválidas: #2 (AGENTS.md): la cita no aparece en el archivo (2 intentos)');
  assert.match(cites.short, /citó frases que no están en tus archivos/);
  assert.deepEqual(cites.sections, []);
  assert.match(cites.detail, /AGENTS\.md/);
}
// Orden 7: tu lista arriba y en su orden (aunque un modelo no esté ahora), luego el resto.
{
  const opts = [{ id: 'a/1', label: 'a · 1', free: true, local: false }, { id: 'b/2', label: 'b · 2', free: true, local: false }];
  const g = modelPickGroups(opts, ['b/2', 'z/9']);
  assert.deepEqual(g.chain.map((o) => o.id), ['b/2', 'z/9']);
  assert.match(g.chain[1].label, /no disponible ahora/);
  assert.deepEqual(g.rest.map((o) => o.id), ['a/1']);
}

console.log('STUDENT_MODELS: selector, CLIs de respaldo y aviso sin modelos, errores con su ajuste PASS');
