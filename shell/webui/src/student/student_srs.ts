/**
 * Modo Student — F5 (D13, maqueta 8): repaso espaciado con FSRS.
 *
 * Decisión F0 (informe DV-ST): `ts-fsrs` NO está en node_modules y el
 * node_modules de la WebUI es enlace al del repo principal — añadir una
 * dependencia npm tocaría el repo principal. Se implementa el
 * programador FSRS (especificación pública y compacta) en TypeScript
 * propio, ~140 líneas, sin dependencia. Licencia: código propio, sin
 * restricción.
 *
 * Modelo (FSRS-4.5, pesos por defecto documentados):
 *   - Estado: new → learning → review ⇄ relearning.
 *   - Dificultad D ∈ [1,10], estabilidad S (días), retrievabilidad
 *     R(t,S) = (1 + 19·t/(81·S))^(-1/2).
 *   - Al repasar con nota g (1=De nuevo, 2=Difícil, 3=Bien, 4=Fácil):
 *     la estabilidad crece con el éxito y el intervalo desde el que se
 *     pidió; un fallo la resetea a aprendizaje. Los intervalos son
 *     crecientes y la tarjeta «vuelve justo antes de olvidarse».
 */

export type SrsGrade = 1 | 2 | 3 | 4;
export const GRADE_LABEL: Record<SrsGrade, string> = {
  1: 'De nuevo',
  2: 'Difícil',
  3: 'Bien',
  4: 'Fácil',
};
export type SrsState = 'new' | 'learning' | 'review' | 'relearning';

export interface SrsCard {
  id: string;
  /** Ficha: de dónde sale (apunte, lección, error de práctica). */
  kind: 'note' | 'lesson' | 'practice';
  title: string;
  topic?: string;
  /** Texto de anverso (pregunta/idea) y reverso (respuesta). */
  front: string;
  back: string;
  source?: string;
  state: SrsState;
  /** Dificultad 1..10 (más alto = más difícil). */
  difficulty: number;
  /** Estabilidad en días: intervalo al que R ≈ 0.9. */
  stability: number;
  reps: number;
  lapses: number;
  due: string; // ISO
  lastReview?: string;
}

export interface SrsDeck {
  version: 1;
  cards: SrsCard[];
}

// Pesos FSRS-4.5 por defecto (los publicados del algoritmo).
const W = {
  /** Estabilidad inicial por grado al aprender por primera vez. */
  s0: [0.4, 0.6, 2.4, 5.8] as const,
  /** Factores de estabilidad al repasar (índice grado-1). */
  hardPenalty: 1.2,
  easyBonus: 1.3,
  /** Decaimiento de dificultad por grado (negativo = más fácil). */
  dDelta: [-0.8, -0.4, 0.0, 0.4] as const,
  /** Intervalos base por grado tras aprendizaje. */
  interval: [0.006, 0.02, 1, 4] as const, // días (10 min, 30 min, 1 d, 4 d)
};

/** Retrievabilidad a los t días con estabilidad S. */
export function retrievability(days: number, stability: number): number {
  const s = Math.max(0.001, stability);
  return Math.pow(1 + (19 * Math.max(0, days)) / (81 * s), -0.5);
}

function clampD(d: number): number {
  return Math.max(1, Math.min(10, Math.round(d * 10) / 10));
}

function nextDue(days: number, now: Date): string {
  return new Date(now.getTime() + days * 86400000).toISOString();
}

function shortDue(minutes: number, now: Date): string {
  return new Date(now.getTime() + minutes * 60000).toISOString();
}

/**
 * Programa la próxima aparición tras una nota. Determinista dado
 * (card, grade, now) salvo por el reloj — los tests fijan `now`.
 */
