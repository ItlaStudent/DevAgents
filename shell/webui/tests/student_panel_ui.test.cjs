// Modo Student — recorrido de interfaz REAL del panel (S19, 23-nov-2026).
//
// DOM real en Chromium headless por CDP (mismo arnés que
// code_copy_file_actions.test.cjs). El panel se empaqueta con esbuild tal cual
// se usa en la cabina. El core es un doble que se comporta COMO EL HOST:
//   - doc.save no crea carpetas (E_SAVE_UNSAFE si falta el padre);
//   - doc.open devuelve readOnly:true;
//   - fs.list/fs.mkdir/doc.* solo bajo raíces concedidas; la carpeta del
//     estudio está FUERA de la carpeta de trabajo y solo se concede con el
//     selector del estudio (dialog.pickStudyFolder);
//   - core.complete responde como un modelo (JSON con citas) o falla.
// Recorre: crear estudio (S11, S1, S3), Inicio con tutor a la derecha (S8) y
// sin rutas absolutas (S15), examen generado por el modelo con fallo visible y
// reintento (S6, S7), «Siguiente» explicado (S5), ruta, lección (S4/S7),
// práctica (S17), laboratorio (S10), apuntes editables (S12), Ctrl K (S16) y
// un error de guardado visible en pantalla (S6).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const esbuild = require('esbuild');
const ts = require('typescript');
const { resolveBrowser } = require('../../../tests/browser_resolver.cjs');

require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
  }).outputText, filename);
};
const { buildTopics } = require('../src/student/student_exam.ts');

const WS = 'C:\\ws';
const STUDY = 'D:\\apuntes\\redes';
const FILES = {
  'neurona.md': '# La neurona artificial\n\nCalcula la suma ponderada z = w1·x1 + w2·x2 + b. El sesgo desplaza el resultado.\nReLU devuelve max(0, z).\nCon x=(2,3), w=(1,2), b=1 → z = 9.\n',
  'neurona.py': 'def neurona(x, w, b):\n    z = sum(xi*wi for xi, wi in zip(x, w)) + b\n    return max(0, z)\n',
};
const topics = buildTopics(Object.entries(FILES).map(([p, content]) => ({ path: p, title: p, content })));
const T = topics[0].id;
const cite = (file, quote) => ({ file, quote });
const weighted = cite('neurona.md', 'suma ponderada z = w1·x1 + w2·x2 + b');
const relu = cite('neurona.md', 'ReLU devuelve max(0, z)');
const example = cite('neurona.md', 'Con x=(2,3), w=(1,2), b=1 → z = 9');
const python = cite('neurona.py', 'return max(0, z)');
const MODEL = {
  exam: { questions: topics.flatMap((t, i) => [
    { id: `suma-${i}`, topicId: t.id, type: 'choose', prompt: '¿Cuánto vale z con x=(2,3), w=(1,2) y b=1?', options: ['8', '9', '10', '12'], answerIndex: 1, source: example },
    { id: `sesgo-${i}`, topicId: t.id, type: 'explain', prompt: '¿Qué cambia si aumenta b?', idea: 'La suma se desplaza antes de ReLU.', source: weighted },
    { id: `relu-${i}`, topicId: t.id, type: 'code', prompt: 'Si z vale −4, ¿qué devuelve esta línea?', code: 'return max(0, z)', options: ['−4', '0', '4'], answerIndex: 1, source: python },
  ]) },
  lesson: {
    schema: 'student-lesson/1', title: 'De las entradas a ReLU', source: weighted,
    nodes: [{ id: 'x', label: 'Entradas' }, { id: 'z', label: 'Suma' }, { id: 'y', label: 'Salida' }],
    edges: [['x', 'z'], ['z', 'y']], learn: ['Calcular z y aplicar ReLU'],
    steps: [
      { kind: 'intro', title: 'Qué vas a calcular', text: 'Las entradas influyen según su peso.', source: weighted, question: null },
      { kind: 'idea', title: 'El sesgo', text: 'Añade un desplazamiento fijo antes de activar.', source: weighted, question: null },
      { kind: 'calc', title: 'Suma con dos entradas', text: 'Multiplica 2×1 y 3×2. Suma 1: obtienes 9.', source: example, nodes: ['x', 'z'], edgeIdx: [0], flow: [0] },
      { kind: 'case', title: 'Entrada negativa', text: 'Si z es −3, la salida se queda en cero.', source: relu, nodes: ['z', 'y'], flow: [1] },
      { kind: 'summary', title: 'Dos operaciones', text: 'Primero pondera y suma el sesgo; después aplica el umbral.', source: python, learn: 0 },
    ],
  },
  practice: { exercises: [
    { id: 'calculo', kind: 'numeric', topicId: T, topic: topics[0].title, statement: 'Calcula z con x=(2,3), w=(1,2), b=1. Escribe solo el resultado.', source: example,
      hints: ['Calcula los dos productos antes de añadir b.'], keywords: ['pesos', 'sesgo'], numeric: { answer: 9, tol: 0 }, solution: '2×1 + 3×2 + 1 = 9' },
  ] },
  lab: { schema: 'student-lab/1', type: 'formula', title: 'Prueba la neurona', sources: [weighted, relu], expr: 'max(0, x1*w1 + x2*w2 + b)',
    vars: Object.entries({ x1: 2, w1: 1, x2: 3, w2: 2, b: 1 }).map(([key, value]) => ({ key, value, min: -5, max: 5, label: key })) },
};

function bundle() {
  const out = esbuild.buildSync({
    stdin: {
      contents: "import { StudentPanel } from './student/student_panel'; import { injectStylesheet } from './design/stylesheet'; window.__st = { StudentPanel, injectStylesheet };",
      resolveDir: path.join(__dirname, '../src'), loader: 'ts',
    },
    bundle: true, format: 'iife', write: false, platform: 'browser', target: 'es2020', logLevel: 'silent',
  });
  return out.outputFiles[0].text;
}

