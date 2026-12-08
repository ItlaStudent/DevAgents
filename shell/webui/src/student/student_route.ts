/**
 * student_route — la ruta de la maqueta aprobada (pág. 4), reescrita el 23-nov
 * tras la prueba del usuario («se ve increíblemente distinta; ni siquiera se ve
 * el progreso»).
 *
 * - Un camino sinuoso que se dibuja hasta el paso actual, con el color de cada
 *   módulo, iconos propios (lección, práctica, laboratorio, repaso, punto de
 *   control), el paso actual latiendo y una etiqueta de módulo a la izquierda.
 * - A la derecha: «Repaso de hoy», la parada sobre la que está el ratón (o la
 *   actual) y «Por qué esta ruta».
 * - En la barra izquierda: el curso por módulos (k/n) y el PROGRESO.
 *
 * Todo es puro (HTML como texto) y se prueba sin DOM.
 */
import { escapeAttribute as attr, escapeText as esc } from '../design/html';
import type { ExamTopic, PlanStep, TopicMastery } from './student_exam';

export type RouteNodeKind = 'lesson' | 'practice' | 'lab' | 'review' | 'checkpoint';
export type RouteNodeState = 'done' | 'now' | 'open' | 'lock';

export interface RouteNode {
  kind: RouteNodeKind;
  title: string;
  sub: string;
  state: RouteNodeState;
  module: number;
  /** Lección: tema que abre. */
  topicId?: string;
  /** Lección: por qué está en la ruta (del examen). */
  reason?: string;
}

export interface RouteModule {
  index: number;
  name: string;
  color: string;
  done: number;
  total: number;
  state: 'done' | 'now' | 'open' | 'lock';
  status: string;
}

export interface RouteModel {
  modules: RouteModule[];
  nodes: RouteNode[];
  done: number;
  total: number;
  /** Índice en `nodes` de la parada actual (-1 si la ruta está hecha). */
  now: number;
}

/** Colores de módulo (maqueta: --m1..--m4), legibles en los dos temas. */
export const MODULE_COLORS = ['#c39a5f', '#6f9e62', '#6a8db3', '#b07a99'] as const;
/** Lecciones por módulo (la maqueta agrupa de tres en tres). */
const PER_MODULE = 3;

export interface RouteArgs {
  plan: PlanStep[];
  topics: ExamTopic[];
  mastery: TopicMastery[];
  completed: string[];
  dueReviews: number;
  title: string;
}

export function routeModel(args: RouteArgs): RouteModel {
  const done = new Set(args.completed);
  const groups: PlanStep[][] = [];
  for (let i = 0; i < args.plan.length; i += PER_MODULE) groups.push(args.plan.slice(i, i + PER_MODULE));
  const currentTopic = args.plan.find((p) => !done.has(p.topicId))?.topicId ?? null;
  // D3: con la ruta COMPLETA, las paradas que no son leccion (practica,
  // laboratorio, punto de control, repaso) se marcan hechas — antes quedaban
  // «open» para siempre aunque no quedara nada por hacer.
  const routeDone = args.plan.length > 0 && args.plan.every((p) => done.has(p.topicId));
  const modules: RouteModule[] = [];
  const nodes: RouteNode[] = [];
  let unlocked = true;
  groups.forEach((items, m) => {
    const moduleDone = items.filter((p) => done.has(p.topicId)).length;
    const hasNow = items.some((p) => p.topicId === currentTopic);
    const state: RouteModule['state'] = moduleDone === items.length ? 'done' : hasNow ? 'now' : unlocked ? 'open' : 'lock';
    modules.push({
      index: m,
      name: `${m + 1} · ${items[0].title}`,
      color: MODULE_COLORS[m % MODULE_COLORS.length],
      done: moduleDone,
      total: items.length,
      state,
      status: state === 'done' ? 'Completado' : state === 'now' ? `En curso · ${moduleDone} de ${items.length}` : state === 'lock' ? 'Bloqueado hasta el punto de control' : 'Disponible',
    });
    const open = unlocked;
    for (const p of items) {
      const st: RouteNodeState = done.has(p.topicId) ? 'done' : p.topicId === currentTopic ? 'now' : open ? 'open' : 'lock';
      nodes.push({
        kind: 'lesson', module: m, topicId: p.topicId, reason: p.reason, title: p.title, state: st,
        sub: st === 'done' ? 'Lección · hecha' : st === 'now' ? 'Lección por pasos · te toca' : 'Lección por pasos',
      });
    }
    nodes.push({ kind: 'practice', module: m, title: 'Práctica del módulo', sub: 'Práctica · ejercicios con revisión', state: routeDone ? 'done' : open ? 'open' : 'lock' });
    nodes.push({ kind: 'lab', module: m, title: 'Laboratorio', sub: 'Laboratorio · opcional', state: routeDone ? 'done' : open ? 'open' : 'lock' });
    const complete = moduleDone === items.length;
    nodes.push({
      kind: 'checkpoint', module: m, title: 'Punto de control',
      sub: complete ? 'Comprueba el módulo con la práctica' : 'Se abre al terminar el módulo',
      state: routeDone ? 'done' : complete ? 'open' : 'lock',
    });
    // El módulo siguiente se abre al pasar el punto de control de este.
    unlocked = unlocked && complete;
  });
  if (groups.length) {
    nodes.push({
      kind: 'review', module: groups.length - 1, title: 'Repaso espaciado',
      sub: args.dueReviews ? `Repaso · ${args.dueReviews} ${args.dueReviews === 1 ? 'ficha' : 'fichas'} hoy` : 'Repaso · vuelve antes de olvidar',
      state: routeDone ? 'done' : 'open',
    });
  }
  const total = args.plan.length;
  const doneCount = args.plan.filter((p) => done.has(p.topicId)).length;
  return { modules, nodes, done: doneCount, total, now: nodes.findIndex((n) => n.state === 'now') };
}

