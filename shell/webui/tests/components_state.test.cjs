// F2 (D4): estado de componentes — la regla «un componente no instalado no
// se presenta como instalado» y la advertencia única para todos los modos.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
  }).outputText, filename);
};
const {
  componentStateLabel,
  componentPillClass,
  componentUsable,
  componentMissingWarning,
  STUDENT_COMPONENTS_LOADING_TEXT,
  STUDENT_COMPONENTS_TIMEOUT_TEXT,
  studentComponentsView,
} = require('../src/components/component_state.ts');

// Estados cerrados del probe.
assert.equal(componentStateLabel('running'), 'En marcha');
assert.equal(componentStateLabel('installed-stopped'), 'Instalado · parado');
assert.equal(componentStateLabel('not-installed'), 'No instalado');
assert.equal(componentStateLabel('not-implemented'), 'Sin implementar');
assert.equal(componentStateLabel('error'), 'Error de sonda');

// REGLA CLAVE: nada que no sea running/installed-stopped puede leerse como
// instalado. Estado desconocido, vacío, nulo y error → «No instalado» o un
// texto igualmente no instalado; jamás «En marcha» ni «Instalado · parado».
for (const bad of ['not-installed', 'not-implemented', 'error', 'installed',
                   'false', '', null, undefined, 'RANDOM_STATE', 0]) {
  const label = componentStateLabel(bad);
  assert(label !== 'En marcha' && label !== 'Instalado · parado',
         `estado ${JSON.stringify(bad)} no debe leerse como instalado: ${label}`);
}
assert.equal(componentStateLabel('installed'), 'No instalado',
             'el estado "installed" no existe en el contrato; no se inventa');

// Pildoras: solo running/installed-stopped llevan color de estado.
assert.equal(componentPillClass('running'), 'pill--online');
assert.equal(componentPillClass('installed-stopped'), 'pill--warn');
for (const bad of ['not-installed', 'not-implemented', 'error', 'installed', '', null, undefined]) {
  assert.equal(componentPillClass(bad), '', `pildora de ${JSON.stringify(bad)} debe ir apagada`);
}

// Usabilidad: solo running e installed-stopped (piezas que se arrancan bajo
// demanda). Todo lo demás — incluido lo desconocido — no es usable.
assert.equal(componentUsable('running'), true);
assert.equal(componentUsable('installed-stopped'), true);
for (const bad of ['not-installed', 'not-implemented', 'error', 'installed', '', null, undefined]) {
  assert.equal(componentUsable(bad), false, `${JSON.stringify(bad)} no debe ser usable`);
}

// La advertencia es la MISMA desde cualquier modo (D4).
const w = componentMissingWarning('Ollama');
assert(w.includes('Ollama') && w.includes('Componentes'), w);
assert.equal(componentMissingWarning('Open Design'), componentMissingWarning('Open Design'));

// S20 · Panel de Student: los TRES estados visibles. El arnés no monta el DOM
// (settings_memory necesita Chromium); lo que se prueba aquí es la pieza pura
// que decide el estado, y que el texto de carga y el tope de 15 s existen y no
// se quedan para siempre.
assert(STUDENT_COMPONENTS_LOADING_TEXT.trim().length > 0, 'estado de carga con texto');
assert(/Sondeando/i.test(STUDENT_COMPONENTS_LOADING_TEXT), STUDENT_COMPONENTS_LOADING_TEXT);
assert(/15 s/.test(STUDENT_COMPONENTS_TIMEOUT_TEXT), 'el tope de carga deja un mensaje');

// Resultado: solo las cuatro piezas de Student, con sus etiquetas cerradas.
const ready = studentComponentsView({ components: [
  { id: 'ollama', name: 'Ollama', state: 'running' },
  { id: 'opendesign', name: 'Open Design', state: 'installed-stopped' },
  { id: 'wsl', name: 'WSL / Docker Desktop', state: 'running' },
  { id: 'docker', name: 'Docker', state: 'not-installed' },
  { id: 'voice', name: 'Voz (dictado)', state: 'not-implemented' },
] });
assert.equal(ready.kind, 'ready', 'con datos hay resultado');
assert.deepEqual(ready.components.map((c) => c.id), ['ollama', 'opendesign', 'wsl', 'docker']);
assert.equal(componentStateLabel(ready.components[0].state), 'En marcha');
assert.equal(componentStateLabel(ready.components[1].state), 'Instalado · parado');
assert.equal(componentStateLabel(ready.components[3].state), 'No instalado');

// Error con motivo: una sonda sin datos o sin las piezas de Student NO puede
// quedarse en «Sondeando…» ni pintarse como resultado vacío.
for (const bad of [null, undefined, {}, { components: [] },
                   { components: [{ id: 'voice', name: 'Voz', state: 'not-implemented' }] }]) {
  const view = studentComponentsView(bad);
  assert.equal(view.kind, 'error', `sonda ${JSON.stringify(bad)} debe dar error visible`);
  assert(view.reason.trim().length > 0, `el error de ${JSON.stringify(bad)} lleva motivo`);
}