// Core falso con reglas del host; vive en la página.
const FAKE_CORE = (ws, study, files, model) => `(() => {
  const norm = (p) => String(p).replace(/\\//g, '\\\\').replace(/\\\\+$/, '').toLowerCase();
  const parent = (p) => norm(p).replace(/\\\\[^\\\\]+$/, '');
  const dirs = new Set([norm(${JSON.stringify(ws)}), norm(${JSON.stringify(study)}), norm('D:\\\\apuntes')]);
  const fileMap = new Map();
  for (const [n, c] of Object.entries(${JSON.stringify(files)})) fileMap.set(norm(${JSON.stringify(study)} + '\\\\' + n), c);
  const granted = [norm(${JSON.stringify(ws)})];
  const ok = (p) => granted.some((r) => norm(p) === r || norm(p).startsWith(r + '\\\\'));
  const model = ${JSON.stringify(model)};
  window.fsState = { dirs, fileMap, granted };
  window.modelDown = false;
  window.modelDelay = 0;
  window.failSave = '';
  window.calls = [];
  window.core = {
    async listDir(p) {
      if (!p) return { root: ${JSON.stringify(ws)}, entries: [] };
      if (!ok(p) || !dirs.has(norm(p))) throw new Error('E_LIST_ROOT_NOT_AUTHORIZED: Carpeta no autorizada o insegura');
      const entries = [];
      for (const d of dirs) if (parent(d) === norm(p) && d !== norm(p)) entries.push({ name: d.split('\\\\').pop(), path: d, isDir: true });
      for (const f of fileMap.keys()) if (parent(f) === norm(p)) entries.push({ name: f.split('\\\\').pop(), path: f, isDir: false });
      return { root: ${JSON.stringify(ws)}, entries };
    },
    async mkdir(par, name) {
      if (!ok(par) || !dirs.has(norm(par))) throw new Error('E_CREATE_NOT_AUTHORIZED: La ruta de creación no está autorizada');
      const p = norm(par) + '\\\\' + name.toLowerCase();
      if (dirs.has(p)) throw new Error('E_CREATE_EXISTS');
      dirs.add(p); return { path: p };
    },
    async openDoc(p) {
      if (!ok(p) || !fileMap.has(norm(p))) throw new Error('E_OPEN_DENIED: No se pudo abrir el documento');
      return { path: p, content: fileMap.get(norm(p)), readOnly: true };
    },
    async saveDoc(p, content) {
      if (window.failSave && norm(p).includes(window.failSave)) throw new Error('E_SAVE_NOT_AUTHORIZED: disco protegido (prueba)');
      if (!ok(p)) throw new Error('E_SAVE_NOT_AUTHORIZED: La ruta de guardado no está autorizada');
      if (!dirs.has(parent(p))) throw new Error('E_SAVE_UNSAFE: Guardado denegado: ruta insegura');
      fileMap.set(norm(p), content); return { saved: true };
    },
    async pickStudyFolder() { granted.push(norm(${JSON.stringify(study)})); return { cancelled: false, path: ${JSON.stringify(study)} }; },
    async pickFolder() { throw new Error('pickFolder no debe usarse para crear estudios'); },
    async completeText(prompt, system) {
      window.calls.push(prompt.slice(0, 60));
      if (window.modelDelay) { await new Promise((r) => setTimeout(r, window.modelDelay)); window.lateAnswers = (window.lateAnswers || 0) + 1; }
      if (window.modelDown) return { ok: false, error: 'sin proveedor configurado (prueba)' };
      const wrap = (v) => ({ ok: true, provider: 'proveedor-prueba', model: 'tutor-prueba', text: '\\x60\\x60\\x60json\\n' + JSON.stringify(v) + '\\n\\x60\\x60\\x60' });
      if (prompt.includes('{questions:')) return wrap(model.exam);
      if (prompt.includes('student-lesson/1')) return wrap(model.lesson);
      if (prompt.includes('exercises')) return wrap(model.practice);
      if (prompt.includes('student-lab')) return wrap(model.lab);
      return { ok: true, provider: 'proveedor-prueba', model: 'tutor-prueba', text: 'La suma ponderada combina entradas y pesos (neurona.md).' };
    },
    async completeTextStudent(prompt, system, preferred) {
      window.calls.push('PREF:' + preferred);
      return window.core.completeText(prompt, system);
    },
    async listProviders() {
      return [
        { name: 'proveedor-libre', enabled: true, is_free_tier: true, keys: [{ status: 'active' }], models: [{ name: 'modelo-gratis', is_free: true, text_gen: true }, { name: 'imagen-x', text_gen: false }] },
        { name: 'sin-clave', enabled: true, is_free_tier: true, keys: [], models: [{ name: 'no-sale', is_free: true }] },
      ];
    },
    async getExternalAgents() { return []; },
    async getPlanModel() { return { provider: 'otro-fabricante' }; },
    async studentLesson() { throw new Error('la lección del motor solo se usa como vista de apuntes'); },
    async ptySpawn() { throw new Error('sin terminal en la prueba'); },
  };
})()`;

