// Ruta de Student (maqueta aprobada, pág. 4), reescrita el 23-nov tras la
// prueba del usuario: camino sinuoso por módulos, paradas con estado e icono,
// paso actual latiendo, tarjeta de la parada y PROGRESO en la barra izquierda.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');

require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
  }).outputText, filename);
};

const { routeModel, routeHtml, routePathSvg, routeInfoHtml, courseSideHtml, ROUTE_CSS, ROUTE_GEOMETRY, MODULE_COLORS, markLessonCompleted } = require('../src/student/student_route.ts');

const hostile = '<img onerror="alert(1)">';
const subjects = ['Vectores', 'Suma ponderada', 'Sesgo', 'Activación ReLU', 'Capas', 'Derivadas', 'Retropropagación'];
const topics = subjects.map((title, i) => ({ id: `t${i}`, title, file: 'notas/n.md', prereqs: i ? [`t${i - 1}`] : [] }));
const plan = topics.slice(1).map((t) => ({ topicId: t.id, title: t.title, reason: 'Requiere la base anterior.' }));
const mastery = [{ topicId: 't0', score: 0.92, label: 'sabes' }, { topicId: 't1', score: 0.35, label: 'reforzar' }];
const args = (completed, extra = {}) => ({ plan, topics, mastery, completed, dueReviews: 2, title: 'Redes', ...extra });

test('modelo: módulos de tres, estados y desbloqueo por punto de control', () => {
  const m = routeModel(args(['t1']));
  assert.equal(m.modules.length, 2, '6 lecciones → 2 módulos');
  assert.deepEqual(m.modules.map((x) => [x.done, x.total, x.state]), [[1, 3, 'now'], [0, 3, 'lock']]);
  assert.equal(m.modules[0].status, 'En curso · 1 de 3');
  assert.equal(m.modules[1].status, 'Bloqueado hasta el punto de control');
  assert.equal(m.modules[0].color, MODULE_COLORS[0]);
  const lessons = m.nodes.filter((n) => n.kind === 'lesson');
  assert.deepEqual(lessons.map((n) => n.state), ['done', 'now', 'open', 'lock', 'lock', 'lock']);
  assert.equal(m.nodes[m.now].topicId, 't2', 'la actual es la primera sin hacer');
  const kinds = new Set(m.nodes.map((n) => n.kind));
  for (const k of ['lesson', 'practice', 'lab', 'checkpoint', 'review']) assert.ok(kinds.has(k), k);
  const cp = m.nodes.filter((n) => n.kind === 'checkpoint');
  assert.deepEqual(cp.map((n) => n.state), ['lock', 'lock'], 'el punto de control se abre al terminar el módulo');
  assert.equal(m.done, 1);
  assert.equal(m.total, 6);
  // Módulo 1 terminado: su punto de control se abre y el módulo 2 también.
  const m2 = routeModel(args(['t1', 't2', 't3']));
  assert.equal(m2.modules[0].state, 'done');
  assert.equal(m2.modules[0].status, 'Completado');
  assert.equal(m2.nodes.find((n) => n.kind === 'checkpoint').state, 'open');
  assert.equal(m2.modules[1].state, 'now');
});