const ICON: Record<RouteNodeKind | 'check' | 'lock' | 'play', string> = {
  lesson: '<path d="M3 4h6a3 3 0 0 1 3 3v13a3 3 0 0 0-3-3H3zM21 4h-6a3 3 0 0 0-3 3v13a3 3 0 0 1 3-3h6z"/>',
  practice: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6"/>',
  lab: '<path d="M9 3h6m-5 0v7l-6 9a1 1 0 0 0 1 2h14a1 1 0 0 0 1-2l-6-9V3M7 15h10"/>',
  review: '<path d="M3 11a9 9 0 1 1 2.6 7.4M3 5v6h6m3-4v5l3 2"/>',
  checkpoint: '<path d="M5 22V3m0 2c5-5 9 5 15 0v10c-6 5-10-5-15 0"/>',
  check: '<path d="m5 12 5 5L20 7"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  play: '<path d="M8 5v14l11-7z"/>',
};

/** Acción de una parada: atributos que el panel ya sabe atender. */
function nodeAction(n: RouteNode): string {
  if (n.state === 'lock') return 'aria-disabled="true"';
  switch (n.kind) {
    case 'lesson': return `data-st-lesson="${attr(n.topicId ?? '')}"`;
    case 'practice':
    case 'checkpoint': return 'data-st-goto="practice"';
    case 'lab': return 'data-st-goto="lab"';
    case 'review': return 'data-st-goto="notes"';
  }
}

/**
 * Orden 10 (24-nov): «superar» una lección la añade a `completed` y deja la
 * siguiente como actual. Repasar una ya hecha NO la quita ni la reordena: el
 * avance no se pierde nunca.
 */
export function markLessonCompleted(progress: { completed: string[]; current: string | null }, topicId: string): { completed: string[]; current: string | null } {
  const completed = progress.completed.includes(topicId) ? [...progress.completed] : [...progress.completed, topicId];
  return { completed, current: null };
}

/** Ronda 4 (24-nov): tamaños fijos de la ruta, un 15 % menores que en la tercera ronda. */
export const ROUTE_GEOMETRY = { radius: 22, step: 66, top: 48, maxWidth: 720, minWidth: 300, narrow: 520 } as const;

/** Ancho aproximado de un texto en px (letra del sistema, sin medir el DOM). */
function textWidth(s: string, px: number): number {
  return s.length * px * 0.56;
}

/**
 * Camino de la ruta (SVG).
 * Ronda 4 (prueba del usuario del 24-nov, «se ve muy grande»): el SVG ya no se
 * estira con el panel (antes: viewBox fijo de 760 con width:100%, que en una
 * pantalla de 1920 px lo agrandaba casi al doble). Se dibuja con el ancho real
 * `width` (tope 720) y tamaños fijos; por debajo de 520 px las etiquetas van
 * debajo del nodo y la curva se estrecha. El rótulo de cada módulo va al lado
 * con más hueco libre a su altura; si no cabe en ninguno, centrado encima.
 * `advanceFrom` (orden 10): parada que era la actual antes de superar una
 * lección; el tramo hasta la nueva actual se dibuja animado (estilo Duolingo)
 * y la parada superada «salta». Sin él, lo recorrido se pinta quieto.
 */