console.log('COMPONENT_STATE: etiquetas, pildoras, usabilidad y advertencia única PASS');
console.log('COMPONENT_STATE S20: carga (tope 15 s), resultado y error con motivo PASS');

// Orden 5 (24-nov): «Componentes» en la barra de estado. Verde = instalado
// (en marcha o parado), gris = no instalado o desconocido; sin filas inventadas.
{
  const { statusComponentRows, statusComponentsHtml, componentInstalled } = require('../src/components/status_components.ts');
  const probe = [
    { id: 'voice', name: 'Voz', state: 'not-implemented' },
    { id: 'opendesign', name: 'Open Design', state: 'not-installed', detail: 'Sin repositorio' },
    { id: 'ollama', name: 'Ollama (modelos locales)', state: 'installed-stopped' },
    { id: 'wsl', name: 'WSL / Docker Desktop', state: 'running' },
    { id: 'docker', name: 'Docker', state: 'raro' },
  ];
  const rows = statusComponentRows(probe);
  assert.deepEqual(rows.map((r) => [r.id, r.installed]), [['ollama', true], ['wsl', true], ['docker', false], ['opendesign', false]]);
  assert.equal(rows[0].label, 'Instalado · parado');
  assert.equal(componentInstalled(undefined), false);
  const html = statusComponentsHtml(rows);
  assert.equal((html.match(/cpop__row is-installed/g) || []).length, 2, 'dos círculos verdes');
  assert.doesNotMatch(html, /Voz/, 'las piezas sin implementar no se listan');
  assert.doesNotMatch(html, /data-cpop-open-design/, 'Abrir Open Design solo si está instalado');
  assert.match(statusComponentsHtml(statusComponentRows([{ id: 'opendesign', name: 'Open Design', state: 'installed-stopped' }])), /data-cpop-open-design/);
  assert.match(statusComponentsHtml([]), /no devolvió componentes/);
  console.log('STATUS_COMPONENTS (orden 5): verde instalado, gris no instalado, sin inventar PASS');
}

// Una clave añadida por la API del puente (fuera del formulario) aparecía en
// Configuración solo tras pulsar «Actualizar». Ahora el CoreApi avisa con
// devagents:keys-changed y Configuración relee la lista y la repinta.
{
  const listeners = {};
  const prevDocument = global.document, prevWindow = global.window, prevEvent = global.CustomEvent;
  global.document = {
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    dispatchEvent: (event) => { (listeners[event.type] || []).forEach((fn) => fn(event)); return true; },
    querySelectorAll: () => [], getElementById: () => null,
    documentElement: { style: { setProperty() {} }, dataset: {} },
  };
  global.window = { localStorage: { getItem: () => null, setItem() {} }, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
  global.CustomEvent = class { constructor(type) { this.type = type; } };
  const { CoreApi, KEYS_CHANGED_EVENT } = require('../src/bridge/core_api.ts');
  const { UnifiedSettingsPanel } = require('../src/panes/settings_memory.ts');
  const run = (async () => {
    // 1) Cada llamada que cambia claves emite el evento tras responder el motor.
    const sent = [];
    const api = new CoreApi({ send: async (kind, payload) => { sent.push([kind, payload]); return { status: 'ok', payload: { added: true, removed: true, updated: true } }; } });
    let fired = 0;
    document.addEventListener(KEYS_CHANGED_EVENT, () => { fired += 1; });
    await api.addKey('OpenRouter', 'api', 'clave-falsa');
    await api.removeKey('OpenRouter', 'api');
    await api.setKeyMeta('OpenRouter', 'api', { priority: 1 });
    await api.setKeyBilling('OpenRouter', 'api', 'free');
    assert.equal(fired, 4, 'añadir, quitar, metadatos y facturación avisan');
    // 2) Configuración, con la sección de proveedores a la vista, relee y repinta.
    const panel = Object.create(UnifiedSettingsPanel.prototype);
    const body = { innerHTML: '' };
    let painted = 0, bound = 0;
    Object.assign(panel, {
      section: 'providers', providersLoaded: true, keys: [], providersError: null,
      container: { isConnected: true, querySelector: (sel) => (sel === '#settings-body' ? body : null) },
      core: { listKeys: async () => [{ provider: 'OpenRouter', label: 'api' }] },
      providersMarkup() { return 'claves:' + this.keys.map((k) => k.label).join(','); },
      setSectionMarkup(target, html) { painted += 1; target.innerHTML = html; },
      bindProvidersEvents() { bound += 1; },
    });
    await panel.onKeysChanged();
    assert.equal(body.innerHTML, 'claves:api', 'la clave nueva aparece sin pulsar Actualizar');
    assert.deepEqual([painted, bound], [1, 1]);
    // En otra sección solo se relee: no se pinta encima de lo que el usuario mira.
    panel.section = 'models';
    await panel.onKeysChanged();
    assert.equal(painted, 1);
    console.log('CLAVES: la lista de Configuración se refresca cuando una clave cambia por cualquier camino PASS');
  })();
  run.finally(() => { global.document = prevDocument; global.window = prevWindow; global.CustomEvent = prevEvent; })
    .catch((error) => { console.error(error); process.exitCode = 1; });
}