test('camino SVG: trazado completo, recorrido hasta la actual, etiquetas de módulo y paso actual', () => {
  const svg = routePathSvg(routeModel(args(['t1'])));
  assert.equal((svg.match(/class="stv-rpath"/g) ?? []).length, 1, 'camino completo');
  assert.equal((svg.match(/class="stv-rpath is-walked"/g) ?? []).length, 1, 'tramo recorrido');
  assert.equal((svg.match(/class="stv-rbanner(?: is-lock)?"/g) ?? []).length, 2, 'una etiqueta por módulo');
  assert.match(svg, /En curso · 1 de 3/);
  assert.equal((svg.match(/aria-current="step"/g) ?? []).length, 1);
  assert.match(svg, /class="stv-rhalo"/, 'la actual late');
  assert.match(svg, /data-stv-kind="lesson"[^>]*data-st-lesson="t2" aria-current="step"/);
  assert.match(svg, /data-stv-kind="practice"[^>]*data-st-goto="practice"/);
  assert.match(svg, /data-stv-kind="lab"[^>]*data-st-goto="lab"/);
  assert.match(svg, /data-stv-kind="review"[^>]*data-st-goto="notes"/);
  // Lo bloqueado no lleva acción y sale del orden de tabulación.
  assert.match(svg, /class="stv-rnode is-lock"[^>]*tabindex="-1"[^>]*aria-disabled="true"/);
  assert.doesNotMatch(svg, /is-lock"[^>]*data-st-lesson/);
  // Sin nada hecho, no hay tramo recorrido.
  assert.doesNotMatch(routePathSvg(routeModel(args([]))), /is-walked/);
});

test('página: repaso de hoy, parada actual con su motivo y «Por qué esta ruta»', () => {
  const html = routeHtml(args(['t1']));
  assert.match(html, /Repaso de hoy[\s\S]*2 fichas pendientes[\s\S]*Hacer repaso/);
  assert.match(html, /data-stv-rinfo>[\s\S]*Sesgo[\s\S]*Requiere la base anterior[\s\S]*data-st-lesson="t2"/);
  assert.match(html, /Por qué esta ruta[\s\S]*dominas Vectores/);
  assert.match(html, /data-st="exam-restart"/);
  assert.match(routeInfoHtml({ kind: 'checkpoint', title: 'Punto de control', sub: 'x', state: 'lock', module: 0 }), /disabled>Bloqueado/);
  assert.match(routeInfoHtml(undefined), /Ruta completada/);
  assert.doesNotMatch(routeHtml(args([], { plan: [] })), /NaN|aria-current/);
});

test('barra izquierda: módulos k/n y PROGRESO visible', () => {
  const side = courseSideHtml(args(['t1', 't2']), { streak: null });
  assert.match(side, /2\/3/);
  assert.match(side, /0\/3/);
  assert.match(side, /PROGRESO/);
  assert.match(side, /aria-valuenow="33"/);
  assert.match(side, /2 \/ 6 lecciones/);
  assert.match(courseSideHtml(args([]), { streak: 4 }), /racha 4/);
});

test('texto hostil escapado y CSS con tokens del tema, movimiento reducido', () => {
  const evil = routeHtml({ ...args([]), plan: [{ topicId: 'x"y', title: hostile, reason: hostile }] });
  assert.doesNotMatch(evil, /<img\b/i);
  assert.ok(evil.includes('&lt;img'));
  assert.doesNotMatch(evil, /data-st-lesson="x"y"/);
  assert.match(ROUTE_CSS, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(ROUTE_CSS, /html\[data-bp~='860'\]/);
  assert.doesNotMatch(ROUTE_CSS, /max-width/, 'puntos de ruptura por data-bp');
});

test('orden 10 (24-nov): superar anima solo el tramo nuevo; repasar no pierde el avance', () => {
  // Superar t1 (era la actual) deja t2 como actual.
  const before = routeModel(args([]));
  const p1 = markLessonCompleted({ completed: [], current: 't1' }, 't1');
  assert.deepEqual(p1, { completed: ['t1'], current: null });
  const after = routeModel(args(p1.completed));
  assert.ok(after.now > before.now, 'la parada actual avanza');
  const svg = routePathSvg(after, before.now);
  assert.match(svg, /class="stv-rpath is-advance"[^>]*data-stv-advance="0"/, 'tramo nuevo animado desde la parada anterior');
  assert.match(svg, new RegExp(`class="stv-rnode is-done is-just-done" data-stv-node="${before.now}"`), 'la superada salta y queda hecha');
  assert.doesNotMatch(routePathSvg(after), /is-advance|is-just-done/, 'sin avance, nada se anima');
  assert.match(routeHtml(args(p1.completed), before.now), /is-advance/, 'routeHtml pasa el avance');
  // Repasar t1 (ya hecha) y volver a marcarla: ni se borra ni se reordena.
  const p2 = markLessonCompleted({ completed: ['t1', 't2'], current: 't1' }, 't1');
  assert.deepEqual(p2.completed, ['t1', 't2']);
  // Una lección hecha se ofrece como repaso, no como nueva.
  const done = after.nodes.find((n) => n.topicId === 't1');
  assert.equal(done.state, 'done');
  assert.match(routeInfoHtml(done), /Repasar la lección/);
});

// Ronda 4 (prueba del usuario del 24-nov: «se ve muy grande»; rótulos según el hueco).
test('ronda 4: tamaño fijo un 15 % menor y ancho real con tope', () => {
  assert.equal(ROUTE_GEOMETRY.radius, 22, 'radio 26 → 22');
  assert.equal(ROUTE_GEOMETRY.step, 66, 'paso 78 → 66');
  const m = routeModel(args(['t1']));
  const big = routePathSvg(m, -1, 1900);
  assert.match(big, /<svg class="stv-rsvg" width="720" height="\d+" viewBox="0 0 720 /, 'con 1900 px de panel no pasa de 720');
  assert.match(big, /<circle r="22" class="stv-rring"/);
  assert.match(routePathSvg(m, -1, 600), /width="600"/);
  assert.match(routeHtml(args(['t1']), -1, 640), /width="640"/, 'routeHtml pasa el ancho');
  assert.match(ROUTE_CSS, /\.stv-rsvg \{[^}]*margin:0 auto/);
  assert.doesNotMatch(ROUTE_CSS, /\.stv-rsvg \{[^}]*width:100%/, 'el SVG ya no se estira con el panel');
});

test('ronda 4: el rótulo del módulo va al lado con más hueco y, si no cabe, encima', () => {
  const m = routeModel(args(['t1']));
  const svg = routePathSvg(m, -1, 720);
  const sides = [...svg.matchAll(/data-stv-side="(\w+)"/g)].map((x) => x[1]);
  assert.equal(sides.length, m.modules.length);
  for (const side of sides) assert.ok(['left', 'right', 'top'].includes(side));
  // Módulo 1: la parada está en el centro con su etiqueta a la derecha, así que el rótulo va a la izquierda;
  // módulo 2: la parada está a la izquierda con la etiqueta a la derecha, así que el rótulo va a la derecha.
  assert.deepEqual(sides, ['left', 'right'], 'cada rótulo al lado con más hueco');
  for (const [, x, w] of svg.matchAll(/data-stv-side="\w+"><rect x="([\d.]+)" y="[\d.-]+" width="(\d+)"/g)) {
    assert.ok(Number(x) >= 0 && Number(x) + Number(w) <= 720, `rótulo dentro: ${x}+${w}`);
  }
  // En estrecho (< 520 px) va centrado encima del tramo y las etiquetas debajo del nodo.
  const narrow = routePathSvg(m, -1, 400);
  assert.ok([...narrow.matchAll(/data-stv-side="(\w+)"/g)].every((x) => x[1] === 'top'));
  assert.match(narrow, /text-anchor="middle" class="stv-rlabel"/);
});

test('ronda 4: el curso de la izquierda lista las lecciones y marca la abierta', () => {
  const side = courseSideHtml(args(['t1']), { streak: null, current: 't3' });
  assert.match(side, /class="st-row st-les is-done" data-st-lesson="t1"/);
  assert.match(side, /class="st-row st-les is-open is-current" data-st-lesson="t3" aria-current="step"/);
  assert.match(side, /class="st-row st-les is-lock" aria-disabled="true" tabindex="-1"/);
  assert.doesNotMatch(side, /is-lock"[^>]*data-st-lesson/);
  // Sin lección abierta, se marca la que toca.
  assert.match(courseSideHtml(args(['t1']), { streak: null }), /st-les is-now is-current" data-st-lesson="t2"/);
});

test('ronda 4: ningún rótulo de módulo pisa una parada (también con títulos largos y en estrecho)', () => {
  // Encontrado en la cabina (24-nov): «3 · Tasks: [FEATURE NAME]» centrado encima pisaba «Punto de control».
  const long = Array.from({ length: 13 }, (_, i) => ({ id: `L${i}`, title: `Tema largo número ${i} — Especificación de la característica`, file: 'n.md', prereqs: [] }));
  const lp = long.slice(1).map((t) => ({ topicId: t.id, title: t.title, reason: 'Orden del curso.' }));
  const m = routeModel({ plan: lp, topics: long, mastery: [], completed: ['L1'], dueReviews: 0, title: 'Largo' });
  for (const width of [720, 600, 400, 320]) {
    const svg = routePathSvg(m, -1, width);
    const nodes = [...svg.matchAll(/class="stv-rnode[^"]*"[^>]*transform="translate\(([\d.]+),([\d.]+)\)"/g)].map((x) => ({ x: +x[1], y: +x[2] }));
    const bans = [...svg.matchAll(/data-stv-side="(\w+)"><rect x="([\d.]+)" y="([\d.-]+)" width="(\d+)" height="(\d+)"/g)]
      .map((x) => ({ side: x[1], x: +x[2], y: +x[3], w: +x[4], h: +x[5] }));
    assert.equal(bans.length, m.modules.length);
    for (const b of bans) {
      assert.ok(b.x >= 0 && b.x + b.w <= width && b.y >= 0, `${width}px: rótulo dentro del dibujo`);
      for (const n of nodes) {
        const hit = n.x + 24 > b.x && n.x - 24 < b.x + b.w && n.y + 24 > b.y && n.y - 24 < b.y + b.h;
        assert.ok(!hit, `${width}px: el rótulo (${b.side}) pisa la parada en ${n.x},${n.y}`);
      }
    }
  }
});

test('D3: la ruta completada marca sus paradas no-leccion como hechas', () => {
  const all = plan.map((p) => p.topicId);
  const m = routeModel(args(all));
  const nonLesson = m.nodes.filter((n) => n.kind !== 'lesson');
  assert.ok(nonLesson.length > 0);
  assert.deepEqual(nonLesson.map((n) => n.state), nonLesson.map(() => 'done'),
    `paradas sin marcar: ${nonLesson.map((n) => `${n.kind}:${n.state}`)}`);
  // Y con la ruta a medias siguen como antes (no se regala el «hecho»).
  const half = routeModel(args(all.slice(0, 3)));
  assert.ok(half.nodes.some((n) => n.kind !== 'lesson' && n.state !== 'done'), 'paradas abiertas a medias');
});
