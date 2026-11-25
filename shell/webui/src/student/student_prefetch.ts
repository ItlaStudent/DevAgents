/**
 * Modo Student — cómo prepara el modelo la ruta (prueba del usuario, 24-nov).
 *
 * «Una por una» (por defecto): cada lección, la práctica y el laboratorio se
 * escriben al abrirlos; no se sabe si la persona usa un modelo gratuito con
 * cupo corto. «Ir adelantando»: mientras se avanza, en segundo plano se
 * preparan las lecciones abiertas y la siguiente, la práctica y el laboratorio
 * del tema que toca. «Toda la ruta»: todo al crear la ruta.
 *
 * Lo preparado se guarda en el estudio (`.student/studies/<slug>/…`) y se
 * reutiliza al abrirlo; antes cada apertura volvía a llamar al modelo.
 * Este módulo solo decide QUÉ preparar y DÓNDE se guarda; el panel lo ejecuta.
 */

export type RouteGen = 'one' | 'ahead' | 'all';

export const ROUTE_GEN_DEFAULT: RouteGen = 'one';

export const ROUTE_GEN_OPTIONS: ReadonlyArray<{ id: RouteGen; label: string; hint: string }> = [
  { id: 'one', label: 'Una por una', hint: 'El modelo escribe cada lección al abrirla. Lo más prudente con modelos gratuitos.' },
  { id: 'ahead', label: 'Ir adelantando', hint: 'Mientras avanzas, prepara en segundo plano las lecciones abiertas y la siguiente, la práctica y el laboratorio.' },
  { id: 'all', label: 'Toda la ruta de golpe', hint: 'Al crear la ruta prepara todas las lecciones, la práctica y los laboratorios. Gasta más llamadas al modelo.' },
];

export function parseRouteGen(v: unknown): RouteGen {
  return v === 'one' || v === 'ahead' || v === 'all' ? v : ROUTE_GEN_DEFAULT;
}

export type PrefetchKind = 'lesson' | 'practice' | 'lab';

export interface PrefetchJob {
  kind: PrefetchKind;
  /** '' para la práctica, que es de todo el estudio. */
  topicId: string;
  title: string;
}

export interface PlanItem {
  topicId: string;
  title: string;
}

/** Lecciones que «Ir adelantando» tiene listas por delante como mucho. */
export const AHEAD_LESSONS = 3;

/** Nombre de archivo seguro para un id de tema (sin rutas ni caracteres raros). */
export function safeTopicFile(topicId: string): string {
  const s = topicId.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);
  return s || 'tema';
}

/** Archivo del estudio donde se guarda lo preparado por un trabajo. */
export function prefetchFile(job: Pick<PrefetchJob, 'kind' | 'topicId'>): string {
  if (job.kind === 'practice') return 'exercises.json';
  return `${job.kind === 'lesson' ? 'lessons' : 'labs'}/${safeTopicFile(job.topicId)}.json`;
}

export function prefetchKey(job: Pick<PrefetchJob, 'kind' | 'topicId'>): string {
  return job.kind === 'practice' ? 'practice' : `${job.kind}:${job.topicId}`;
}

/**
 * Qué preparar ahora, en orden. `unlocked(id)` dice si la lección ya se puede
 * abrir; `ready` son las claves (`prefetchKey`) que ya están guardadas.
 */
export function prefetchJobs(
  mode: RouteGen,
  plan: readonly PlanItem[],
  completed: readonly string[],
  unlocked: (topicId: string) => boolean,
  ready: ReadonlySet<string>,
): PrefetchJob[] {
  if (mode === 'one' || plan.length === 0) return [];
  const pending = plan.filter((p) => !completed.includes(p.topicId));
  let lessons: readonly PlanItem[];
  let labs: readonly PlanItem[];
  if (mode === 'all') {
    lessons = pending;
    labs = plan;
  } else {
    const open = pending.filter((p) => unlocked(p.topicId));
    const firstLocked = pending.find((p) => !unlocked(p.topicId));
    lessons = [...open, ...(firstLocked ? [firstLocked] : [])].slice(0, AHEAD_LESSONS);
    labs = pending.slice(0, 1);
  }
  const jobs: PrefetchJob[] = [
    ...lessons.map((p) => ({ kind: 'lesson' as const, topicId: p.topicId, title: p.title })),
    { kind: 'practice' as const, topicId: '', title: 'Práctica' },
    ...labs.map((p) => ({ kind: 'lab' as const, topicId: p.topicId, title: p.title })),
  ];
  return jobs.filter((j) => !ready.has(prefetchKey(j)));
}

/** Texto de estado de la cola para la pestaña Ruta ('' si no hay nada que decir). */
export function prefetchStatus(state: { mode: RouteGen; current: PrefetchJob | null; done: number; total: number; waiting: boolean; error: string }): string {
  if (state.mode === 'one') return '';
  if (state.error) return `No pude adelantar: ${state.error}. Lo que falte se escribe al abrirlo.`;
  if (!state.current) return state.total > 0 && state.done >= state.total ? `Listo en segundo plano: ${state.done} de ${state.total}.` : '';
  const what = state.current.kind === 'lesson' ? `la lección «${state.current.title}»` : state.current.kind === 'practice' ? 'la práctica' : `el laboratorio de «${state.current.title}»`;
  if (state.waiting) return `En pausa mientras el modelo trabaja en lo que tienes abierto; luego sigue con ${what}.`;
  return `Preparando en segundo plano ${what} (${state.done + 1} de ${state.total}).`;
}
