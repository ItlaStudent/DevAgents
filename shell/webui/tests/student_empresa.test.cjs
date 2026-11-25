// F8 (D12): Empresa Tech — mapa derivado del código (paquetes, imports,
// rutas), flujos por pasos, «por qué» con fuentes/choque/sin fuente,
// guías por rol. Todo determinista, sin DOM.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
  }).outputText, filename);
};
const { buildEmpresaSystem, layoutEmpresa, pickEmpresaFiles, commentParagraphs, empresaBand, empresaDrawnId } = require('../src/student/student_empresa.ts');

const FILES = [
  { path: 'cmd/server/main.go', title: 'main.go', content: `package main
// main arranca el servidor HTTP y compone los servicios.
import (
  "net/http"
  "github.com/x/app/internal/api"
)
func main() {
  http.HandleFunc("/api/recommend", api.RecommendHandler)
}` },
  { path: 'internal/api/handlers.go', title: 'handlers.go', content: `package api
// handlers traduce HTTP a llamadas del servicio.
import "github.com/x/app/internal/service"
func RecommendHandler(w http.ResponseWriter, r *http.Request) {
  service.Recommend(w, r)
}` },
  { path: 'internal/service/reco.go', title: 'reco.go', content: `package service
// reco calcula recomendaciones con el modelo local.
import "github.com/x/app/internal/store"
func Recommend(w http.ResponseWriter, r *http.Request) { store.Save(w) }` },
  { path: 'internal/store/db.go', title: 'db.go', content: `package store
// db persiste usuarios y eventos.
func Save(w http.ResponseWriter) {}` },
  { path: 'web/src/App.vue', title: 'App.vue', content: `<template></template>
<script>
// App.vue monta el router y el estado global.
import router from './router'
export default { name: 'App' }
</script>` },
  { path: 'web/src/router.ts', title: 'router.ts', content: `// router define las vistas del frontend.
import { createRouter } from 'vue-router'
export const routes = [{ path: '/reco', component: {} }]` },
  { path: 'README.md', title: 'README', content: `# AiView
internal/service calcula recomendaciones; ver internal/service/reco.go para el modelo.` },
  { path: 'docs/ADR-001.md', title: 'ADR', content: `# ADR-001
La decisión sobre internal/store fue usar SQLite por simplicidad.` },
];

// 1. Mapa derivado del código: paquetes por carpeta, entry por main.
{
  const sys = buildEmpresaSystem(FILES);
  const pkgs = sys.nodes.filter((n) => n.kind === 'package');
  assert.ok(pkgs.length >= 4, `paquetes: ${pkgs.length}`);
  assert.ok(sys.nodes.some((n) => n.kind === 'entry'), 'debe haber entry');
  assert.ok(sys.nodes.some((n) => n.kind === 'route'), 'debe haber ruta HTTP');
  assert.ok(sys.edges.some((e) => e.kind === 'import'), 'debe haber arista import');
  assert.ok(sys.edges.some((e) => e.kind === 'route'), 'debe haber arista route');
  console.log('ok 1 mapa desde código real');
}

// 2. Imports relativos resuelven a directorios del estudio.
{
  const sys = buildEmpresaSystem(FILES);
  const apiPkg = sys.nodes.find((n) => n.id === 'pkg:internal/api');
  assert.ok(apiPkg, 'pkg internal/api existe');
  assert.ok(apiPkg.imports.includes('pkg:internal/service'), `imports de api: ${apiPkg.imports}`);
  console.log('ok 2 imports resueltos');
}

// 3. «Por qué»: fuentes citadas; sin fuente se dice; choque muestra ambas.
{
  const sys = buildEmpresaSystem(FILES);
  const storeWhy = sys.whys['pkg:internal/store'];
  assert.ok(storeWhy, 'why de store existe');
  assert.ok(storeWhy.hasSource, 'store tiene fuente (comentario o ADR)');
  assert.ok(storeWhy.claims.some((c) => c.file.includes('db.go') || c.file.includes('ADR')), 'cita real');
  // Un paquete sin comentarios ni docs → hasSource false.
  const sys2 = buildEmpresaSystem([
    { path: 'a/x.go', title: 'x', content: 'package a\nfunc X() {}' },
    { path: 'b/y.go', title: 'y', content: 'package b\nfunc Y() {}' },
  ]);
  const lonely = Object.values(sys2.whys).find((w) => !w.hasSource);
  assert.ok(lonely, 'algún nodo sin fuente');
  console.log('ok 3 por-qué con fuente / sin fuente');
}

