/**
 * student_empresa — F8 (D12, maqueta 9): Empresa Tech.
 *
 * El mapa del sistema sale del CÓDIGO (paquetes por carpeta, imports
 * reales, rutas HTTP declaradas), no de una descripción. Los flujos son
 * cadenas de imports/rutas reales; el «por qué» sale de comentarios del
 * código y de docs/ADR del estudio, cada afirmación con su fuente
 * (archivo:línea) o «sin fuente»; si dos fuentes distintas hablan de la
 * misma pieza, se muestran las dos (choque visible, no se esconde).
 *
 * Todo es determinista y se prueba sin DOM.
 */

export interface StudyFile {
  path: string; // relativo a la carpeta del estudio
  title: string;
  content: string;
}

export interface EmpresaNode {
  id: string;
  label: string;
  kind: 'package' | 'entry' | 'route' | 'doc';
  file: string;
  /** Imports salientes a otros nodos (ids). */
  imports: string[];
}

export interface EmpresaEdge {
  from: string;
  to: string;
  kind: 'import' | 'route';
}

export interface WhySource {
  file: string;
  line?: number;
  text: string;
}

export interface WhyPanel {
  nodeId: string;
  title: string;
  summary: string;
  /** Afirmaciones con fuente; cada una es file:line + texto. */
  claims: WhySource[];
  /** Cuando dos fuentes distintas describen la pieza: se muestran ambas. */
  conflict: boolean;
  hasSource: boolean;
}

export interface EmpresaFlow {
  id: string;
  title: string;
  /** Pasos ordenados: cada uno ilumina un nodo del mapa. */
  steps: Array<{ nodeId: string; text: string }>;
}

export interface EmpresaGuide {
  role: string;
  label: string;
  /** Flujos recomendados para el rol, en orden. */
  flowIds: string[];
}

export interface EmpresaSystem {
  nodes: EmpresaNode[];
  edges: EmpresaEdge[];
  flows: EmpresaFlow[];
  whys: Record<string, WhyPanel>;
  guides: EmpresaGuide[];
  stats: { files: number; packages: number; routes: number };
}

const CODE_EXT = /\.(go|py|js|jsx|ts|tsx|vue|rs|java|c|cpp|h|hpp|cs|rb|php|zig)$/i;
const DOC_EXT = /\.(md|txt|adoc)$/i;
// Recorrido real 23-nov: `.atl/skill-registry.md` (registro de herramientas,
// con la ruta de otra persona) salía como «por qué» de un paquete. Las
// carpetas ocultas (.atl, .agents, .vscode, .github, .student*…) son
// herramientas, no el sistema.
const SKIP_DIR = /(^|[\\/])(node_modules|dist|build|vendor|__pycache__|\.[^\\/]+)([\\/]|$)/i;

/**
 * Qué archivos leer de un proyecto para Empresa Tech. Recorrido real 23-nov:
 * con el escaneo genérico (orden alfabético, 60 archivos) entraban las
 * maquetas HTML y las carpetas de arriba y quedaban fuera internal/ y sus
 * ~100 archivos Go: el mapa salía con 3 paquetes y 0 rutas. Primero el
 * código (todo, hasta maxCode), después la documentación que explica
 * decisiones (README, docs/, ADR), hasta maxDocs.
 */
