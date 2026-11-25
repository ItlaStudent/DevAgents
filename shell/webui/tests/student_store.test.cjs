// Modo Student — .student/ (D10): profile.json y studies/<slug>/study.json.
//
// 23-nov (S1, S2, S3, S6): el doble de CoreApi se comporta COMO EL HOST REAL,
// no como un mapa que acepta cualquier ruta (ese doble escondió los fallos de
// la entrega anterior):
//   - doc.save NO crea carpetas: si falta el padre, E_SAVE_UNSAFE.
//   - doc.open devuelve readOnly:true (lo que hacía el host con rutas con '/').
//   - fs.list de una carpeta que no existe o fuera de las raíces concedidas:
//     E_LIST_ROOT_NOT_AUTHORIZED (el host no distingue los dos casos).
//   - fs.mkdir crea UN nivel y falla si ya existe.
//   - Solo se lee/escribe bajo raíces concedidas (carpeta de trabajo + las
//     concedidas por el selector de carpeta del estudio).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
  }).outputText, filename);
};
const {
  STUDENT_PROFILE,
  STUDENT_STUDIES_DIR,
  slugify,
  parseStudy,
  parseProfile,
  loadProfile,
  ensureStudentDir,
  upsertStudy,
  readJsonAt,
  writeJsonAt,
  pathState,
  studyDataRoot,
  baseName,
  StudentIoError,
} = require('../src/student/student_store.ts');

const ROOT = 'C:\\proyecto';
const OUTSIDE = 'D:\\apuntes\\redes';

const norm = (p) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

function hostLikeCore(grantedRoots) {
  const dirs = new Set([norm(ROOT), norm(OUTSIDE), norm('D:\\apuntes')]);
  const files = new Map();
  const granted = () => grantedRoots.map(norm);
  const inGranted = (p) => granted().some((r) => norm(p) === r || norm(p).startsWith(r + '\\'));
  const parentOf = (p) => norm(p).replace(/\\[^\\]+$/, '');
  return {
    files,
    dirs,
    calls: [],
    async listDir(p) {
      this.calls.push(['fs.list', p]);
      if (p === '') return { root: ROOT, entries: [] };
      if (!inGranted(p) || !dirs.has(norm(p))) throw new Error('E_LIST_ROOT_NOT_AUTHORIZED: Carpeta no autorizada o insegura');
      const entries = [];
      for (const d of dirs) if (parentOf(d) === norm(p) && d !== norm(p)) entries.push({ name: d.split('\\').pop(), path: d, isDir: true });
      for (const f of files.keys()) if (parentOf(f) === norm(p)) entries.push({ name: f.split('\\').pop(), path: f, isDir: false });
      return { root: ROOT, entries };
    },
    async mkdir(parent, name) {
      this.calls.push(['fs.mkdir', parent, name]);
      if (!inGranted(parent) || !dirs.has(norm(parent))) throw new Error('E_CREATE_NOT_AUTHORIZED: La ruta de creación no está autorizada');
      const p = `${norm(parent)}\\${name.toLowerCase()}`;
      if (dirs.has(p) || files.has(p)) throw new Error('E_CREATE_EXISTS: No se puede crear: ya existe');
      dirs.add(p);
      return { path: p };
    },
    async openDoc(p) {
      if (!inGranted(p) || !files.has(norm(p))) throw new Error('E_OPEN_DENIED: No se pudo abrir el documento (no autorizado, inseguro o incompleto)');
      return { path: p, content: files.get(norm(p)), readOnly: true };
    },
    async saveDoc(p, content) {
      if (!inGranted(p)) throw new Error('E_SAVE_NOT_AUTHORIZED: La ruta de guardado no está autorizada');
      if (!dirs.has(parentOf(p))) throw new Error('E_SAVE_UNSAFE: Guardado denegado: ruta insegura');
      files.set(norm(p), content);
      return { saved: true };
    },
  };
}

// slugify: minúsculas, sin acentos, guiones, tope 60.
assert.equal(slugify('Redes Neuronales!'), 'redes-neuronales');
assert.equal(slugify('Año #1 · Funciones'), 'ano-1-funciones');
assert.equal(slugify('   '), 'estudio');
assert.ok(slugify('x'.repeat(100)).length <= 60);
assert.equal(baseName('C:\\tmp\\st-proyecto\\redes'), 'redes', 'S15: en pantalla, el nombre de la carpeta');
assert.equal(baseName('C:/tmp/redes/'), 'redes');

// parseStudy: válido pasa; basura devuelve null (nunca un estudio roto en la lista).
const good = parseStudy({ title: 'Git básico', kind: 'learning', status: 'active', lessonsDone: 3, lessonsTotal: 5, progress: 0.6, color: '#fff' });
assert.equal(good.title, 'Git básico');
assert.equal(good.slug, 'git-basico');
assert.equal(good.progress, 0.6);
assert.equal(parseStudy(null), null);
assert.equal(parseStudy({}), null, 'sin título no es estudio');
assert.equal(parseStudy({ title: 'X', kind: 'raro', status: 'raro' }).kind, 'learning');
assert.equal(parseStudy({ title: 'X', status: 'raro' }).status, 'new');
assert.equal(parseStudy({ title: 'X', progress: 99 }).progress, 1, 'progress acotado');
assert.equal(parseStudy({ title: 'X', progress: -2 }).progress, 0);