export function routePathSvg(model: RouteModel, advanceFrom = -1, width: number = ROUTE_GEOMETRY.maxWidth): string {
  const G = ROUTE_GEOMETRY;
  const R = G.radius;
  const n = model.nodes.length;
  if (!n) return '';
  const W = Math.round(Math.max(G.minWidth, Math.min(G.maxWidth, Number.isFinite(width) ? width : G.maxWidth)));
  const narrow = W < G.narrow;
  const amp = narrow ? Math.max(0, Math.min(70, W / 2 - R - 12)) : Math.max(40, Math.min(170, W / 2 - 150));
  const STEP = narrow ? G.step + 22 : G.step;
  const xs = model.nodes.map((_, i) => W / 2 + Math.sin(i * 0.9) * amp);
  const ys0 = model.nodes.map((_, i) => G.top + i * STEP);
  const r = (v: number) => Math.round(v * 10) / 10;
  const title = (node: RouteNode) => (node.title.length > 34 ? node.title.slice(0, 33) + '…' : node.title);
  // Caja horizontal que ocupa cada parada con su etiqueta (para elegir el lado del rótulo).
  const boxes = model.nodes.map((node, i) => {
    const tw = Math.max(textWidth(title(node), 13), textWidth(node.sub, 11.5));
    const right = xs[i] <= W / 2;
    const x0 = narrow ? xs[i] - tw / 2 : right ? xs[i] + R + 10 : xs[i] - R - 10 - tw;
    return { y: ys0[i], x0: Math.min(x0, xs[i] - R), x1: Math.max(x0 + tw, xs[i] + R), tw };
  });
  // Rótulo de cada módulo: al lado con más hueco a su altura, acortando el texto si hace falta
  // (hasta 130 px); si no hay ese hueco, en una fila propia encima de la parada, sin pisar etiquetas.
  const banners = new Map<number, { side: 'left' | 'right' | 'top'; bw: number; name: string; status: string }>();
  const fit = (str: string, px: number, room: number) => (textWidth(str, px) <= room ? str : str.slice(0, Math.max(4, Math.floor(room / (px * 0.56)) - 1)) + '…');
  model.nodes.forEach((node, i) => {
    if (i > 0 && model.nodes[i - 1].module === node.module) return;
    const mod = model.modules[node.module];
    const want = Math.ceil(Math.max(textWidth(mod.name, 13), textWidth(mod.status, 11)) + 26);
    const near = boxes.filter((b) => Math.abs(b.y - ys0[i]) < STEP * 1.6);
    const leftFree = Math.min(...near.map((b) => b.x0));
    const rightFree = W - Math.max(...near.map((b) => b.x1));
    const free = Math.max(leftFree, rightFree);
    const side = !narrow && free >= 130 ? (rightFree > leftFree ? 'right' : 'left') : 'top';
    const bw = side === 'top' ? Math.min(want, W - 8) : Math.min(want, Math.floor(free - 12));
    banners.set(i, { side, bw, name: fit(mod.name, 13, bw - 26), status: fit(mod.status, 11, bw - 26) });
  });
  const BAN_ROW = 50;
  let shift = banners.get(0)?.side === 'top' ? BAN_ROW : 0;
  const ys = ys0.map((y, i) => {
    if (i > 0 && banners.get(i)?.side === 'top') shift += BAN_ROW;
    return y + shift;
  });
  const seg = (i: number) => (i ? ` S ${r(xs[i] - 50 * Math.cos(i * 0.9))} ${r((ys[i - 1] + ys[i]) / 2)}, ${r(xs[i])} ${r(ys[i])}` : `M ${r(xs[0])} ${r(ys[0])}`);
  const full = model.nodes.map((_, i) => seg(i)).join('');
  // Lo recorrido: hasta la parada actual o, con la ruta hecha, entera.
  const upto = model.now >= 0 ? model.now : model.nodes.every((x) => x.state === 'done' || x.kind !== 'lesson') ? n - 1 : -1;
  // Con avance, lo de antes queda quieto y solo se anima el tramo nuevo.
  const from = advanceFrom >= 0 && advanceFrom < upto ? advanceFrom : -1;
  const staticUpto = from >= 0 ? from : upto;
  const walked = staticUpto > 0 ? model.nodes.slice(0, staticUpto + 1).map((_, i) => seg(i)).join('') : '';
  const advance = from >= 0
    ? `M ${r(xs[from])} ${r(ys[from])}` + model.nodes.slice(from + 1, upto + 1).map((_, k) => seg(from + 1 + k)).join('')
    : '';
  const H = ys[n - 1] + STEP + 10;
  const parts: string[] = [];
  model.nodes.forEach((node, i) => {
    const mod = model.modules[node.module];
    const ban = banners.get(i);
    if (ban) {
      const bh = 40;
      const bx = ban.side === 'right' ? W - ban.bw - 8 : ban.side === 'left' ? 8 : Math.max(4, (W - ban.bw) / 2);
      const by = ban.side === 'top' ? ys[i] - R - 8 - bh : ys[i] - bh / 2;
      parts.push(`<g class="stv-rbanner${mod.state === 'lock' ? ' is-lock' : ''}" data-stv-side="${ban.side}"><rect x="${r(bx)}" y="${r(by)}" width="${ban.bw}" height="${bh}" rx="9" fill="${mod.color}"/>
        <text x="${r(bx + 12)}" y="${r(by + 17)}" class="stv-rbanner-t">${esc(ban.name)}</text>
        <text x="${r(bx + 12)}" y="${r(by + 32)}" class="stv-rbanner-s">${esc(ban.status)}</text></g>`);
    }
    const right = xs[i] <= W / 2;
    const tw = boxes[i].tw;
    const lx = narrow ? Math.min(Math.max(0, 6 + tw / 2 - xs[i]), W - 6 - tw / 2 - xs[i]) : right ? R + 10 : -(R + 10);
    const ly1 = narrow ? R + 16 : -2;
    const ly2 = narrow ? R + 31 : 14;
    const anchor = narrow ? 'middle' : right ? 'start' : 'end';
    const icon = node.state === 'lock' ? ICON.lock : node.state === 'done' ? ICON.check : node.state === 'now' && node.kind === 'lesson' ? ICON.play : ICON[node.kind];
    const fill = node.state === 'done' ? mod.color : 'var(--st-surface)';
    const label = `${node.title}. ${node.sub}${node.state === 'lock' ? '. Bloqueado' : ''}`;
    parts.push(`<g class="stv-rnode is-${node.state}${from >= 0 && i === from ? ' is-just-done' : ''}" data-stv-node="${i}" data-stv-kind="${node.kind}" transform="translate(${r(xs[i])},${ys[i]})"
        role="button" tabindex="${node.state === 'lock' ? '-1' : '0'}" aria-label="${attr(label)}" ${nodeAction(node)}${node.state === 'now' ? ' aria-current="step"' : ''}>
      ${node.state === 'now' ? `<circle r="${R + 4}" class="stv-rhalo"/>` : ''}
      <circle r="${R}" class="stv-rring" style="fill:${fill}"/>
      <svg x="-9" y="-9" width="18" height="18" viewBox="0 0 24 24" class="stv-rico" aria-hidden="true">${icon}</svg>
      <text x="${r(lx)}" y="${ly1}" text-anchor="${anchor}" class="stv-rlabel">${esc(title(node))}</text>
      <text x="${r(lx)}" y="${ly2}" text-anchor="${anchor}" class="stv-rsub">${esc(node.sub)}</text>
    </g>`);
  });
  return `<svg class="stv-rsvg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" data-stv-w="${W}" role="group" aria-label="Ruta de estudio">
    <path d="${full}" class="stv-rpath"/>
    ${walked ? `<path d="${walked}" class="stv-rpath is-walked" pathLength="1"/>` : ''}
    ${advance ? `<path d="${advance}" class="stv-rpath is-advance" pathLength="1" data-stv-advance="${from}"/>` : ''}
    ${parts.join('')}
  </svg>`;
}