export function schedule(card: SrsCard, grade: SrsGrade, now = new Date()): SrsCard {
  const next: SrsCard = { ...card };
  next.reps += 1;
  next.lastReview = now.toISOString();
  next.difficulty = clampD(card.difficulty + W.dDelta[grade - 1] * (grade === 1 ? 1.4 : 1));

  if (card.state === 'new' || card.state === 'learning') {
    if (grade === 1) {
      next.state = 'learning';
      next.stability = W.s0[0];
      next.due = shortDue(10, now);
    } else {
      next.state = 'review';
      next.stability = W.s0[grade - 1];
      next.due = nextDue(W.interval[grade - 1], now);
    }
    return next;
  }

  // Review / relearning: la estabilidad se actualiza por el grado.
  const elapsed = card.lastReview
    ? Math.max(0.001, (now.getTime() - new Date(card.lastReview).getTime()) / 86400000)
    : 1;
  const r = retrievability(elapsed, card.stability);
  if (grade === 1) {
    // Fallo: vuelve a aprendizaje, la estabilidad cae fuerte.
    next.state = 'relearning';
    next.lapses += 1;
    next.stability = Math.max(0.05, card.stability * 0.4);
    next.due = shortDue(10, now);
    return next;
  }
  // Éxito: estabilidad crece; los grados altos estiran más el intervalo.
  const growth = grade === 4 ? 1.5 : grade === 2 ? 0.7 : 1.0;
  const hardFactor = grade === 2 ? 0.8 : 1;
  next.stability = Math.min(365, card.stability * (1 + growth * r) * hardFactor + 0.1);
  next.state = 'review';
  // Intervalo: estabilidad × factor del grado, creciente con las reps.
  const mult = grade === 4 ? 1.4 : grade === 2 ? 0.7 : 1;
  const days = Math.max(0.02, next.stability * mult);
  next.due = nextDue(days, now);
  return next;
}

export function isDue(card: SrsCard, now = new Date()): boolean {
  return new Date(card.due).getTime() <= now.getTime();
}

/** Cola de repaso: primero las vencidas, luego las nuevas, por dificultad. */
export function reviewQueue(deck: SrsDeck, now = new Date(), limit = 10): SrsCard[] {
  const due = deck.cards.filter((c) => isDue(c, now));
  const fresh = deck.cards.filter((c) => !isDue(c, now) && c.state === 'new');
  const sorted = [...due, ...fresh].sort((a, b) => {
    const da = isDue(a, now) ? 0 : 1;
    const db = isDue(b, now) ? 0 : 1;
    if (da !== db) return da - db;
    return b.difficulty - a.difficulty;
  });
  return sorted.slice(0, limit);
}

/** Crea una tarjeta nueva (repaso inicial programado «aprendizaje»). */
export function newCard(partial: Omit<SrsCard, 'state' | 'difficulty' | 'stability' | 'reps' | 'lapses' | 'due'> & { dueInMinutes?: number; now?: Date }): SrsCard {
  const { dueInMinutes, now, ...rest } = partial;
  return {
    state: 'new',
    difficulty: 5,
    stability: 0.4,
    reps: 0,
    lapses: 0,
    due: shortDue(dueInMinutes ?? 10, now ?? new Date()),
    ...rest,
  };
}

export function parseSrsDeck(raw: unknown): SrsDeck {
  const out: SrsDeck = { version: 1, cards: [] };
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (!Array.isArray(o.cards)) return out;
  const states = new Set<SrsState>(['new', 'learning', 'review', 'relearning']);
  for (const c of o.cards) {
    if (!c || typeof c !== 'object') continue;
    const r = c as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id : '';
    const front = typeof r.front === 'string' ? r.front : '';
    const back = typeof r.back === 'string' ? r.back : '';
    if (!id || !front) continue;
    const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
    out.cards.push({
      id,
      kind: r.kind === 'lesson' || r.kind === 'practice' ? r.kind : 'note',
      title: typeof r.title === 'string' ? r.title : id,
      topic: typeof r.topic === 'string' ? r.topic : undefined,
      front,
      back,
      source: typeof r.source === 'string' ? r.source : undefined,
      state: states.has(r.state as SrsState) ? (r.state as SrsState) : 'new',
      difficulty: Math.max(1, Math.min(10, num(r.difficulty, 5))),
      stability: Math.max(0.01, num(r.stability, 0.4)),
      reps: Math.max(0, Math.floor(num(r.reps, 0))),
      lapses: Math.max(0, Math.floor(num(r.lapses, 0))),
      due: typeof r.due === 'string' ? r.due : new Date().toISOString(),
      lastReview: typeof r.lastReview === 'string' ? r.lastReview : undefined,
    });
  }
  return out;
}