// 4. Flujos: pasos sobre nodos reales del mapa; guías por rol.
{
  const sys = buildEmpresaSystem(FILES);
  assert.ok(sys.flows.length >= 1, 'hay flujos');
  const nodeIds = new Set(sys.nodes.map((n) => n.id));
  for (const f of sys.flows) {
    for (const st of f.steps) assert.ok(nodeIds.has(st.nodeId), `paso ${st.nodeId} existe en el mapa`);
  }
  assert.equal(sys.guides.length, 4);
  for (const g of sys.guides) {
    for (const fid of g.flowIds) assert.ok(sys.flows.some((f) => f.id === fid), `guía ${g.role} → flujo ${fid} existe`);
  }
  console.log('ok 4 flujos y guías por rol');
}

// 5. Layout determinista: misma entrada → mismas posiciones.
{
  const sys = buildEmpresaSystem(FILES);
  const a = layoutEmpresa(sys);
  const b = layoutEmpresa(sys);
  assert.equal(a.height, b.height);
  for (const [id, p] of a.pos) {
    assert.deepEqual(b.pos.get(id), p, `posición estable para ${id}`);
    assert.ok(p.x >= 0 && p.x + a.nodeW <= a.width && p.y >= 0 && p.y + a.nodeH <= a.height, `dentro del lienzo: ${id}`);
  }
  // Maqueta pág. 9: bandas por capa, de arriba abajo, y ningún nodo encima de otro.
  const labels = a.bands.map((bd) => bd.label);
  assert.ok(labels[0] === 'ENTRADA', `la entrada va arriba: ${labels}`);
  const ys = a.bands.map((bd) => bd.y);
  assert.deepEqual([...ys].sort((x, y) => x - y), ys, 'bandas en orden');
  const boxes = [...a.pos.values()];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const p = boxes[i], q = boxes[j];
    const overlap = p.x < q.x + a.nodeW && q.x < p.x + a.nodeW && p.y < q.y + a.nodeH && q.y < p.y + a.nodeH;
    assert.ok(!overlap, 'sin nodos solapados');
  }
  assert.ok(![...a.pos.keys()].some((id) => id.startsWith('route:')), 'las rutas no se dibujan sueltas');
  const route = sys.nodes.find((n) => n.kind === 'route');
  if (route) assert.ok(a.pos.has(empresaDrawnId(sys, route.id)), 'una ruta se ilumina en su paquete');
  assert.equal(empresaBand({ id: 'pkg:internal/presentation/httpapi', kind: 'package' }), 1);
  assert.equal(empresaBand({ id: 'pkg:internal/application', kind: 'package' }), 2);
  assert.equal(empresaBand({ id: 'pkg:internal/domain', kind: 'package' }), 3);
  assert.equal(empresaBand({ id: 'pkg:internal/infrastructure/localstore', kind: 'package' }), 4);
  // Muchos paquetes: el lienzo crece, no se aprietan.
  const many = buildEmpresaSystem(Array.from({ length: 30 }, (_, i) => ({ path: `pkg${String(i).padStart(2, '0')}/x.go`, title: 'x', content: 'package x' })));
  const big = layoutEmpresa(many);
  assert.ok(big.height > 520, 'el alto crece con el sistema');
  console.log('ok 5 layout por bandas, determinista y sin solapes');
}

// 6. Sin código: sistema vacío honesto (sin nodos falsos).
{
  const sys = buildEmpresaSystem([{ path: 'notas.md', title: 'n', content: '# notas' }]);
  assert.equal(sys.nodes.length, 0);
  assert.equal(sys.flows.length, 0);
  console.log('ok 6 sin código → vacío honesto');
}