/** Tarjeta de la parada (la actual o la que está bajo el ratón). */
export function routeInfoHtml(node: RouteNode | undefined): string {
  if (!node) return '<h3>Ruta completada</h3><p class="stv-muted">Has hecho todas las lecciones. El repaso espaciado sigue en Apuntes.</p>';
  const action = node.state === 'lock'
    ? '<button type="button" class="btn" disabled>Bloqueado</button>'
    : `<button type="button" class="btn btn--primary" ${nodeAction(node)}>${node.kind === 'lesson' ? (node.state === 'done' ? 'Repasar la lección' : 'Abrir') : 'Abrir'}</button>`;
  return `<h3>${esc(node.title)}</h3><div class="stv-muted">${esc(node.sub)}</div>
    ${node.reason ? `<p style="margin:8px 0 0;font-size:12.5px">${esc(node.reason)}</p>` : ''}
    <div style="margin-top:10px">${action}</div>`;
}

/** Página 4 entera (sin la barra izquierda, que va aparte). `advanceFrom`: ver routePathSvg. */
export function routeHtml(args: RouteArgs, advanceFrom = -1, width?: number): string {
  const model = routeModel(args);
  const labels = new Map(args.mastery.map((m) => [m.topicId, m.label]));
  const planned = new Set(args.plan.map((p) => p.topicId));
  const known = args.topics.filter((t) => labels.get(t.id) === 'sabes' && !planned.has(t.id));
  const current = model.now >= 0 ? model.nodes[model.now] : undefined;
  const why = args.plan.length
    ? `${known.length ? `El examen dijo que dominas ${esc(known.map((t) => t.title).join(', '))}; ` : ''}la ruta empieza por «${esc(args.plan[0].title)}» porque ${esc(args.plan[0].reason.charAt(0).toLowerCase() + args.plan[0].reason.slice(1))}`
    : 'El examen no dejó lecciones pendientes.';
  return `<div class="stv-rpage">
    <div class="stv-rmain" data-stv-rmain>${model.nodes.length ? routePathSvg(model, advanceFrom, width) : '<p class="stv-card">Tu ruta no tiene lecciones pendientes.</p>'}</div>
    <aside class="stv-raside">
      <section class="stv-card stv-rreview"><h3><svg viewBox="0 0 24 24" class="stv-rico-inline" aria-hidden="true">${ICON.review}</svg>Repaso de hoy</h3>
        <div class="stv-muted">${args.dueReviews ? `${esc(args.dueReviews)} ${args.dueReviews === 1 ? 'ficha pendiente' : 'fichas pendientes'}` : 'Nada que repasar hoy'}</div>
        <div class="stv-muted" style="font-size:11.5px;margin:6px 0 10px">Repaso espaciado: vuelve justo antes de que se te olvide.</div>
        <button type="button" class="btn${args.dueReviews ? ' btn--primary' : ''}" data-st-goto="notes">${args.dueReviews ? 'Hacer repaso' : 'Abrir Apuntes'}</button></section>
      <section class="stv-card" data-stv-rinfo>${routeInfoHtml(current)}</section>
      <section class="stv-card"><h3>Por qué esta ruta</h3><div class="stv-muted" style="font-size:12.5px">${why}</div>
        ${args.plan.length > 1 ? `<details style="margin-top:8px"><summary>El motivo de cada lección</summary><ol>${args.plan.map((p) => `<li><b>${esc(p.title)}</b> · ${esc(p.reason)}</li>`).join('')}</ol></details>` : ''}
        <button type="button" class="btn" data-st="exam-restart" style="margin-top:10px">Repetir el examen</button></section>
    </aside>
  </div>`;
}

