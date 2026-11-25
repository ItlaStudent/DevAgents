/**
 * Modo Student — datos del estudio (D10 de la maqueta v2):
 * todo vive en `.student/` como archivos normales (Markdown/JSON), así que se
 * pueden leer, respaldar y versionar con las herramientas de siempre.
 * Desactivar el modo no borra nada.
 *
 * Dónde (corrección del 23-nov, S3/S22):
 *   <carpeta de trabajo>/.student/profile.json   índice de estudios de esta carpeta
 *   <carpeta del estudio>/.student/studies/<slug>/*.json   datos de cada estudio
 *   <carpeta del estudio>/.student/notes/*.md, research/*.md
 * Si el estudio está dentro de la carpeta de trabajo, ambas coinciden.
 *
 * E/S (corrección S1, S2, S6):
 *   - `doc.save` NO crea carpetas: `ensureDir` las crea nivel a nivel con
 *     `fs.mkdir`, partiendo de una raíz que existe.
 *   - «No existe» se decide listando desde la raíz (el host da el mismo error
 *     para «falta» y para «no autorizado»), así un archivo ausente es `null`
 *     y un acceso denegado es un ERROR con su motivo, nunca un perfil vacío.
 *   - El contenido se lee aunque el host marque `readOnly`: solo lectura
 *     significa «no se edita en el editor», no «no existe».
 */
import type { CoreApi } from '../bridge/core_api';

export const STUDENT_DIR = '.student';
export const STUDENT_PROFILE = '.student/profile.json';
export const STUDENT_STUDIES_DIR = '.student/studies';

export type StudyKind = 'learning' | 'empresa';
export type StudyStatus = 'new' | 'exam' | 'route' | 'active' | 'done';

export interface Study {
  slug: string;
  title: string;
  kind: StudyKind;
  /** Carpeta del estudio: ruta absoluta, o '' = la carpeta de trabajo. */
  source: string;
  color: string;
  status: StudyStatus;
  /** Progreso 0..1 para la lista lateral; lo calculan las fases F3+. */
  progress: number;
  lessonsDone: number;
  lessonsTotal: number;
  updatedAt: string;
}

export interface StudentProfile {
  version: 1;
  studies: Study[];
}

/** Error de E/S de Student con un motivo legible para la pantalla. */
export class StudentIoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StudentIoError';
  }
}

/** Texto del error para mostrarlo tal cual (sin «Error:» repetidos). */
export function errorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return raw.replace(/^(Error:\s*)+/, '').trim() || 'error desconocido';
}

const STUDY_COLORS = ['#c9a46a', '#7fa36b', '#6f93b5', '#b07fa8', '#c97f5f'];
const STUDY_STATUSES: ReadonlySet<string> = new Set(['new', 'exam', 'route', 'active', 'done']);
const STUDY_KINDS: ReadonlySet<string> = new Set(['learning', 'empresa']);

export function joinPath(root: string, rel: string): string {
  return `${root.replace(/[\\/]+$/, '')}/${rel.replace(/^[\\/]+/, '')}`;
}

/** Último componente de una ruta (para mostrar sin la ruta completa, S15). */
export function baseName(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function slugify(title: string): string {
  const s = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return s || 'estudio';
}

/** Valida un study.json leído de disco; null si no es un estudio válido. */
export function parseStudy(raw: unknown, fallbackSlug = ''): Study | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const title = str(o.title).trim();
  if (!title) return null;
  const kind = STUDY_KINDS.has(str(o.kind)) ? (str(o.kind) as StudyKind) : 'learning';
  const status = STUDY_STATUSES.has(str(o.status)) ? (str(o.status) as StudyStatus) : 'new';
  const num = (v: unknown, d: number, max: number): number => {
    const n = typeof v === 'number' && Number.isFinite(v) ? v : d;
    return Math.max(0, Math.min(max, n));
  };
  return {
    slug: str(o.slug).trim() || fallbackSlug || slugify(title),
    title,
    kind,
    source: str(o.source),
    color: str(o.color) || STUDY_COLORS[0],
    status,
    progress: num(o.progress, 0, 1),
    lessonsDone: num(o.lessonsDone, 0, 999),
    lessonsTotal: num(o.lessonsTotal, 0, 999),
    updatedAt: str(o.updatedAt),
  };
}

export function parseProfile(raw: unknown): StudentProfile {
  const studies: Study[] = [];
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (Array.isArray(o.studies)) {
    for (const item of o.studies) {
      const s = parseStudy(item);
      if (s) studies.push(s);
    }
  }
  return { version: 1, studies };
}

function segments(rel: string): string[] {
  return rel.split(/[\\/]+/).filter((s) => s && s !== '.');
}

async function listOrThrow(core: CoreApi, dir: string, base: string) {
  try {
    return await core.listDir(dir);
  } catch (e) {
    throw new StudentIoError(`No puedo leer la carpeta «${baseName(dir)}» (${errorText(e)}). ` +
      (dir === base
        ? 'Vuelve a elegirla con «Elegir carpeta» para darle acceso a DevAgents.'
        : 'Comprueba que existe y que DevAgents tiene acceso.'));
  }
}

/**
 * ¿Qué hay en `<base>/<rel>`? Recorre desde `base` (que debe existir y estar
 * autorizada); 'missing' solo si algún nivel no está en el listado de su padre.
 */
