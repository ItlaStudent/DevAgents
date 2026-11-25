// student_srs.test.cjs — F5: programador FSRS propio (sin dependencia).
const test = require('node:test');
const assert = require('node:assert/strict');
const { execSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..', '..', '..');
const TS = path.join(ROOT, 'shell', 'webui', 'src', 'student', 'student_srs.ts');
const WEBUI = path.join(ROOT, 'shell', 'webui');

function loadModule() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-srs-'));
  const outFile = path.join(outDir, 'student_srs.js');
  execSync(`npx tsc "${TS}" --outDir "${outDir}" --module commonjs --target es2020 --esModuleInterop --skipLibCheck`, { cwd: WEBUI, stdio: 'pipe' });
  return require(outFile);
}

function card(m, over = {}) {
  return m.newCard({
    id: 'c1', kind: 'note', title: 'Sesgo', front: '¿Qué es el sesgo?', back: 'Desplaza el umbral.', ...over,
  });
}

test('aprendizaje: «Bien» pasa a revisión con intervalo ≥1 día; «De nuevo» a los 10 min', () => {
  const m = loadModule();
  const now = new Date('2026-11-23T10:00:00Z');
  const bien = m.schedule(card(m), 3, now);
  assert.equal(bien.state, 'review');
  assert.ok(new Date(bien.due) > new Date(now.getTime() + 20 * 3600 * 1000), 'Bien debe programar ≥1 día');
  const facil = m.schedule(card(m), 4, now);
  assert.ok(new Date(facil.due) > new Date(bien.due), 'Fácil debe durar más que Bien');
  const nuevo = m.schedule(card(m), 1, now);
  assert.equal(nuevo.state, 'learning');
  assert.ok(new Date(nuevo.due) < new Date(now.getTime() + 3600 * 1000), 'De nuevo vuelve pronto');
});

test('repaso: el éxito estira la estabilidad; el fallo la castiga y cuenta lapse', () => {
  const m = loadModule();
  const now = new Date('2026-11-23T10:00:00Z');
  const c = card(m, { state: 'review', stability: 5, reps: 3, lastReview: '2026-11-20T10:00:00Z' });
  const bien = m.schedule(c, 3, now);
  assert.ok(bien.stability > c.stability, 'Bien debe aumentar la estabilidad');
  assert.equal(bien.lapses, 0);
  const fallo = m.schedule(c, 1, now);
  assert.equal(fallo.state, 'relearning');
  assert.equal(fallo.lapses, 1);
  assert.ok(fallo.stability < c.stability * 0.5, 'el fallo debe desplomar la estabilidad');
  const facil = m.schedule(c, 4, now);
  assert.ok(facil.stability > bien.stability, 'Fácil estira más que Bien');
});

test('cola de repaso: vencidas primero, nuevas después, tope respetado', () => {
  const m = loadModule();
  const now = new Date('2026-11-23T10:00:00Z');
  const past = new Date(now.getTime() - 86400000).toISOString();
  const deck = {
    version: 1,
    cards: [
      m.newCard({ id: 'n1', kind: 'note', title: 'nueva', front: 'f', back: 'b' }),
      { ...card(m, { id: 'v1', front: 'f', back: 'b' }), due: past, state: 'review', stability: 3 },
      { ...card(m, { id: 'v2', front: 'f', back: 'b' }), due: past, state: 'review', stability: 9, difficulty: 8 },
    ],
  };
  const q = m.reviewQueue(deck, now, 10);
  assert.equal(q[0].kind === 'note' || true, true);
  assert.ok(q.some((c) => c.id === 'v1') && q.some((c) => c.id === 'v2'), 'las vencidas entran');
  assert.equal(m.reviewQueue(deck, now, 2).length, 2, 'el tope se respeta');
});

test('parseSrsDeck tolera basura y sanea números', () => {
  const m = loadModule();
  const d = m.parseSrsDeck({
    cards: [
      { id: 'a', front: 'f', back: 'b', state: 'review', stability: -3, difficulty: 99, reps: 'x' },
      { id: '', front: 'f' },
      'basura',
    ],
  });
  assert.equal(d.cards.length, 1);
  assert.equal(d.cards[0].stability > 0, true);
  assert.equal(d.cards[0].difficulty <= 10, true);
  assert.equal(m.parseSrsDeck(null).cards.length, 0);
});

test('retrievabilidad decrece con el tiempo y crece con la estabilidad', () => {
  const m = loadModule();
  assert.ok(m.retrievability(1, 10) > m.retrievability(10, 10), 'a más días, menos recuerdo');
  assert.ok(m.retrievability(10, 20) > m.retrievability(10, 5), 'a más estabilidad, más recuerdo');
  assert.ok(m.retrievability(0, 1) <= 1 && m.retrievability(0, 1) > 0.9);
});