/** Barra izquierda de la ruta: el curso por módulos y el PROGRESO. */
/**
 * Barra izquierda del curso. Ronda 4 (maqueta del 24-nov): bajo cada módulo,
 * sus lecciones (hecha, la que toca, abierta o bloqueada); `current` marca la
 * lección abierta en Aprender. Las no bloqueadas se abren desde aquí.
 */
export function courseSideHtml(args: RouteArgs, extra: { streak: number | null; current?: string | null }): string {
  const model = routeModel(args);
  const pct = model.total ? Math.round((100 * model.done) / model.total) : 100;
  const lessonIcon = (st: RouteNodeState) => `<svg viewBox="0 0 24 24" class="stv-rico-inline st-les-ico" aria-hidden="true">${st === 'lock' ? ICON.lock : st === 'done' ? ICON.check : st === 'now' ? ICON.play : ICON.lesson}</svg>`;
  const rows = model.modules
    .map((m) => {
      const lessons = model.nodes
        .filter((x) => x.kind === 'lesson' && x.module === m.index)
        .map((x) => {
          const on = extra.current ? x.topicId === extra.current : x.state === 'now';
          const action = x.state === 'lock' ? 'aria-disabled="true" tabindex="-1"' : `data-st-lesson="${attr(x.topicId ?? '')}"`;
          return `<button type="button" class="st-row st-les is-${x.state}${on ? ' is-current' : ''}" ${action}${on ? ' aria-current="step"' : ''} title="${attr(x.title)}">${lessonIcon(x.state)}<span class="st-row-title">${esc(x.title)}</span></button>`;
        })
        .join('');
      return `<div class="st-row${m.state === 'now' ? ' is-active' : ''}${m.state === 'lock' ? ' is-lock' : ''}" title="${attr(m.status)}">
      <span class="st-dot" style="background:${m.color}"></span><span class="st-row-title">${esc(m.name)}</span><span class="st-row-n">${m.done}/${m.total}</span></div>${lessons}`;
    })
    .join('');
  return `<div class="st-list">${rows || '<p class="st-hint" style="padding:0 8px">Sin módulos todavía.</p>'}</div>
    <div class="st-progress" aria-label="Progreso del curso">
      <div class="st-progress-k">PROGRESO</div>
      <div class="st-progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>
      <div class="st-progress-n"><span>${model.done} / ${model.total} lecciones</span><span class="st-muted">${extra.streak ? `racha ${extra.streak}` : `${pct} %`}</span></div>
    </div>`;
}