// 7. Recorrido real 23-nov (AiView): qué se lee y de dónde sale el «por qué».
{
  const rels = [
    '.atl/skill-registry.md', '.agents/x.md', 'README.md', 'docs/BACKEND.md', 'guide_design/a/code.html',
    ...Array.from({ length: 70 }, (_, i) => `guide_design/p${i}/notas.md`),
    'cmd/api/main.go', 'internal/application/assistant_service.go', 'internal/presentation/httpapi/server.go',
  ];
  const picked = pickEmpresaFiles(rels);
  assert.ok(picked.includes('internal/application/assistant_service.go') && picked.includes('internal/presentation/httpapi/server.go'), 'el código entra antes que las maquetas');
  assert.ok(!picked.some((r) => r.startsWith('.atl') || r.startsWith('.agents')), 'las carpetas ocultas no son el sistema');
  assert.equal(picked.indexOf('README.md'), 3, 'después del código, el README primero');
  assert.ok(!picked.some((r) => r.startsWith('guide_design/p')), 'notas sueltas fuera de docs/ no cuentan como decisiones');

  const paras = commentParagraphs(`package api
// The operator role used to be hardcoded to viewer, which made every editorial and moderation
// endpoint unreachable in a running deployment no matter how it was configured.
func x() {}
// TODO: quitar
`);
  assert.equal(paras.length, 1, `un bloque = una afirmación: ${JSON.stringify(paras)}`);
  assert.equal(paras[0].line, 2);
  assert.ok(paras[0].text.includes('moderation endpoint unreachable'), 'las dos líneas unidas');

  const sys = buildEmpresaSystem([
    { path: 'cmd/api/main_test.go', title: 't', content: `package main
// The operator role used to be hardcoded to viewer, which made every editorial and moderation
// endpoint unreachable in a running deployment no matter how it was configured.
func TestX() {}` },
    { path: '.atl/skill-registry.md', title: 'r', content: '| api | Backend architecture patterns, API design, and server-side best practices | user |' },
  ]);
  const why = Object.values(sys.whys)[0];
  assert.ok(why, 'hay «por qué»');
  const texts = why.claims.map((c) => c.text);
  assert.equal(new Set(texts).size, texts.length, 'sin afirmaciones repetidas');
  assert.ok(!why.claims.some((c) => c.file.startsWith('.atl')), 'nada de .atl/ en el «por qué»');
  assert.equal(why.claims.filter((c) => c.text.startsWith('The operator role')).length, 1, 'el comentario largo sale una vez, entero');
  // Imports repetidos (dos archivos del paquete importan lo mismo): un paso por destino.
  const dup = buildEmpresaSystem([
    { path: 'cmd/api/main.go', title: 'm', content: 'package main\nimport "x/internal/domain"\nimport "x/internal/domain"\nfunc main() {}' },
    { path: 'cmd/api/wire.go', title: 'w', content: 'package main\nimport "x/internal/domain"' },
    { path: 'internal/domain/work.go', title: 'd', content: 'package domain' },
    { path: 'README.md', title: 'r', content: '| Chat IA | RAG sobre el catálogo del domain |' },
  ]);
  const boot = dup.flows.find((fl) => fl.title === 'Arranque y composición');
  assert.ok(boot, 'hay flujo de arranque');
  const targets = boot.steps.slice(1).map((st) => st.nodeId);
  assert.equal(new Set(targets).size, targets.length, `sin pasos repetidos: ${targets}`);
  const readme = Object.values(dup.whys).flatMap((w) => w.claims).find((c) => c.file === 'README.md');
  assert.ok(readme && !readme.text.includes('|') && readme.text.includes('Chat IA — RAG'), 'fila de tabla sin barras: ' + (readme && readme.text));
  console.log('ok 7 recorrido real: archivos, párrafos y carpetas ocultas');
}

// 8. Recorrido real 23-nov: qué es un punto de entrada.
{
  const sys = buildEmpresaSystem([
    { path: 'cmd/api/main.go', title: 'm', content: 'package main' },
    { path: 'internal/presentation/httpapi/server.go', title: 's', content: 'package httpapi' },
    { path: 'frontend/src/main.ts', title: 'f', content: 'import x' },
    { path: 'frontend/src/index.ts', title: 'i', content: 'export {}' },
    { path: 'frontend/src/shared/components/atoms/index.ts', title: 'a', content: 'export {}' },
  ]);
  const entries = sys.nodes.filter((n) => n.kind === 'entry').map((n) => n.file).sort();
  assert.deepEqual(entries, ['cmd/api/main.go', 'frontend/src/index.ts', 'frontend/src/main.ts']);
  console.log('ok 8 puntos de entrada');
}

console.log('student_empresa: TODO VERDE');