export async function pathState(core: CoreApi, base: string, rel: string): Promise<'file' | 'dir' | 'missing'> {
  const parts = segments(rel);
  let cur = base;
  for (let i = 0; i < parts.length; i++) {
    const listing = await listOrThrow(core, cur, base);
    const hit = listing.entries.find((e) => e.name.toLowerCase() === parts[i].toLowerCase());
    if (!hit) return 'missing';
    if (i === parts.length - 1) return hit.isDir ? 'dir' : 'file';
    if (!hit.isDir) throw new StudentIoError(`«${parts.slice(0, i + 1).join('/')}» es un archivo, no una carpeta.`);
    cur = hit.path || joinPath(cur, hit.name);
  }
  return 'dir';
}

/** Crea `<base>/<rel>` nivel a nivel con `fs.mkdir`; devuelve la ruta final. */
export async function ensureDir(core: CoreApi, base: string, rel: string): Promise<string> {
  let cur = base;
  for (const part of segments(rel)) {
    const listing = await listOrThrow(core, cur, base);
    const hit = listing.entries.find((e) => e.name.toLowerCase() === part.toLowerCase());
    if (hit) {
      if (!hit.isDir) throw new StudentIoError(`No puedo crear la carpeta «${part}»: ya hay un archivo con ese nombre.`);
      cur = hit.path || joinPath(cur, hit.name);
      continue;
    }
    try {
      cur = (await core.mkdir(cur, part)).path;
    } catch (e) {
      throw new StudentIoError(`No pude crear la carpeta «${part}» en «${baseName(cur)}» (${errorText(e)}). ` +
        'Si la carpeta del estudio está fuera de la carpeta de trabajo, vuelve a elegirla con «Elegir carpeta».');
    }
  }
  return cur;
}

/** Texto de `<base>/<rel>`; null si NO existe. Cualquier otro fallo, error. */
export async function readTextAt(core: CoreApi, base: string, rel: string): Promise<string | null> {
  if ((await pathState(core, base, rel)) !== 'file') return null;
  try {
    return (await core.openDoc(joinPath(base, rel))).content;
  } catch (e) {
    throw new StudentIoError(`No pude abrir «${rel}» (${errorText(e)}).`);
  }
}

/** JSON de `<base>/<rel>`; null si no existe; error si está dañado o no se lee. */
export async function readJsonAt(core: CoreApi, base: string, rel: string): Promise<unknown | null> {
  const text = await readTextAt(core, base, rel);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new StudentIoError(`«${rel}» está dañado y no se puede leer (${errorText(e)}). Revísalo o bórralo para empezar de cero.`);
  }
}

/** Escribe `<base>/<rel>` creando las carpetas que falten. */
export async function writeTextAt(core: CoreApi, base: string, rel: string, text: string): Promise<string> {
  const parts = segments(rel);
  const dir = parts.slice(0, -1).join('/');
  const parent = dir ? await ensureDir(core, base, dir) : base;
  const path = joinPath(parent, parts[parts.length - 1]);
  try {
    await core.saveDoc(path, text, true);
  } catch (e) {
    throw new StudentIoError(`No pude guardar «${rel}» (${errorText(e)}).`);
  }
  return path;
}

export async function writeJsonAt(core: CoreApi, base: string, rel: string, data: unknown): Promise<string> {
  return writeTextAt(core, base, rel, JSON.stringify(data, null, 2));
}

/** Lista los estudios de `.student/profile.json`; vacío si aún no existe. */
export async function loadProfile(core: CoreApi, root: string): Promise<StudentProfile> {
  return parseProfile(await readJsonAt(core, root, STUDENT_PROFILE));
}

/** Crea `.student/` y el profile si faltan; devuelve el profile resultante. */
export async function ensureStudentDir(core: CoreApi, root: string): Promise<StudentProfile> {
  const raw = await readJsonAt(core, root, STUDENT_PROFILE);
  if (raw !== null) return parseProfile(raw);
  const empty: StudentProfile = { version: 1, studies: [] };
  await writeJsonAt(core, root, STUDENT_PROFILE, empty);
  return empty;
}

export async function saveProfile(core: CoreApi, root: string, profile: StudentProfile): Promise<void> {
  await writeJsonAt(core, root, STUDENT_PROFILE, profile);
}

/** Carpeta donde vive el `.student/` de un estudio (S3: la del estudio). */
export function studyDataRoot(study: Study, workspaceRoot: string): string {
  return study.source && /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(study.source) ? study.source : workspaceRoot;
}

/** Ruta relativa de un archivo de datos del estudio, dentro de su `.student/`. */
export function studyRel(study: Study, file: string): string {
  return `${STUDENT_STUDIES_DIR}/${study.slug}/${file}`;
}

export async function saveStudy(core: CoreApi, root: string, study: Study): Promise<void> {
  await writeJsonAt(core, studyDataRoot(study, root), studyRel(study, 'study.json'), study);
}

/** Registra un estudio nuevo (o actualiza el existente por slug). */
export async function upsertStudy(core: CoreApi, root: string, study: Study): Promise<StudentProfile> {
  const profile = await loadProfile(core, root);
  const idx = profile.studies.findIndex((s) => s.slug === study.slug);
  const entry = { ...study, updatedAt: new Date().toISOString() };
  if (idx >= 0) profile.studies[idx] = entry;
  else profile.studies.push(entry);
  await saveStudy(core, root, entry);
  await saveProfile(core, root, profile);
  return profile;
}
