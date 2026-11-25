// F7 (D13/D5/D11): chat del tutor — parser tolerante, propuestas con
// catálogo cerrado, sistema de instrucciones con regla de fuentes y
// markdown de investigación con fuente+fecha.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
  }).outputText, filename);
};
const {
  buildResearchMarkdown,
  buildTutorSystem,
  emptyTutorState,
  parseTutorReply,
  parseTutorState,
  researchFileName,
  validateProposal,
} = require('../src/student/student_tutor.ts');

// 1. Parser de estado tolerante: basura no rompe, entradas válidas pasan.
{
  const st = parseTutorState({
    messages: [
      { role: 'user', text: 'hola', at: '2026-01-01' },
      { role: 'assistant', text: 'respuesta', sources: ['a.md:3'], at: '2026-01-01' },
      { role: 'system', text: 'ignorado' },
      { role: 'user' }, // sin texto: fuera
      'basura',
    ],
    proposals: [{ kind: 'models_policy', label: 'Solo locales', payload: { policy: 'free-local' } }],
  });
  assert.equal(st.messages.length, 2);
  assert.equal(st.messages[0].role, 'user');
  assert.equal(st.proposals.length, 1);
  assert.equal(parseTutorState(null).messages.length, 0);
  assert.equal(parseTutorState('x').proposals.length, 0);
  console.log('ok 1 parseTutorState tolerante');
}

// 2. Propuestas: catálogo cerrado — kinds y payloads inválidos rechazados.
{
  assert.equal(validateProposal({ kind: 'delete_everything', label: 'x', payload: {} }), null);
  assert.equal(validateProposal({ kind: 'models_policy', label: '', payload: { policy: 'free-local' } }), null);
  assert.equal(validateProposal({ kind: 'models_policy', label: 'x', payload: { policy: 'gpt-5' } }), null);
  assert.equal(validateProposal({ kind: 'practice_density', label: 'x', payload: { density: 'much' } }), null);
  assert.equal(validateProposal({ kind: 'folder_note', label: 'x', payload: { note: 'n' } })?.kind, 'folder_note');
  const ok = validateProposal({ kind: 'level_hint', label: 'Bajar nivel', payload: { level: 'principiante' } });
  assert.equal(ok.status, 'pending');
  console.log('ok 2 validateProposal catálogo cerrado');
}

// 3. parseTutorReply: separa texto y propuestas; JSON inválido se descarta.
{
  const withProp = parseTutorReply('Te propongo un cambio.\n```propuestas\n[{"kind":"practice_density","label":"Más práctica","payload":{"density":"more"}}]\n```');
  assert.equal(withProp.text, 'Te propongo un cambio.');
  assert.equal(withProp.proposals.length, 1);
  const bad = parseTutorReply('Texto.\n```propuestas\n{no json}\n```');
  assert.equal(bad.proposals.length, 0);
  assert.ok(bad.text.includes('Texto.'));
  const none = parseTutorReply('Solo texto sin valla.');
  assert.equal(none.proposals.length, 0);
  assert.equal(none.text, 'Solo texto sin valla.');
  console.log('ok 3 parseTutorReply');
}

// 4. Sistema de instrucciones: regla de fuentes y propuestas documentadas.
{
  const sys = buildTutorSystem({
    title: 'Redes', slug: 'redes', status: 'active', source: 'estudio',
    lessonsDone: 2, lessonsTotal: 5, practiceDone: 1, notesCount: 3, dueCount: 2,
    modelsPolicy: 'free-local',
    excerpts: [{ file: 'notas.md', line: 4, text: 'La neurona suma entradas por pesos.' }],
    researchFiles: [],
  });
  assert.ok(sys.includes('sin fuente'));
  assert.ok(sys.includes('archivo:línea') || sys.includes('archivo'));
  assert.ok(sys.includes('notas.md:4'));
  assert.ok(sys.includes('free-local'));
  assert.ok(sys.includes('```propuestas'));
  assert.ok(sys.includes('NUNCA'));
  console.log('ok 4 buildTutorSystem reglas D5/D13');
}

// 5. Investigación: markdown con fuente y fecha; nombre de archivo seguro.
{
  const md = buildResearchMarkdown({
    topic: 'Redes Neuronales!!',
    body: 'Contenido citado.',
    sources: ['notas.md:4', '.student/research/otro.md'],
    date: '2026-11-23',
  });
  assert.ok(md.includes('# Investigación: Redes Neuronales!!'));
  assert.ok(md.includes('Fecha: 2026-11-23'));
  assert.ok(md.includes('- notas.md:4'));
  assert.ok(md.includes('Contenido citado.'));
  const name = researchFileName('¡Hola Mundo!', '2026-11-23');
  assert.ok(/^[a-z0-9-]+-2026-11-23\.md$/.test(name), name);
  assert.equal(researchFileName('', '2026-11-23'), 'tema-2026-11-23.md');
  console.log('ok 5 buildResearchMarkdown + researchFileName');
}

// 6. Estado vacío es estable.
{
  const e = emptyTutorState();
  assert.deepEqual(e, { messages: [], proposals: [] });
  console.log('ok 6 emptyTutorState');
}

console.log('student_tutor: TODO VERDE');