export function pickEmpresaFiles(rels: string[], maxCode = 160, maxDocs = 16): string[] {
  const ok = rels.filter((r) => !SKIP_DIR.test(r));
  const code = ok.filter((r) => CODE_EXT.test(r));
  const docRank = (r: string): number => {
    const b = baseName(r).toLowerCase();
    if (/^readme/.test(b)) return 0;
    if (/(^|\/)(adr|decisions?)(\/|-|_)/i.test(r) || /^adr/.test(b)) return 1;
    if (/(^|\/)docs?\//i.test(r)) return 2;
    return 3;
  };
  const docs = ok
    .filter((r) => DOC_EXT.test(r) && docRank(r) < 3)
    .sort((a, b) => docRank(a) - docRank(b) || a.localeCompare(b));
  return [...code.slice(0, maxCode), ...docs.slice(0, maxDocs)];
}

function dirOf(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i < 0 ? '.' : path.slice(0, i).replace(/\\/g, '/');
}

function baseName(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i < 0 ? path : path.slice(i + 1);
}

/** Extrae imports según lenguaje: rutas relativas y paquetes. */
function extractImports(content: string, selfDir: string): string[] {
  const out = new Set<string>();
  const push = (raw: string) => {
    let p = raw.trim().replace(/^['"]|['"]$/g, '');
    if (!p || p.startsWith('node:') || /^(fs|path|os|http|https|crypto|util|react|vue|express|std|fmt)$/.test(p)) return;
    // Ruta relativa → candidato a directorio del estudio: la ruta resuelta
    // puede ser un paquete (../store → internal/store) o un archivo dentro
    // de uno (./router → web/src). Se añaden ambos; el resolvedor decide.
    if (p.startsWith('.')) {
      const parts = `${selfDir}/${p}`.split('/');
      const stack: string[] = [];
      for (const part of parts) {
        if (part === '..') stack.pop();
        else if (part && part !== '.') stack.push(part);
      }
      const resolved = stack.join('/');
      if (resolved) out.add(resolved);
      const d = resolved.includes('/') ? resolved.slice(0, resolved.lastIndexOf('/')) : '.';
      if (d && d !== resolved) out.add(d);
      return;
    }
    // Se conserva la ruta completa: la resolución por sufijo la casa con
    // el directorio del paquete (módulos Go, rutas npm, etc.).
    if (p.length > 1) out.add(p);
  };
  // Go: import "..." y bloques import ( ... ).
  for (const m of content.matchAll(/import\s*\(([^)]*)\)/gs)) {
    for (const q of m[1].matchAll(/"([^"]+)"/g)) push(q[1]);
  }
  for (const m of content.matchAll(/import\s+(?:[\w.]+\s+)?"([^"]+)"/g)) push(m[1]);
  // Python: from x import / import x
  for (const m of content.matchAll(/^\s*(?:from|import)\s+([\w.]+)/gm)) push(m[1]);
  // JS/TS/Vue: import ... from '...' / require('...')
  for (const m of content.matchAll(/(?:from|require\()\s*['"]([^'"]+)['"]/g)) push(m[1]);
  return [...out];
}

/** Rutas HTTP declaradas: patrones comunes por lenguaje. */
function extractRoutes(content: string): string[] {
  const routes = new Set<string>();
  const patterns = [
    /(?:HandleFunc|Handle|GET|POST|PUT|DELETE|PATCH)\s*\(\s*"([^"]+)"/g,
    /(?:app|router|mux|r)\.(?:get|post|put|delete|patch|handle|route)\s*\(\s*['"`]([^'"`]+)['"`]/g,
    /@(?:app|router|bp|api)\.(?:route|get|post|put|delete)\s*\(\s*['"]([^'"]+)['"]/g,
    /(?:@app\.route|@router\.(?:get|post|put|delete))\s*\(\s*['"]([^'"]+)['"]/g,
  ];
  for (const re of patterns) {
    for (const m of content.matchAll(re)) {
      if (!m[1]) continue;
      // Go 1.22+: «GET /api/x» — el método va dentro de la cadena.
      const path = m[1].replace(/^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\s+/i, '');
      if (path.startsWith('/')) routes.add(path);
    }
  }
  return [...routes];
}

/**
 * Bloques de comentario (líneas seguidas de //, # o *) de las primeras
 * maxLines líneas, unidos en un párrafo y citados en su primera línea.
 */
export function commentParagraphs(content: string, maxLines = 80): Array<{ line: number; text: string }> {
  const out: Array<{ line: number; text: string }> = [];
  let cur: { line: number; parts: string[] } | null = null;
  const flush = (): void => {
    if (!cur) return;
    const text = cur.parts.join(' ').replace(/\s+/g, ' ').trim();
    if (text.length >= 15 && !/^(TODO|FIXME|eslint|@ts-|import|from|package|Copyright|License|go:build|nolint)/i.test(text)) {
      out.push({ line: cur.line, text: text.length > 320 ? text.slice(0, 317) + '…' : text });
    }
    cur = null;
  };
  content.split('\n').slice(0, maxLines).forEach((raw, i) => {
    const m = raw.trim().match(/^(?:\/\/+|#(?!!)|\/\*+|\*(?!\/))\s?(.*?)(?:\*+\/)?$/);
    if (m && m[1].trim()) {
      if (!cur) cur = { line: i + 1, parts: [] };
      cur.parts.push(m[1].trim());
    } else {
      flush();
    }
  });
  flush();
  return out;
}

/** Docs del estudio (md/txt) que mencionan un término. */
function docClaims(files: StudyFile[], term: string): WhySource[] {
  const out: WhySource[] = [];
  const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  for (const f of files) {
    if (!DOC_EXT.test(f.path) || SKIP_DIR.test(f.path)) continue;
    const lines = f.content.split('\n');
    for (let i = 0; i < Math.min(lines.length, 200); i++) {
      if (re.test(lines[i]) && lines[i].trim().length > 20) {
        // Filas de tabla Markdown («| Chat IA | RAG… |»): sin las barras.
        const clean = lines[i].trim().replace(/^\|\s*|\s*\|$/g, '').replace(/\s*\|\s*/g, ' — ');
        out.push({ file: f.path, line: i + 1, text: clean.slice(0, 200) });
        if (out.length >= 3) return out;
      }
    }
  }
  return out;
}

/**
 * Construye el sistema Empresa Tech a partir de los archivos reales.
 * Determinista: mismo input → mismo mapa.
 */
export function buildEmpresaSystem(files: StudyFile[]): EmpresaSystem {
  const codeFiles = files.filter((f) => CODE_EXT.test(f.path) && !SKIP_DIR.test(f.path));
  const nodes = new Map<string, EmpresaNode>();
  const edges: EmpresaEdge[] = [];
  const edgeSet = new Set<string>();

  const addNode = (id: string, label: string, kind: EmpresaNode['kind'], file: string): EmpresaNode => {
    let n = nodes.get(id);
    if (!n) {
      n = { id, label, kind, file, imports: [] };
      nodes.set(id, n);
    }
    return n;
  };

  // 1) Paquetes = directorios con código; entry = main/index.
  const dirs = new Set<string>();
  for (const f of codeFiles) dirs.add(dirOf(f.path));
  for (const d of dirs) {
    const label = d === '.' ? baseName(files[0]?.path ?? 'root') : d.split('/').pop() ?? d;
    addNode(`pkg:${d}`, label, 'package', '');
  }
  for (const f of codeFiles) {
    const base = baseName(f.path).replace(/\.[^.]+$/, '');
    // Recorrido real 23-nov (AiView): cada `index.ts` de componentes y el
    // `server.go` de httpapi salían como «punto de entrada». Entrada = `main`,
    // o `index`/`app`/`server` en la raíz o directamente en `src/`.
    const parent = dirOf(f.path).split('/').pop() ?? '.';
    if (/^main$/i.test(base) || (/^(index|app|server)$/i.test(base) && (parent === '.' || parent === 'src'))) {
      addNode(`entry:${f.path}`, base, 'entry', f.path);
    }
  }

  // 2) Imports → aristas package→package / entry→package.
  for (const f of codeFiles) {
    const selfDir = dirOf(f.path);
    const fromId = `pkg:${selfDir}`;
    for (const imp of extractImports(f.content, selfDir)) {
      // Resolver destino: dir relativo dentro del estudio o paquete por nombre.
      let target = '';
      if (imp.includes('/')) {
        if (dirs.has(imp)) target = `pkg:${imp}`;
        else {
          const guess = imp.endsWith('/') ? imp.slice(0, -1) : imp;
          if (dirs.has(guess)) target = `pkg:${guess}`;
          else if (dirs.has(dirOf(guess))) target = `pkg:${dirOf(guess)}`;
        }
      }
      if (!target) {
        // Coincidencia por nombre de paquete o por sufijo de ruta de módulo
        // (p. ej. «github.com/x/app/internal/api» contiene «internal/api»).
        const hit = [...dirs].find(
          (d) =>
            d === imp ||
            d.endsWith(`/${imp}`) ||
            d.split('/').pop() === imp ||
            (d.includes('/') && imp.endsWith(`/${d}`)),
        );
        if (hit) target = `pkg:${hit}`;
      }
      if (target && target !== fromId) {
        const key = `${fromId}->${target}`;
        if (!edgeSet.has(key)) {
          edgeSet.add(key);
          edges.push({ from: fromId, to: target, kind: 'import' });
        }
        // Recorrido real 23-nov: sin esto el flujo de arranque repetía «Compone con domain».
        const owner = nodes.get(fromId);
        if (owner && !owner.imports.includes(target)) owner.imports.push(target);
      }
    }
  }

  // 3) Rutas HTTP → nodos route colgando de su paquete.
  let routeCount = 0;
  for (const f of codeFiles) {
    const routes = extractRoutes(f.content);
    if (routes.length === 0) continue;
    const pkgId = `pkg:${dirOf(f.path)}`;
    for (const r of routes.slice(0, 12)) {
      const id = `route:${f.path}#${r}`;
      addNode(id, `${r}`, 'route', f.path);
      const key = `${pkgId}->${id}`;
      if (!edgeSet.has(key)) {
        edgeSet.add(key);
        edges.push({ from: pkgId, to: id, kind: 'route' });
      }
      routeCount++;
    }
  }

  // 4) «Por qué» por nodo package/entry: comentarios del código + docs.
  const whys: Record<string, WhyPanel> = {};
  const claimNodes = [...nodes.values()].filter((n) => n.kind === 'package' || n.kind === 'entry');
  for (const n of claimNodes.slice(0, 40)) {
    const term = n.label;
    const claims: WhySource[] = [];
    // Comentarios del archivo representativo del paquete.
    const rep = codeFiles.find((f) => dirOf(f.path) === n.id.slice(4) || f.path === n.file);
    // Recorrido real 23-nov: un comentario de varias líneas salía partido en
    // dos «por qué» y, además, repetido sin número de línea. Ahora cada
    // bloque de comentario es UNA afirmación, citada en su primera línea.
    const seen = (t: string) => claims.some((c) => c.text === t || c.text.startsWith(t) || t.startsWith(c.text));
    if (rep) {
      for (const para of commentParagraphs(rep.content, 80)) {
        if (claims.length >= 3) break;
        if (!seen(para.text)) claims.push({ file: rep.path, line: para.line, text: para.text });
      }
    }
    for (const d of docClaims(files, term)) {
      if (claims.length >= 5) break;
      if (!seen(d.text)) claims.push(d);
    }
    // Choque honesto: tensiones solo cuando fuentes de tipo distinto
    // (doc vs código, o dos docs) describen la pieza; dos comentarios
    // distintos del mismo código no son un conflicto.
    const docClaimsHere = claims.filter((c) => /\.(md|txt|adoc)$/i.test(c.file));
    const codeClaimsHere = claims.filter((c) => /\.(go|py|js|jsx|ts|tsx|vue|rs|java|c|cpp|h|hpp|cs|rb|php|zig)$/i.test(c.file));
    const conflict =
      (docClaimsHere.length > 0 && codeClaimsHere.length > 0) ||
      new Set(docClaimsHere.map((c) => c.file)).size > 1;
    whys[n.id] = {
      nodeId: n.id,
      title: n.label,
      summary: n.kind === 'route' ? `Ruta HTTP declarada en ${n.file}` : `${n.kind === 'entry' ? 'Punto de entrada' : 'Paquete'} · ${n.file || 'varios archivos'}`,
      claims: claims.slice(0, 5),
      conflict,
      hasSource: claims.length > 0,
    };
  }

  // 5) Flujos: cadenas reales entry→imports y package→routes.
  const flows: EmpresaFlow[] = [];
  const entryNodes = [...nodes.values()].filter((n) => n.kind === 'entry');
  const routeNodes = [...nodes.values()].filter((n) => n.kind === 'route');
  // Flujo de arranque: cada entry + sus imports directos.
  for (const e of entryNodes.slice(0, 2)) {
    const pkg = nodes.get(`pkg:${dirOf(e.file)}`);
    const steps = [
      { nodeId: e.id, text: `Arranca por ${e.label} (${e.file})` },
      ...(pkg?.imports ?? []).slice(0, 4).map((t) => ({
        nodeId: t,
        text: `Compone con ${nodes.get(t)?.label ?? t}`,
      })),
    ];
    if (steps.length > 1) flows.push({ id: `boot-${flows.length}`, title: 'Arranque y composición', steps });
  }
  // Flujo de petición: paquete con más rutas → sus rutas.
  const pkgRoutes = new Map<string, EmpresaNode[]>();
  for (const r of routeNodes) {
    const pkgId = edges.find((e) => e.to === r.id && e.kind === 'route')?.from ?? '';
    if (!pkgId) continue;
    const arr = pkgRoutes.get(pkgId) ?? [];
    arr.push(r);
    pkgRoutes.set(pkgId, arr);
  }
  const topPkg = [...pkgRoutes.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  if (topPkg) {
    const [pkgId, rs] = topPkg;
    flows.push({
      id: 'request',
      title: 'Pedir datos (rutas HTTP)',
      steps: [
        { nodeId: pkgId, text: `Entra por ${nodes.get(pkgId)?.label ?? pkgId}` },
        ...rs.slice(0, 5).map((r) => ({ nodeId: r.id, text: `Atiende ${r.label} (${r.file})` })),
      ],
    });
  }
  // Flujo de navegación de imports: el paquete más conectado.
  const connectivity = new Map<string, number>();
  for (const e of edges) {
    connectivity.set(e.from, (connectivity.get(e.from) ?? 0) + 1);
    connectivity.set(e.to, (connectivity.get(e.to) ?? 0) + 1);
  }
  const hub = [...connectivity.entries()].sort((a, b) => b[1] - a[1])[0];
  if (hub && hub[1] >= 2) {
    const n = nodes.get(hub[0]);
    if (n) {
      flows.push({
        id: 'imports',
        title: 'Cómo se conectan los paquetes',
        steps: [
          { nodeId: n.id, text: `${n.label} es el paquete más conectado (${hub[1]} aristas)` },
          ...edges.filter((e) => e.from === n.id || e.to === n.id).slice(0, 4).map((e) => ({
            nodeId: e.from === n.id ? e.to : e.from,
            text: `${e.from === n.id ? 'Depende de' : 'Lo usa'} ${nodes.get(e.from === n.id ? e.to : e.from)?.label ?? ''}`,
          })),
        ],
      });
    }
  }

  // 6) Guías por rol (maqueta): programador nuevo, líder técnico, QA, cumplimiento.
  const uniq = (ids: string[]): string[] => [...new Set(ids)];
  const flowIds = flows.map((f) => f.id);
  const bootIds = flowIds.filter((id) => id.startsWith('boot'));
  const guides: EmpresaGuide[] = [
    { role: 'dev', label: 'Programador nuevo', flowIds: uniq([...bootIds.slice(0, 1), ...flowIds.filter((id) => !id.startsWith('boot')).slice(0, 2)]) },
    { role: 'lead', label: 'Líder técnico', flowIds: uniq([...flowIds.filter((id) => !id.startsWith('boot')), ...bootIds.slice(-1)]) },
    { role: 'qa', label: 'QA', flowIds: uniq(flowIds.filter((id) => id === 'request' || id === 'imports')) },
    { role: 'compliance', label: 'Cumplimiento', flowIds: uniq(flowIds.slice(0, 2)) },
  ];

  return {
    nodes: [...nodes.values()],
    edges,
    flows,
    whys,
    guides,
    stats: { files: codeFiles.length, packages: dirs.size, routes: routeCount },
  };
}

/** Capas del mapa (maqueta pág. 9): bandas horizontales de arriba abajo. */
export const EMPRESA_BANDS = ['ENTRADA', 'PRESENTACIÓN · rutas y handlers', 'APLICACIÓN · servicios', 'DOMINIO', 'INFRAESTRUCTURA · datos y externos', 'OTROS'] as const;

/** Banda de un nodo por su tipo y su ruta (heurística de arquitectura por capas). */
export function empresaBand(n: EmpresaNode): number {
  if (n.kind === 'entry') return 0;
  const p = n.id.replace(/^pkg:/, '').toLowerCase();
  if (/(^|\/)(cmd|main)(\/|$)/.test(p)) return 0;
  if (/(present|http|handler|controller|route|(^|\/)(api|web|ui|frontend|views?|components?|pages?)(\/|$))/.test(p)) return 1;
  if (/(^|\/)(application|app|services?|usecases?|use_cases?)(\/|$)/.test(p)) return 2;
  if (/(^|\/)(domain|models?|entit(y|ies)|core)(\/|$)/.test(p)) return 3;
  if (/(infra|store|repo|(^|\/)(db|data|persistence|adapters?|clients?|providers?|billing|auth|identity|ai|cache|queue)(\/|$))/.test(p)) return 4;
  return 5;
}

export interface EmpresaLayout {
  width: number;
  height: number;
  nodeW: number;
  nodeH: number;
  /** Banda con nombre y su y (para la etiqueta y la línea). */
  bands: Array<{ label: string; y: number }>;
  /** Esquina superior izquierda de cada nodo dibujado (las rutas van en su paquete). */
  pos: Map<string, { x: number; y: number }>;
}

/**
 * Layout determinista del mapa por bandas (maqueta pág. 9): nodos
 * rectangulares de nodeW×nodeH, hasta 4 por fila; el alto crece con el
 * sistema en vez de apretar los nodos. Las rutas HTTP no se dibujan como
 * nodos (AiView tiene decenas): las ilumina su paquete.
 */
export function layoutEmpresa(sys: EmpresaSystem, width = 900): EmpresaLayout {
  const nodeW = 190, nodeH = 46, gapX = 16, gapY = 16, bandHead = 30, left = 14;
  const perRow = Math.max(1, Math.floor((width - left * 2 + gapX) / (nodeW + gapX)));
  const groups: EmpresaNode[][] = EMPRESA_BANDS.map(() => []);
  for (const n of sys.nodes) if (n.kind !== 'route') groups[empresaBand(n)].push(n);
  const pos = new Map<string, { x: number; y: number }>();
  const bands: EmpresaLayout['bands'] = [];
  let y = 10;
  groups.forEach((g, bi) => {
    if (!g.length) return;
    g.sort((a, b) => a.id.localeCompare(b.id));
    bands.push({ label: EMPRESA_BANDS[bi], y });
    const rows = Math.ceil(g.length / perRow);
    g.forEach((n, i) => {
      const row = Math.floor(i / perRow);
      const inRow = Math.min(perRow, g.length - row * perRow);
      const rowW = inRow * nodeW + (inRow - 1) * gapX;
      const x0 = Math.max(left, (width - rowW) / 2);
      pos.set(n.id, { x: x0 + (i % perRow) * (nodeW + gapX), y: y + bandHead + row * (nodeH + gapY) });
    });
    y += bandHead + rows * (nodeH + gapY) + 6;
  });
  return { width, height: Math.max(220, y + 4), nodeW, nodeH, bands, pos };
}

/** Nodo dibujado que representa a id (una ruta se ve en su paquete). */
export function empresaDrawnId(sys: EmpresaSystem, id: string): string {
  if (!id.startsWith('route:')) return id;
  return sys.edges.find((e) => e.to === id && e.kind === 'route')?.from ?? id;
}
