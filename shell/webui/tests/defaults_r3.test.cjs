// Orden 1 de la prueba del usuario (24-nov): por defecto, Unificada (B) y
// «DevAgents Ámbar» (maqueta). Un perfil con otro tema o disposición guardados
// (Student lo dejaba hasta el 23-nov) se restablece UNA vez; lo elegido
// después se conserva. Desde shell/webui: node tests/defaults_r3.test.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
  }).outputText, filename);
};
const reg = require('../src/design/theme_registry.ts');

function memStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), _map: m };
}

// La clave de disposición es la misma que usa layout.ts.
const layoutSrc = fs.readFileSync(path.join(__dirname, '../src/layout/layout.ts'), 'utf8');
assert.match(layoutSrc, new RegExp(`LAYOUT_KEY = '${reg.LAYOUT_STORAGE_KEY.replace(/\./g, '\\.')}'`));
assert.equal(reg.DEFAULT_THEME_ID, 'maqueta');

// Perfil del usuario: tema de Student y disposición A guardados sin la bandera.
const owner = memStorage({ 'devagents.theme': 'papel', 'devagents.layout.v1': 'A', 'devagents.theme.default-maqueta': '1' });
assert.equal(reg.resetDefaultsOnce(owner), true);
assert.equal(owner.getItem('devagents.theme'), 'maqueta');
assert.equal(owner.getItem('devagents.layout.v1'), 'B');

// Lo que se elige después se conserva: la segunda vez no toca nada.
owner.setItem('devagents.theme', 'nord');
owner.setItem('devagents.layout.v1', 'C');
assert.equal(reg.resetDefaultsOnce(owner), false);
assert.equal(owner.getItem('devagents.theme'), 'nord');
assert.equal(owner.getItem('devagents.layout.v1'), 'C');

// Instalación nueva: arranca en Ámbar y Unificada.
globalThis.localStorage = memStorage();
const tm = new reg.ThemeManager();
assert.equal(tm.getCurrentThemeId(), 'maqueta');
assert.equal(globalThis.localStorage.getItem('devagents.layout.v1'), 'B');

// Perfil con un tema guardado antes de esta versión: también Ámbar.
globalThis.localStorage = memStorage({ 'devagents.theme': 'papel', 'devagents.theme.default-maqueta': '1' });
assert.equal(new reg.ThemeManager().getCurrentThemeId(), 'maqueta');

console.log('PASS orden 1 (24-nov): Unificada + DevAgents Ámbar por defecto, restablecido una vez y respetando lo elegido después.');