async function main() {
  const executable = resolveBrowser();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'student-ui-'));
  const html = path.join(profile, 'st.html');
  fs.writeFileSync(html, '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><div id="host" style="width:1280px;height:860px"></div></body></html>');
  const child = spawn(executable, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--disable-background-networking', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true });
  let buffer = '', next = 0, session, stderr = '';
  const pending = new Map();
  const browserErrors = [];
  child.stderr.on('data', (d) => { stderr += d; });
  const failAll = (error) => { for (const r of pending.values()) { clearTimeout(r.timer); r.reject(error); } pending.clear(); };
  child.on('error', failAll);
  child.on('exit', (code) => failAll(Error(`Browser exit ${code}: ${stderr}`)));
  child.stdio[4].on('data', (data) => {
    buffer += data.toString();
    let i;
    while ((i = buffer.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1);
      if (msg.method === 'Runtime.exceptionThrown') browserErrors.push(JSON.stringify(msg.params.exceptionDetails).slice(0, 400));
      const r = pending.get(msg.id);
      if (r) { clearTimeout(r.timer); pending.delete(msg.id); msg.error ? r.reject(Error(JSON.stringify(msg.error))) : r.resolve(msg.result); }
    }
  });
  const send = (method, params = {}, sessionId = session) => new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`Timeout ${method}`)); }, 20000);
    pending.set(id, { resolve, reject, timer });
    child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert(!r.exceptionDetails, JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (sel) => evaluate(`!!document.querySelector(${JSON.stringify(sel)})`);
  const text = (sel) => evaluate(`(document.querySelector(${JSON.stringify(sel)})||{}).textContent||''`);
  const until = async (expr, label, ms = 6000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await evaluate(expr)) return; await wait(60); }
    throw new Error(`Timeout esperando: ${label}`);
  };
  async function click(sel) {
    await until(`!!document.querySelector(${JSON.stringify(sel)})`, sel);
    const p = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({block:'center'}); const r = e.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 }; })()`);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
    await wait(80);
  }
  const fileExists = (p) => evaluate(`window.fsState.fileMap.has(${JSON.stringify(p.toLowerCase())})`);
  const steps = [];
  try {
    const url = pathToFileURL(html).href;
    const { targetId } = await send('Target.createTarget', { url }, undefined);
    session = (await send('Target.attachToTarget', { targetId, flatten: true }, undefined)).sessionId;
    await send('Runtime.enable');
    await until(`document.readyState==='complete' && !!document.getElementById('host')`, 'documento');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    await evaluate(bundle());
    await evaluate(FAKE_CORE(WS, STUDY, FILES, MODEL));
    await evaluate(`(() => { window.__st.injectStylesheet(); window.panel = new window.__st.StudentPanel(window.core); return window.panel.show(document.getElementById('host')); })()`);

    // --- S11: crear estudio con tipo elegible; S8 tutor a la derecha --------
    await until(`!!document.querySelector('[data-st-kind="empresa"]')`, 'formulario de nuevo estudio');
    assert(await q('[data-st="tutor-pane"]'), 'S8: hay panel del tutor a la derecha desde Inicio');
    await click('[data-st-kind="empresa"]');
    assert.equal(await evaluate(`document.querySelector('[data-st-kind="empresa"]').getAttribute('aria-pressed')`), 'true', 'S11: Empresa Tech elegible');
    await click('[data-st-kind="learning"]');
    await click('[data-st="pick-folder"]');
    await until(`!!document.querySelector('[data-st="start-exam"]')`, 'estudio creado');
    // S1 + S3: carpetas creadas y datos en la carpeta del estudio (fuera de la de trabajo).
    assert(await fileExists('d:\\apuntes\\redes\\.student\\studies\\redes\\study.json'), 'S1/S3: study.json en <carpeta del estudio>/.student/');
    assert(await fileExists('c:\\ws\\.student\\profile.json'), 'S1: índice de estudios en la carpeta de trabajo');
    // S15: sin rutas absolutas en pantalla.
    const content = await text('[data-st="content"]');
    assert(!content.includes('D:\\apuntes'), 'S15: la ruta absoluta no se muestra');
    assert(content.includes('redes'), 'S15: se muestra el nombre de la carpeta');
    assert(await q('[data-st="tutor-pane"] [data-st-tutor-input]'), 'S8: el tutor está con el estudio abierto');
    steps.push('crear estudio (S1,S3,S8,S11,S15)');
    // Orden 6 (24-nov): «Inicio» es su propia pestaña, la primera y la activa.
    // Ronda 4 (24-nov): pestaña «Ruta» entre Inicio y Aprender, oculta mientras no hay ruta.
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-st-tab]')].map((b) => b.textContent.trim())`), ['Inicio', 'Ruta', 'Aprender', 'Práctica', 'Laboratorio', 'Apuntes']);
    assert(await evaluate(`document.querySelector('[data-st-tab="route"]').hidden`), 'ronda 4: sin ruta, la pestaña Ruta no se ve');
    assert(await evaluate(`document.querySelector('[data-st-tab="home"]').classList.contains('is-active')`), 'orden 6: Inicio activo');
    // «Aprender» sin nada generado vuelve a Inicio.
    await click('[data-st-tab="learn"]');
    assert(await evaluate(`document.querySelector('[data-st-tab="home"]').classList.contains('is-active')`), 'orden 6: Aprender vacío vuelve a Inicio');
    // Orden 9: el examen es opcional; la acción principal es empezar la ruta.
    assert.equal((await text('[data-st="skip-exam"]')).trim(), 'Empezar la ruta', 'orden 9: Empezar la ruta');
    assert(!(await text('[data-st="content"]')).includes('obligatorio'), 'orden 9: ya no dice obligatorio');
    // Orden 3: barra de estudios visible.
    assert.equal(await evaluate(`document.querySelector('.st-view').dataset.stLeft`), 'studies');
    steps.push('Inicio separado, examen opcional (órdenes 6 y 9)');

    // S11: con un estudio ya creado, «Nuevo estudio» vuelve a ofrecer los dos tipos.
    await click('[data-st="new-study"]');
    assert(await q('[data-st-kind="empresa"]'), 'S11: con estudios, el formulario ofrece Empresa Tech');
    await click('[data-st="cancel-new"]');
    await until(`!!document.querySelector('[data-st="start-exam"]')`, 'vuelve al estudio');

    // --- S6 + S7: modelo caído → error visible y respaldo explícito ---------
    await evaluate('window.modelDown = true');
    await click('[data-st="start-exam"]');
    await until(`!!document.querySelector('[data-st="start-exam-notes"]')`, 'botón de respaldo tras fallo del modelo');
    // Orden 8: una línea clara; el motivo técnico plegado y UNA sola vez.
    const line = (await text('[data-st="content"] .st-err__line')).trim();
    assert.equal(line, 'No hay ningún modelo disponible ahora mismo.', 'orden 8: una línea para estudiantes');
    assert((await text('[data-st="content"] .st-err__detail')).includes('sin proveedor configurado'), 'S6/S7: el motivo está en «Ver detalle»');
    assert.equal(await evaluate(`document.querySelector('[data-st="content"] .st-err__detail').open`), false, 'orden 8: el detalle empieza plegado');
    assert.equal((await text('[data-st="content"]')).split('sin proveedor configurado').length - 1, 1, 'orden 8: el detalle técnico sale una sola vez');
    assert(await q('[data-st="content"] .st-err [data-st="tutor-model"]'), 'orden 7: se elige el modelo ahí mismo');
    assert(await q('[data-st="content"] .st-err [data-st-open-section="providers"]'), 'orden 8: acción Proveedores');
    steps.push('error corto con detalle plegado y selector de modelo (órdenes 7 y 8)');
    // H5 + orden 3: mientras genera, Student no se bloquea y se puede cancelar.
    await evaluate('window.modelDown = false; window.modelDelay = 4000; window.lateAnswers = 0');
    await click('[data-st="start-exam"]');
    await until(`!!document.querySelector('[data-st-cancel="exam"]')`, 'H5: tarjeta de generación con Cancelar');
    assert(await q('[data-st="content"] [data-st-elapsed]'), 'H5: contador de tiempo');
    assert.equal(await evaluate(`document.querySelector('.st-view').dataset.stLeft`), 'studies', 'orden 3: la barra de estudios sigue mientras genera');
    await click('[data-st-tab="notes"]');
    assert(await evaluate(`document.querySelector('[data-st-tab="notes"]').classList.contains('is-active')`), 'H5: se puede cambiar de pestaña mientras genera');
    await click('[data-st-tab="learn"]');
    await click('[data-st-cancel="exam"]');
    await until(`!document.querySelector('[data-st-cancel="exam"]')`, 'H5: Cancelar libera Student');
    const callsAtCancel = await evaluate('window.calls.length');
    await until('window.lateAnswers > 0', 'H5: el modelo responde después de cancelar', 12000);
    await wait(600);
    assert(callsAtCancel > 0, 'H5: hubo llamada al modelo');
    await click('[data-st-tab="learn"]');
    assert(!(await q('.st-q-prompt')), 'H5: la respuesta tardía de una generación cancelada se descarta (ni en Inicio ni en Aprender)');
    assert(await evaluate(`document.querySelector('[data-st-tab="home"]').classList.contains('is-active')`), 'H5: tras cancelar no queda nada en Aprender');
    await evaluate('window.modelDelay = 0');
    steps.push('generación cancelable sin bloquear (orden 3, H5)');
    await click('[data-st="start-exam"]');
    await until(`!!document.querySelector('.st-q-prompt')`, 'primera pregunta del modelo');
    assert((await text('[data-st="content"]')).includes('generado por el modelo'), 'S7: el examen dice quién lo generó');
    steps.push('examen generado por el modelo con fallo visible (S6,S7)');
    assert(!(await text('[data-st="content"]')).includes('está leyendo tu carpeta'), 'recorrido 23-nov: el aviso de carga no se queda pegado');
    // Recorrido 23-nov: una recarga del panel en mitad del examen no lo pisa.
    await evaluate("window.dispatchEvent(new Event('devagents:student-settings'))");
    await new Promise((r) => setTimeout(r, 2500));
    assert(await q('.st-q-prompt'), 'recorrido 23-nov: la recarga en mitad del examen no lo devuelve al inicio');

    // --- Examen completo; S5 en la pregunta «con tus palabras» --------------
    let sawExplain = false;
    let first = true;
    for (let n = 0; n < 10 && await q('.st-q-prompt'); n++) {
      if (await q('[data-st-explain]')) {
        sawExplain = true;
        assert.equal(await evaluate(`document.querySelector('[data-st="exam-next"]').disabled`), true);
        assert(!(await evaluate(`document.querySelector('[data-st="exam-why"]').hidden`)), 'S5: se explica por qué Siguiente está desactivado');
        assert((await text('[data-st="exam-why"]')).includes('Todavía no lo sé'));
        await evaluate(`(() => { const t = document.querySelector('[data-st-explain]'); t.value = 'Desplaza la suma'; t.dispatchEvent(new Event('input')); })()`);
        assert.equal(await evaluate(`document.querySelector('[data-st="exam-next"]').disabled`), false, 'S5: al escribir se habilita');
      } else {
        // Primera elección, a propósito incorrecta: así el tema entra en la ruta.
        await click(first ? '[data-st-opt="0"]' : '[data-st-opt="1"]');
        first = false;
      }
      await click('[data-st="exam-next"]');
      await wait(150);
    }
    assert(sawExplain, 'el examen incluyó la pregunta «con tus palabras»');
    // Maqueta pág. 3: al terminar, primero el RESULTADO con barras por tema.
    await until(`!!document.querySelector('.stv-exam .stv-mastery')`, 'resultado del examen con barras por tema');
    // Ronda 4: «Ir a tu ruta» abre la pestaña Ruta, que ya se ve.
    await click('[data-st-goto="route"]');
    await until(`!!document.querySelector('.stv-rnode[data-st-lesson]')`, 'ruta tras el examen');
    assert(await evaluate(`document.querySelector('[data-st-tab="route"]').classList.contains('is-active') && !document.querySelector('[data-st-tab="route"]').hidden`), 'ronda 4: pestaña Ruta activa y visible');
    // Ronda 4: la ruta se dibuja a su tamaño (no se estira): radio 22 y ancho con tope de 720.
    assert.equal(await evaluate(`document.querySelector('.stv-rnode .stv-rring').getAttribute('r')`), '22', 'ronda 4: nodos un 15 % menores');
    assert(await evaluate(`(() => { const s = document.querySelector('.stv-rsvg'); return Number(s.getAttribute('width')) <= 720 && Math.abs(s.getBoundingClientRect().width - Number(s.getAttribute('width'))) < 1; })()`), 'ronda 4: el SVG de la ruta no se escala');
    // Maqueta pág. 4 (prueba del usuario 23-nov): camino con paradas, PROGRESO a la
    // izquierda y sin el panel del tutor abierto.
    assert(await q('.stv-rnode[data-stv-kind="lesson"]') && await q('.stv-rpath'), 'maqueta pág. 4: camino con paradas');
    for (const k of ['practice', 'lab', 'checkpoint', 'review']) assert(await q(`.stv-rnode[data-stv-kind="${k}"]`), `parada ${k}`);
    assert.equal(await evaluate(`document.querySelector('.st-view').dataset.stLeft`), 'course', 'barra izquierda = curso');
    assert((await text('[data-st="studies"]')).includes('PROGRESO'), 'el progreso se ve en la ruta');
    assert.equal(await evaluate(`document.querySelector('.st-view').dataset.stRight`), 'closed', 'el panel libro/chat no va siempre abierto');
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-st="tutor-pane"]')).display`), 'none');
    // Pasar el ratón por una parada la explica a la derecha.
    await evaluate(`document.querySelector('.stv-rnode[data-stv-kind="lab"]').dispatchEvent(new MouseEvent('mouseenter'))`);
    assert((await text('[data-stv-rinfo]')).includes('Laboratorio'), 'la tarjeta muestra la parada bajo el ratón');
    assert(await fileExists('d:\\apuntes\\redes\\.student\\studies\\redes\\exam.json'), 'exam.json guardado');
    // Orden 4 (24-nov): botones libro/chat un 10 % más pequeños (32x26 → 29x23).
    assert.deepEqual(await evaluate(`(() => { const r = document.querySelector('[data-st-ropen="book"]').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })()`), [29, 23], 'orden 4: botón del libro 29x23');
    // El tutor sigue a un clic: botón libro/chat arriba a la derecha → cajón.
    await click('[data-st-ropen="chat"]');
    assert.equal(await evaluate(`document.querySelector('.st-view').dataset.stRight`), 'drawer');
    assert(await q('[data-st="tutor-pane"] [data-st-tutor-input]'), 'S8: el tutor se abre como cajón');
    steps.push('examen completo, ruta como la maqueta con progreso y tutor en cajón (S5,S8)');

    // --- Tutor --------------------------------------------------------------
    await evaluate(`(() => { const i = document.querySelector('[data-st-tutor-input]'); i.value = '¿Qué es la suma ponderada?'; })()`);
    await click('[data-st="tutor-send"]');
    await until(`(document.querySelector('[data-st="tutor-pane"]').textContent||'').includes('combina entradas y pesos')`, 'respuesta del tutor');
    await click('[data-st="rpane-close"]');
    assert.equal(await evaluate(`document.querySelector('.st-view').dataset.stRight`), 'closed', 'el cajón se cierra');
    steps.push('tutor responde');

    // --- Lección generada por el modelo (S4: question:null aceptado) --------
    await click('.stv-rnode[data-st-lesson]');
    await until(`!!document.querySelector('[data-st="lesson-next"]')`, 'lección abierta');
    assert((await text('[data-st="content"]')).includes('Qué vas a calcular'), 'S4/S7: la lección del modelo se pinta');
    // Ronda 4 (maqueta del 24-nov): lección a pantalla completa como byte-sized-algorithms.
    assert(await evaluate(`document.querySelector('[data-st-tab="learn"]').classList.contains('is-active')`), 'ronda 4: abrir una parada lleva a Aprender');
    assert(await q('.stv-stepper .stv-st.is-on'), 'ronda 4: pasos numerados abajo');
    assert((await text('.stv-src')).includes('neurona.md') && await q('.stv-src .stv-src-ln.is-hl'), 'ronda 4: «En tus fuentes» con la línea citada resaltada');
    assert(await q('.stv-where li.is-now'), 'ronda 4: «Dónde estás»');
    assert.equal(await evaluate(`document.querySelector('.st-view').dataset.stLeft`), 'course', 'ronda 4: el curso a la izquierda también en la lección');
    assert(await q('.st-course-side .st-les.is-current'), 'ronda 4: la lección abierta marcada en el curso');
    // «← Ruta» vuelve a la ruta sin descartar la lección: Aprender la sigue teniendo.
    const lessonCalls = await evaluate(`window.calls.length`);
    await click('[data-st="lesson-close"]');
    assert(await evaluate(`document.querySelector('[data-st-tab="route"]').classList.contains('is-active')`) && await q('.stv-rnode'), 'ronda 4: «← Ruta» abre la pestaña Ruta');
    await click('[data-st-tab="learn"]');
    assert(await q('[data-st="lesson-next"]'), 'ronda 4: la lección sigue abierta en Aprender');
    assert.equal(await evaluate(`window.calls.length`), lessonCalls, 'ronda 4: volver a la lección no la genera otra vez');
    // Prueba del usuario 25-nov: con la lección abierta, escribir en un campo
    // (aquí uno fuera de Student, como el compositor de Agente) no debe perder
    // el espacio ni mover la lección; tampoco con Student oculto.
    const stepBefore = await evaluate(`document.querySelector('.stv-stepper .stv-st.is-on')?.textContent`);
    const typeSpace = async () => {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    };
    await evaluate(`(() => { const t = document.createElement('textarea'); t.id = 'fuera'; document.body.appendChild(t); t.focus(); })()`);
    await typeSpace();
    assert.equal(await evaluate(`document.getElementById('fuera').value`), ' ', '25-nov: el espacio se escribe en un campo aunque haya una lección abierta');
    await evaluate(`(() => { window.panel.hide(); const t = document.getElementById('fuera'); t.value = ''; t.blur(); document.body.focus(); })()`);
    await typeSpace();
    assert.equal(await evaluate(`document.querySelector('.stv-stepper .stv-st.is-on')?.textContent`), stepBefore, '25-nov: con Student oculto, el espacio no toca la lección');
    await evaluate(`(() => { document.getElementById('fuera').remove(); return window.panel.show(document.getElementById('host')); })()`);
    await until(`!!document.querySelector('[data-st="lesson-next"]')`, '25-nov: la lección sigue al volver a Student');
    // Sin barras visibles: la zona que se desplaza tiene su flechita.
    assert(await q('.st-content > .st-more'), 'ronda 4: flechita «hay más abajo» en el contenido');
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.st-content')).scrollbarWidth`), 'none', 'ronda 4: sin barra de desplazamiento visible');
    for (let n = 0; n < 6 && !(await text('[data-st="lesson-next"]')).includes('Marcar'); n++) await click('[data-st="lesson-next"]');
    await click('[data-st="lesson-next"]');
    await until(`!document.querySelector('[data-st="lesson-next"]')`, 'lección marcada como hecha');
    assert(await fileExists('d:\\apuntes\\redes\\.student\\studies\\redes\\progress.json'), 'progress.json guardado');
    steps.push('lección (S4,S7)');
    // Orden 10: al superar la lección, el camino anima el tramo hasta la siguiente.
    await until(`!!document.querySelector('.stv-rpath.is-advance')`, 'orden 10: tramo animado hasta la parada siguiente');
    assert(await q('.stv-rnode.is-just-done.is-done'), 'orden 10: la parada superada salta y queda hecha');
    const progressOf = () => evaluate(`JSON.parse(window.fsState.fileMap.get('d:\\\\apuntes\\\\redes\\\\.student\\\\studies\\\\redes\\\\progress.json')).completed`);
    const doneBefore = await progressOf();
    assert(doneBefore.length >= 1, 'la lección cuenta como hecha');
    // Repasar la hecha no la quita ni vuelve a animar.
    const callsBeforeReview = await evaluate('window.calls.length');
    await click('.stv-rnode.is-done[data-st-lesson]');
    await until(`!!document.querySelector('[data-st="lesson-next"]')`, 'repaso de la lección hecha');
    // Prueba del usuario 24-nov: lo escrito se guarda en el estudio y se reutiliza.
    assert(await evaluate(`[...window.fsState.fileMap.keys()].some((k) => k.includes('\\\\.student\\\\studies\\\\redes\\\\lessons\\\\'))`), '24-nov: la lección queda guardada en el estudio');
    assert.equal(await evaluate('window.calls.length'), callsBeforeReview, '24-nov: la lección guardada se abre sin llamar al modelo');
    assert(await q('[data-st="lesson-regen"]'), '24-nov: la lección guardada ofrece «Escribirla de nuevo»');
    for (let n = 0; n < 6 && !(await text('[data-st="lesson-next"]')).includes('Marcar'); n++) await click('[data-st="lesson-next"]');
    await click('[data-st="lesson-next"]');
    await until(`!document.querySelector('[data-st="lesson-next"]')`, 'repaso terminado');
    assert.deepEqual(await progressOf(), doneBefore, 'orden 10: repasar no borra ni reordena el avance');
    assert(!(await q('.stv-rpath.is-advance')), 'orden 10: repasar no anima avance');
    steps.push('ruta con avance animado y repaso sin perder progreso (orden 10)');

    // --- Prueba del usuario 24-nov: «Ir adelantando» en segundo plano ---------
    // La ruta de este fixture tiene una sola lección (ya hecha): lo pendiente
    // es la práctica, que nadie ha abierto todavía.
    assert(!(await evaluate(`[...window.fsState.fileMap.keys()].some((k) => k.endsWith('\\\\exercises.json'))`)), '«Una por una» no prepara nada por su cuenta');
    await evaluate(`(() => { const k = 'devagents.student.v1'; localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) || '{}'), routeGen: 'ahead' })); window.dispatchEvent(new CustomEvent('devagents:student-settings')); })()`);
    await until(`[...window.fsState.fileMap.keys()].some((k) => k.endsWith('\\\\exercises.json'))`, '24-nov: «Ir adelantando» guarda la práctica en segundo plano sin abrirla');
    await click('[data-st-tab="route"]');
    await until(`/Listo en segundo plano: 1 de 1/.test(document.querySelector('[data-st="prefetch"]')?.textContent || '')`, '24-nov: la ruta dice lo que se preparó');
    const callsPrepared = await evaluate('window.calls.length');
    steps.push('«Ir adelantando» prepara la práctica en segundo plano (24-nov)');

    // --- Práctica (S17) -----------------------------------------------------
    await click('[data-st-tab="practice"]');
    await click('[data-st="gen-practice"]');
    await until(`!!document.querySelector('[data-st-practice]')`, 'ejercicios del modelo');
    assert(await fileExists('d:\\apuntes\\redes\\.student\\studies\\redes\\exercises.json'), '24-nov: la práctica queda guardada en el estudio');
    assert.equal(await evaluate('window.calls.length'), callsPrepared, '24-nov: la práctica preparada se abre sin volver a llamar al modelo');
    await click('[data-st-practice]');
    await until(`!!document.querySelector('[data-st-practice-num]')`, 'ejercicio numérico abierto');
    await evaluate(`(() => { const i = document.querySelector('[data-st-practice-num]'); i.value = '9'; i.dispatchEvent(new Event('input')); })()`);
    await click('[data-st="practice-submit"]');
    await until(`/^correcto$/i.test((document.querySelector('[data-st="content"] .stv-pill.stv-ok')||{}).textContent||'')`, 'revisión de la práctica: Correcto');
    assert(await fileExists('d:\\apuntes\\redes\\.student\\studies\\redes\\practice.json'), 'S17: practice.json guardado');
    steps.push('práctica abrir/entregar/revisar (S17)');

    // --- Laboratorio (S10) --------------------------------------------------
    await click('[data-st-tab="lab"]');
    await click('[data-st="gen-labs"]');
    await until(`!!document.querySelector('[data-lab-var]')`, 'laboratorio del modelo');
    const vars = await evaluate(`[...document.querySelectorAll('[data-lab-var]')].map((e) => e.dataset.labVar)`);
    assert.deepEqual(vars, ['x1', 'w1', 'x2', 'w2', 'b'], 'S10: variables con sentido, no palabras de Python');
    assert((await text('[data-st="content"] .stv-reading strong')).trim() === '9', 'S10: el resultado de la fórmula se calcula (z = 9)');
    // Mover el sesgo recalcula: con b = -5, z = 2·1 + 3·2 − 5 = 3.
    await evaluate(`(() => { const r = document.querySelector('[data-lab-var="b"]'); r.value = '-5'; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); })()`);
    await until(`(document.querySelector('[data-st="content"] .stv-reading strong')||{}).textContent === '3'`, 'el laboratorio recalcula al mover un control (z = 3)');
    steps.push('laboratorio con variables con sentido (S10)');

    // --- Apuntes editables dentro de Student (S12) y Ctrl K (S16) -----------
    await click('[data-st-tab="notes"]');
    const before = await evaluate('window.fsState.fileMap.size');
    await click('[data-st="new-note"]');
    await until(`!!document.querySelector('[data-st="note-text"]')`, 'editor de nota');
    assert.equal(await evaluate('window.fsState.fileMap.size'), before, 'S12: abrir el editor no crea archivos');
    await evaluate(`(() => { const t = document.querySelector('[data-st="note-text"]'); t.value = '# Sesgo\\n\\nEl sesgo desplaza la suma.'; t.dispatchEvent(new Event('input')); })()`);
    await click('[data-st="note-save"]');
    await until(`!document.querySelector('[data-st="note-text"]')`, 'nota guardada');
    assert(await fileExists('d:\\apuntes\\redes\\.student\\notes\\redes-nota-1.md'), 'S12: la nota se guarda en .student/notes de la carpeta del estudio');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', code: 'KeyK', modifiers: 2, windowsVirtualKeyCode: 75 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'k', code: 'KeyK', modifiers: 2, windowsVirtualKeyCode: 75 });
    await until(`!document.querySelector('[data-st="modal"]').hidden`, 'S16: Ctrl K abre el buscador desde Apuntes');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    steps.push('apuntes editables y Ctrl K (S12,S16)');

    // --- Chuleta del tema (idea de la referencia del usuario) ------------------
    await click('[data-st="cheatsheet"]');
    await until(`[...window.fsState.fileMap.keys()].some((k) => k.includes('\\\\.student\\\\notes\\\\chuleta-'))`, 'chuleta guardada');
    await until(`!!document.querySelector('[data-st="note-text"]')`, 'la chuleta se abre para editarla');
    assert((await evaluate(`document.querySelector('[data-st="note-text"]').value`)).includes('Chuleta generada por el modelo'), 'la chuleta dice que la generó el modelo');
    await click('[data-st="note-cancel"]');
    steps.push('chuleta del tema');

    // --- Prueba del usuario 23-nov: tema solo de Student, panel libro/chat, ---
    // --- selector de modelo y «Ajustes del estudio» en su sección. ---------
    assert.equal(await evaluate(`document.querySelector('.st-view').dataset.stTheme`), 'cabin', 'por defecto, la apariencia de la cabina');
    await click('[data-st="theme-toggle"]');
    assert.equal(await evaluate(`document.querySelector('.st-view').dataset.stTheme`), 'light', 'el botón sol/luna pasa Student a claro');
    assert.notEqual(await evaluate(`getComputedStyle(document.querySelector('.st-view')).getPropertyValue('--bg-main').trim()`), '', 'el modo claro redefine los tokens');
    await click('[data-st="theme-toggle"]');
    assert.equal(await evaluate(`document.querySelector('.st-view').dataset.stTheme`), 'cabin', 'y vuelve a la cabina');
    await click('[data-st-ropen="chat"]');
    await until(`!!document.querySelector('[data-st="tutor-model"]')`, 'selector de modelo del tutor');
    const opts = await evaluate(`[...document.querySelectorAll('[data-st="tutor-model"] option')].map((o) => o.value)`);
    assert.deepEqual(opts, ['', 'proveedor-libre/modelo-gratis'], 'solo modelos de texto de proveedores con clave; Automático primero');
    await evaluate(`(() => { const s = document.querySelector('[data-st="tutor-model"]'); s.value = 'proveedor-libre/modelo-gratis'; s.dispatchEvent(new Event('change')); })()`);
    await evaluate(`(() => { const i = document.querySelector('[data-st-tutor-input]'); i.value = 'hola'; })()`);
    await click('[data-st="tutor-send"]');
    await until(`window.calls.includes('PREF:proveedor-libre/modelo-gratis')`, 'el tutor usa el modelo elegido');
    // Orden 7: la lista de Configuración va arriba del selector y detrás del elegido.
    await evaluate(`(() => { const k = 'devagents.student.v1'; const o = JSON.parse(localStorage.getItem(k) || '{}'); o.modelChain = ['otro-prov/lista-2', 'proveedor-libre/modelo-gratis']; localStorage.setItem(k, JSON.stringify(o)); window.dispatchEvent(new Event('devagents:student-settings')); })()`);
    await until(`!!document.querySelector('[data-st="tutor-model"] optgroup[label^="Tu lista"]')`, 'orden 7: grupo con tu lista');
    assert.deepEqual(await evaluate(`[...document.querySelector('[data-st="tutor-model"] optgroup[label^="Tu lista"]').querySelectorAll('option')].map((o) => o.value)`), ['otro-prov/lista-2', 'proveedor-libre/modelo-gratis'], 'orden 7: tu lista en su orden, arriba');
    await evaluate(`(() => { const i = document.querySelector('[data-st-tutor-input]'); i.value = 'otra'; })()`);
    await click('[data-st="tutor-send"]');
    await until(`window.calls.includes('PREF:proveedor-libre/modelo-gratis,otro-prov/lista-2')`, 'orden 7: el elegido primero y después la lista');
    steps.push('lista de hasta 5 modelos en orden (orden 7)');
    await click('[data-st-rmode="book"]');
    assert(await q('[data-st="tutor-pane"] .st-book'), 'el libro muestra la explicación del contexto');
    assert.equal(await evaluate(`document.querySelector('[data-st-rmode="book"]').getAttribute('aria-pressed')`), 'true');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await until(`document.querySelector('.st-view').dataset.stRight === 'closed'`, 'Esc cierra el cajón del tutor');
    await evaluate(`window.sectionEvents = []; document.addEventListener('devagents:settings-section', (e) => window.sectionEvents.push(e.detail));`);
    // Configuración está en la barra izquierda, que (como en la maqueta) solo sale en Inicio y en la Ruta.
    await click('[data-st-tab="learn"]');
    assert.notEqual(await evaluate("document.querySelector('.st-view').dataset.stLeft"), 'none');
    await click('[data-st="settings"]');
    assert.deepEqual(await evaluate('window.sectionEvents'), ['student'], 'Configuración abre la sección Modo Student');
    steps.push('tema solo de Student, panel libro/chat, selector de modelo, ajustes en su sección');

    // --- S6: un fallo de guardado se ve en pantalla con su motivo -----------
    await evaluate(`window.failSave = 'srs.json'`);
    await click('[data-st-tab="notes"]');
    await click('[data-st="new-note"]');
    await evaluate(`(() => { const t = document.querySelector('[data-st="note-text"]'); t.value = '# ReLU\\n\\nDevuelve max(0, z).'; t.dispatchEvent(new Event('input')); })()`);
    await click('[data-st="note-save"]');
    await until(`!!document.querySelector('.st-error[role="alert"]')`, 'S6: banda de error visible');
    assert((await text('.st-error')).includes('disco protegido'), 'S6: el error muestra su motivo');
    steps.push('error de guardado visible (S6)');

    // --- H3 (24-nov): tras reiniciar sin la concesión, un botón la renueva ---
    await evaluate(`window.failSave = ''`);
    await click('[data-st="error-close"]');
    await evaluate('window.fsState.granted.splice(1)');
    await evaluate("window.dispatchEvent(new Event('devagents:student-settings'))");
    await until(`!!document.querySelector('[data-st="regrant"]')`, 'H3: botón Dar acceso a la carpeta');
    assert(!(await text('.st-error')).includes('E_LIST_ROOT'), 'H3: sin códigos internos en pantalla');
    await click('[data-st="regrant"]');
    await until(`!document.querySelector('[data-st="regrant"]')`, 'H3: la carpeta vuelve a estar concedida');
    const studiesCount = () => evaluate(`JSON.parse(window.fsState.fileMap.get('c:\\\\ws\\\\.student\\\\profile.json')).studies.length`);
    const before3 = await studiesCount();
    await click('[data-st="new-study"]');
    await click('[data-st="pick-folder"]');
    await wait(300);
    assert.equal(await studiesCount(), before3, 'H3: elegir la carpeta de un estudio que ya existe no lo duplica');
    steps.push('permiso de la carpeta renovable y sin estudios duplicados (H3)');

    // --- Auditoría de Devin 24-nov (#3): cambiar de estudio con Ctrl K ---------
    // Un segundo estudio sin examen ni ruta. Antes, elegirlo en la búsqueda
    // dejaba en memoria la ruta del anterior (y la guardaba en el nuevo).
    await evaluate(`(() => { const k = 'c:\\\\ws\\\\.student\\\\profile.json'; const p = JSON.parse(window.fsState.fileMap.get(k)); const a = p.studies.find((s) => s.slug === 'redes'); p.studies.push({ ...a, slug: 'otro', title: 'Otro estudio', status: 'new', lessonsDone: 0, lessonsTotal: 0, progress: 0 }); window.fsState.fileMap.set(k, JSON.stringify(p)); window.dispatchEvent(new Event('devagents:student-settings')); })()`);
    await until(`[...document.querySelectorAll('[data-st-study]')].some((b) => b.dataset.stStudy === 'otro')`, '#3: el segundo estudio aparece');
    await click('[data-st-study="redes"]');
    await until(`!document.querySelector('[data-st-tab="route"]')?.hidden`, '#3: el estudio con ruta muestra la pestaña Ruta');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', code: 'KeyK', modifiers: 2, windowsVirtualKeyCode: 75 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'k', code: 'KeyK', modifiers: 2, windowsVirtualKeyCode: 75 });
    await until(`!document.querySelector('[data-st="modal"]').hidden`, '#3: Ctrl K abre el buscador');
    await evaluate(`(() => { const i = document.querySelector('[data-st="search-input"]'); i.value = 'Otro estudio'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await until(`[...document.querySelectorAll('.st-result')].some((r) => r.textContent.includes('Otro estudio'))`, '#3: la búsqueda encuentra el otro estudio');
    await evaluate(`[...document.querySelectorAll('.st-result')].find((r) => r.textContent.includes('Otro estudio')).click()`);
    await until(`document.querySelector('.st-study.is-active, [data-st-study].is-active')?.dataset.stStudy === 'otro' || document.querySelector('[data-st="side-h"]') && document.querySelector('[data-st-tab="route"]')?.hidden`, '#3: queda activo el otro estudio');
    await wait(600);
    assert.equal(await evaluate(`document.querySelector('[data-st-tab="route"]')?.hidden`), true, '#3: el estudio elegido en la búsqueda no hereda la ruta del anterior');
    assert(!(await evaluate(`[...window.fsState.fileMap.keys()].some((k) => k.includes('\\\\\\\\studies\\\\\\\\otro\\\\\\\\exam.json') || k.includes('\\\\\\\\studies\\\\\\\\otro\\\\\\\\progress.json'))`)), '#3: no se escribió el examen ni el progreso del anterior en el estudio nuevo');
    steps.push('cambiar de estudio con Ctrl K no mezcla datos (auditoría #3)');

    assert.deepEqual(browserErrors, [], 'sin excepciones en el navegador');
    console.log(`STUDENT_PANEL_UI PASS: ${steps.join(' · ')}`);
  } finally {
    child.kill();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