(async () => {
  // S1: ensureStudentDir CREA .student/ (fs.mkdir) antes de guardar; el host
  // no crea carpetas al guardar.
  const core = hostLikeCore([ROOT]);
  let profile = await ensureStudentDir(core, ROOT);
  assert.deepEqual(profile.studies, []);
  assert.ok(core.dirs.has(norm(`${ROOT}\\.student`)), 'S1: .student/ creada con fs.mkdir');
  assert.ok(core.files.has(norm(`${ROOT}/${STUDENT_PROFILE}`)), 'S1: profile.json guardado dentro');
  assert.ok(core.calls.some((c) => c[0] === 'fs.mkdir' && c[2] === '.student'));

  // S1 + S3: estudio DENTRO de la carpeta de trabajo: su study.json va en
  // <raíz>/.student/studies/<slug>/, creando cada nivel.
  const inside = { slug: 'git-basico', title: 'Git básico', kind: 'learning', source: '', color: '#7fa36b', status: 'active', progress: 0.4, lessonsDone: 2, lessonsTotal: 5, updatedAt: '' };
  profile = await upsertStudy(core, ROOT, inside);
  assert.equal(profile.studies.length, 1);
  assert.ok(core.files.has(norm(`${ROOT}/${STUDENT_STUDIES_DIR}/git-basico/study.json`)), 'S1: studies/<slug>/ creadas');

  // S2: el host marca readOnly; el perfil se lee IGUAL (antes salía vacío y
  // los estudios «desaparecían»). Mutación: tratar readOnly como ausente.
  profile = await loadProfile(core, ROOT);
  assert.equal(profile.studies.length, 1, 'S2: readOnly no vacía el perfil');
  assert.equal(profile.studies[0].slug, 'git-basico');
  // ensureStudentDir con perfil existente NO lo reescribe vacío.
  profile = await ensureStudentDir(core, ROOT);
  assert.equal(profile.studies.length, 1, 'S2: ensureStudentDir no pisa el perfil existente');

  // Mismo slug actualiza, no duplica.
  profile = await upsertStudy(core, ROOT, { ...inside, status: 'done', progress: 1, lessonsDone: 5 });
  assert.equal(profile.studies.length, 1, 'mismo slug actualiza, no duplica');
  assert.equal(profile.studies[0].status, 'done');

  // S3: estudio FUERA de la carpeta de trabajo, carpeta concedida por el
  // selector del estudio: sus datos viven en <carpeta del estudio>/.student/.
  const coreOut = hostLikeCore([ROOT, OUTSIDE]);
  await ensureStudentDir(coreOut, ROOT);
  const outside = { ...inside, slug: 'redes', title: 'redes', source: OUTSIDE };
  assert.equal(studyDataRoot(outside, ROOT), OUTSIDE, 'S3: la carpeta del estudio es la raíz de sus datos');
  assert.equal(studyDataRoot(inside, ROOT), ROOT, 'estudio sin carpeta propia: carpeta de trabajo');
  await upsertStudy(coreOut, ROOT, outside);
  assert.ok(coreOut.files.has(norm(`${OUTSIDE}/${STUDENT_STUDIES_DIR}/redes/study.json`)), 'S3/D10: study.json en <carpeta del estudio>/.student/');
  assert.ok(!coreOut.files.has(norm(`${ROOT}/${STUDENT_STUDIES_DIR}/redes/study.json`)), 'S22: los datos del estudio no se mezclan en la carpeta de trabajo');
  assert.ok(coreOut.files.get(norm(`${ROOT}/${STUDENT_PROFILE}`)).includes('redes'), 'el índice de estudios sigue en la carpeta de trabajo');

  // S3/S6: carpeta del estudio SIN conceder (p. ej. tras reiniciar): error
  // con el motivo y qué hacer, nunca un «no existe» silencioso.
  const coreDenied = hostLikeCore([ROOT]);
  await assert.rejects(
    () => readJsonAt(coreDenied, OUTSIDE, `${STUDENT_STUDIES_DIR}/redes/exam.json`),
    (e) => e instanceof StudentIoError && /Elegir carpeta/.test(e.message) && /E_LIST_ROOT_NOT_AUTHORIZED/.test(e.message),
    'S6: sin acceso se dice por qué y cómo arreglarlo',
  );
  await assert.rejects(() => writeJsonAt(coreDenied, OUTSIDE, `${STUDENT_STUDIES_DIR}/redes/exam.json`, {}), StudentIoError);

  // Ausente de verdad (con acceso) → null, sin error.
  assert.equal(await readJsonAt(coreOut, OUTSIDE, `${STUDENT_STUDIES_DIR}/redes/exam.json`), null);
  assert.equal(await pathState(coreOut, OUTSIDE, `${STUDENT_STUDIES_DIR}/redes`), 'dir');
  assert.equal(await pathState(coreOut, OUTSIDE, '.student/notes'), 'missing');

  // S6: JSON dañado es un ERROR visible, no un perfil vacío que luego se
  // sobrescribe (antes: loadProfile devolvía [] y ensureStudentDir lo pisaba).
  core.files.set(norm(`${ROOT}/${STUDENT_PROFILE}`), '{ roto');
  await assert.rejects(() => loadProfile(core, ROOT), (e) => /dañado/.test(e.message));
  await assert.rejects(() => ensureStudentDir(core, ROOT), (e) => /dañado/.test(e.message), 'no se pisa un perfil dañado');
  assert.equal(core.files.get(norm(`${ROOT}/${STUDENT_PROFILE}`)), '{ roto', 'el archivo dañado queda intacto');

  // parseProfile filtra entradas no-study del array.
  const mixed = parseProfile({ studies: [{ title: 'A' }, { foo: 1 }, 'x', { title: 'B', kind: 'empresa' }] });
  assert.equal(mixed.studies.length, 2);
  assert.equal(mixed.studies[1].kind, 'empresa');

  console.log('STUDENT_STORE: S1 crea carpetas, S2 lee con readOnly, S3 datos en la carpeta del estudio, S6 errores con motivo PASS');
})().catch((e) => { console.error(e); process.exit(1); });