export const ROUTE_CSS = `
.stv-rpage { display:grid; grid-template-columns:minmax(0,1fr) 320px; gap:16px; align-items:start }
html[data-bp~='1100'] .stv-rpage { grid-template-columns:minmax(0,1fr) 260px }
html[data-bp~='1024'] .stv-rpage, html[data-bp~='860'] .stv-rpage { grid-template-columns:minmax(0,1fr) }
.stv-raside { display:flex; flex-direction:column; gap:12px }
.stv-raside h3 { display:flex; gap:8px; align-items:center; margin:0 0 4px; font-size:14px }
.stv-rreview { border-color:var(--st-warn) }
.stv-rico-inline { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round }
.stv-rmain { min-width:0; overflow-x:hidden }
.stv-rsvg { display:block; margin:0 auto; flex:none }
.stv-rlabel, .stv-rsub { paint-order:stroke; stroke:var(--st-bg); stroke-width:4px; stroke-linejoin:round }
.stv-rpath { fill:none; stroke:var(--st-line); stroke-width:6; stroke-linecap:round }
.stv-rpath.is-walked { stroke:var(--st-warn) }
.stv-rpath.is-advance { stroke:var(--st-warn); stroke-dasharray:1; stroke-dashoffset:1; animation:stv-rdraw 1.2s .25s ease-out forwards }
@keyframes stv-rdraw { to { stroke-dashoffset:0 } }
.stv-rnode.is-just-done .stv-rring { transform-box:fill-box; transform-origin:center; animation:stv-rpop .6s ease-out }
@keyframes stv-rpop { 0% { transform:scale(.6) } 60% { transform:scale(1.18) } 100% { transform:scale(1) } }
.stv-rbanner rect { opacity:1 }
.stv-rbanner.is-lock rect { opacity:.55 }
.stv-rbanner-t { fill:#fff; font-weight:700; font-size:12.5px }
.stv-rbanner-s { fill:#fff; font-size:11px; opacity:.92 }
.stv-rnode { cursor:pointer; outline:none }
.stv-rnode.is-lock { cursor:default; opacity:.55 }
.stv-rring { stroke:var(--st-line); stroke-width:2 }
.stv-rnode.is-done .stv-rring { stroke-width:0 }
.stv-rnode.is-now .stv-rring { stroke:var(--st-warn); stroke-width:2.5 }
.stv-rnode:hover .stv-rring, .stv-rnode:focus-visible .stv-rring { stroke:var(--st-ink); stroke-width:2.5 }
.stv-rico { fill:none; stroke:var(--st-ink); stroke-width:1.9; stroke-linecap:round; stroke-linejoin:round }
.stv-rnode.is-done .stv-rico { stroke:#fff }
.stv-rnode.is-now .stv-rico path { fill:var(--st-ink) }
.stv-rhalo { fill:none; stroke:var(--st-warn); stroke-width:2; opacity:.8; transform-box:fill-box; transform-origin:center; animation:stv-rhalo 1.8s ease-out infinite }
@keyframes stv-rhalo { 0% { transform:scale(1); opacity:.85 } 100% { transform:scale(1.55); opacity:0 } }
.stv-rlabel { fill:var(--st-ink); font-weight:600; font-size:13px }
.stv-rsub { fill:var(--st-muted); font-size:11.5px }
@media (prefers-reduced-motion: reduce) { .stv-rhalo, .stv-rpath.is-advance, .stv-rnode.is-just-done .stv-rring { animation:none } .stv-rpath.is-advance { stroke-dashoffset:0 } }
`;
