// Modo Student — ajustes (D2): parseo defensivo, persistencia y valores por defecto.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
  }).outputText, filename);
};
const {
  STUDENT_SETTINGS_KEY,
  STUDENT_DEFAULTS,
  parseStudentSettings,
  loadStudentSettings,
  saveStudentSettings,
  studentEnabled,
  parseModelChain,
  studentModelOrder,
} = require('../src/student/student_settings.ts');

function memStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    _map: m,
  };
}

// Defaults: modo apagado, función aprendizaje, tema Papel, investigación «Preguntar».
assert.deepEqual(parseStudentSettings(null), STUDENT_DEFAULTS);
assert.equal(studentEnabled(memStorage()), false);

// JSON inválido o de forma extraña cae a defaults, nunca rompe.
assert.deepEqual(parseStudentSettings('{no json'), STUDENT_DEFAULTS);
assert.deepEqual(parseStudentSettings('[1,2]'), STUDENT_DEFAULTS);
assert.deepEqual(parseStudentSettings('"texto"'), STUDENT_DEFAULTS);

// Campos desconocidos se ignoran; los válidos se conservan.
const parsed = parseStudentSettings(JSON.stringify({
  enabled: true, fn: 'empresa', tutorModels: 'hybrid', theme: 'cabin',
  research: 'never', gamification: 'hide', inventado: 1,
}));
assert.equal(parsed.enabled, true);
assert.equal(parsed.fn, 'empresa');
assert.equal(parsed.tutorModels, 'hybrid');
assert.equal(parsed.theme, 'cabin');
assert.equal(parsed.research, 'never');
assert.equal(parsed.gamification, 'hide');
assert.equal(parsed.inventado, undefined);

// Valores fuera de catálogo vuelven a su defecto (mutación: aceptar cualquiera).
const bad = parseStudentSettings(JSON.stringify({ fn: 'hack', theme: 'neon', research: 'siempre' }));
assert.equal(bad.fn, 'learning');
assert.equal(bad.theme, 'cabin', 'S9: el tema por defecto es «Como la cabina»');
assert.equal(bad.research, 'ask');

// saveStudentSettings fusiona y persiste; recargar devuelve lo guardado.
const store = memStorage();
const saved = saveStudentSettings({ enabled: true, fn: 'empresa' }, store);
assert.equal(saved.enabled, true);
assert.equal(saved.fn, 'empresa');
assert.equal(saved.theme, 'cabin', 'lo no tocado conserva su defecto (S9: cabina)');
assert.equal(parseStudentSettings(null).theme, 'cabin', 'S9: sin ajustes guardados, Student no cambia la apariencia');
assert.equal(store._map.get(STUDENT_SETTINGS_KEY), JSON.stringify(saved));

// Prueba del usuario (23-nov): la versión anterior guardaba `theme:'papel'` sin
// que nadie lo eligiera. Sin la marca themeExplicit, vuelve a la cabina.
assert.equal(parseStudentSettings(JSON.stringify({ enabled: true, theme: 'papel' })).theme, 'cabin', 'papel heredado sin elegir → cabina');
assert.equal(parseStudentSettings(JSON.stringify({ enabled: true, theme: 'papel', themeExplicit: true })).theme, 'papel', 'papel elegido se respeta');
const store2 = memStorage();
const chosen = saveStudentSettings({ theme: 'papel' }, store2);
assert.equal(chosen.themeExplicit, true, 'elegir el tema lo marca como elegido');
assert.equal(loadStudentSettings(store2).theme, 'papel');
// Modelo del tutor: «proveedor/modelo» o '' (automático); basura → automático.
assert.equal(parseStudentSettings(JSON.stringify({ tutorModel: 'openrouter/meta-llama/llama-3.3:free' })).tutorModel, 'openrouter/meta-llama/llama-3.3:free');
assert.equal(parseStudentSettings(JSON.stringify({ tutorModel: 'sin barra' })).tutorModel, '');
assert.equal(parseStudentSettings(JSON.stringify({ tutorModel: 42 })).tutorModel, '');
assert.equal(loadStudentSettings(store).enabled, true);
assert.equal(studentEnabled(store), true);

// Desactivar conserva el resto de ajustes (los estudios no se tocan: viven en .student/).
saveStudentSettings({ enabled: false }, store);
const after = loadStudentSettings(store);
assert.equal(after.enabled, false);
assert.equal(after.fn, 'empresa');

// Almacenamiento que lanza (cuota/modo privado) no rompe: devuelve el merge en memoria.
const throwing = {
  getItem: () => { throw new Error('quota'); },
  setItem: () => { throw new Error('quota'); },
};
const res = saveStudentSettings({ enabled: true }, throwing);
assert.equal(res.enabled, true);
assert.equal(loadStudentSettings(throwing).enabled, false, 'sin lectura fiable vuelven los defectos');

// Orden 7 (24-nov): lista de hasta 5 modelos en orden; el elegido va primero.
assert.deepEqual(parseModelChain(['a/1', 'a/1', 'mal', 3, 'b/2', 'c/3', 'd/4', 'e/5', 'f/6']), ['a/1', 'b/2', 'c/3', 'd/4', 'e/5']);
assert.deepEqual(parseModelChain('a/1'), []);
assert.deepEqual(parseStudentSettings(JSON.stringify({ modelChain: ['x/1', 'y/2'] })).modelChain, ['x/1', 'y/2']);
assert.deepEqual(studentModelOrder('b/2', ['a/1', 'b/2', 'c/3']), ['b/2', 'a/1', 'c/3']);
assert.deepEqual(studentModelOrder('', ['a/1']), [], 'Automático = el router elige');
assert.equal(studentModelOrder('z/9', ['a/1', 'b/2', 'c/3', 'd/4', 'e/5']).length, 5, 'tope de 5 contando el elegido');

console.log('STUDENT_SETTINGS: defaults, parseo, persistencia y cuota PASS');
