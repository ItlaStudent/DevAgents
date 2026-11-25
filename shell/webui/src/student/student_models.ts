/**
 * Modo Student — modelo del tutor (23-nov, prueba del usuario).
 *
 * Por defecto el tutor es «Automático»: el router del motor elige, con los
 * gratuitos y locales primero según la gobernanza. La persona puede elegir un
 * modelo concreto de los que TIENE disponibles (proveedor activo con clave o
 * local, modelo de texto); si ese falla, el motor sigue con el router y, como
 * último recurso, con una CLI con modelos gratuitos o suscripción.
 *
 * Si no hay nada con lo que el tutor pueda responder, se dice y se explica qué
 * hacer sin recomendar ningún proveedor concreto.
 */
import type { ExternalAgent, ProviderInfo } from '../bridge/core_api';

export interface TutorModelOption {
  /** «proveedor/modelo»: lo que guarda StudentSettings.tutorModel. */
  id: string;
  label: string;
  free: boolean;
  local: boolean;
}

function hasUsableKey(p: ProviderInfo): boolean {
  if (p.local) return true;
  return (p.keys ?? []).some((k) => !k.status || k.status === 'active');
}

/** Modelos de texto disponibles para el tutor, gratuitos y locales primero. */
export function tutorModelOptions(providers: ProviderInfo[]): TutorModelOption[] {
  const out: TutorModelOption[] = [];
  for (const p of providers) {
    if (!p.enabled || !hasUsableKey(p)) continue;
    for (const m of p.models ?? []) {
      if (!m.name || m.available === false || m.text_gen === false) continue;
      // Prueba del usuario 24-nov: OpenRouter es un proveedor «free tier» que
      // también sirve modelos de pago; marcarlos todos «(gratis)» por el
      // proveedor engañaba. El motor ya decide por modelo (precio 0 o «:free»).
      const free = !!m.is_free;
      const local = !!p.local;
      out.push({
        id: `${p.name}/${m.name}`,
        label: `${p.name} · ${m.name}${local ? ' (local)' : free ? ' (gratis)' : ''}`,
        free,
        local,
      });
    }
  }
  const rank = (o: TutorModelOption) => (o.local ? 0 : o.free ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}

/** CLIs instaladas con modelos gratuitos o sesión: el último recurso del tutor. */
export function tutorCliFallbacks(agents: ExternalAgent[]): string[] {
  return agents
    .filter((a) => a.version && (a.session === 'suscripcion' || (a.models ?? []).some((m) => m.free)))
    .map((a) => a.display || a.cli);
}

/**
 * Aviso cuando el tutor no tiene con qué responder. null = hay algo.
 * No recomienda ningún proveedor concreto (orden del usuario).
 */
export function noModelAdvice(options: TutorModelOption[], clis: string[]): string | null {
  if (options.length > 0 || clis.length > 0) return null;
  return 'El tutor no tiene ningún modelo con el que responder. Puedes instalar OpenCode, que trae modelos gratuitos, ' +
    'o conseguir una clave API de un proveedor que ofrezca modelos gratuitos y añadirla en Configuración › Proveedores. ' +
    'También sirve un modelo local (Configuración › Componentes).';
}

/**
 * Recorrido real 23-nov: el aviso de Codex que llega del motor dice «Pulsa
 * «Heredar mis instrucciones»», un botón que existe en Agente pero no en
 * Student. Aquí se dice dónde está el ajuste de verdad.
 */
export function studentModelError(raw: string): string {
  return raw
    .replace(
      /Pulsa «Heredar mis instrucciones» para usar tu configuración tal como funciona en tu terminal, o «Ahora no» para dejarlo así; puedes cambiarlo cuando quieras en Configuración › Agentes externos\./g,
      'Para usarlas, activa «Heredar mis instrucciones personales» en Configuración › Agentes externos.',
    )
    .replace(
      /Pulsa «Heredar mis instrucciones» para usar tu configuración completa/g,
      'Activa «Heredar mis instrucciones personales» en Configuración › Agentes externos para usar tu configuración completa',
    );
}

/**
 * Orden 7 (24-nov): opciones del selector de modelo. Primero la lista de
 * Configuración › Modo Student, en su orden (aunque ahora no esté disponible,
 * para que se vea); después todos los demás disponibles.
 */
export function modelPickGroups(options: TutorModelOption[], chain: readonly string[]): { chain: TutorModelOption[]; rest: TutorModelOption[] } {
  const byId = new Map(options.map((o) => [o.id, o]));
  const first = chain.map((id) => byId.get(id) ?? { id, label: `${id.replace('/', ' · ')} (no disponible ahora)`, free: false, local: false });
  return { chain: first, rest: options.filter((o) => !chain.includes(o.id)) };
}

/** Un fallo de modelo contado a un estudiante (orden 8 del 24-nov). */
export interface StudentErrorView {
  /** Una línea clara, sin jerga. */
  short: string;
  /** El texto técnico completo, sin trozos repetidos ('' si no añade nada). */
  detail: string;
  /** Secciones de Configuración que lo arreglan. */
  sections: Array<{ id: string; label: string }>;
}

/**
 * Orden 8 (prueba del usuario, captura 5): un fallo llenaba el recuadro central
 * y el tutor con el mismo texto largo. Para estudiantes, una línea («No hay
 * ningún modelo disponible ahora mismo») y el detalle técnico plegado, UNA vez.
 */
export function studentErrorView(raw: string): StudentErrorView {
  const text = studentModelError(raw ?? '').trim();
  let short: string;
  if (/E_LIST_ROOT_NOT_AUTHORIZED|no autorizada|ya no tiene permiso/i.test(text)) {
    short = 'DevAgents ya no tiene permiso para leer la carpeta de este estudio.';
  } else if (/Citas inválidas|la cita no aparece/i.test(text)) {
    short = 'El modelo respondió, pero citó frases que no están en tus archivos. Prueba otra vez u otro modelo.';
  } else if (/RateLimited|ModelNotFound|no respondi|no pudo planificar|no arranc|sin modelo|sin clave|No hay ning|quota|cuota|\b429\b|AuthFailed|\bempty\b|no devolvi/i.test(text)) {
    short = 'No hay ningún modelo disponible ahora mismo.';
  } else if (/Timeout|se agot|tard/i.test(text)) {
    short = 'El modelo tardó demasiado en responder.';
  } else if (/esquema|JSON|formato/i.test(text)) {
    short = 'El modelo respondió, pero con un formato que no se puede usar.';
  } else {
    const first = text.split(/(?<=[.!?])\s|:\s/)[0] ?? text;
    short = first.length > 110 ? `${first.slice(0, 107).trimEnd()}…` : first;
  }
  // Detalle: cada trozo una vez (el motor y la WebUI repetían «no puedo generar…»).
  const seen = new Set<string>();
  const parts: string[] = [];
  // El prefijo de la pantalla («No puedo generar el examen con el modelo: sin
  // modelo:») repite lo que el motor dice después: fuera del detalle.
  const body = text.replace(/^No (?:puedo|pude) [^:]{0,80}:\s*(?:sin modelo:\s*)?/i, '');
  for (const piece of body.split(/;\s+|(?<=\.)\s+/)) {
    const p = piece.trim();
    const key = p.toLowerCase().replace(/[^a-z0-9áéíóúñ]+/g, ' ').trim();
    if (!p || seen.has(key)) continue;
    seen.add(key);
    parts.push(p);
  }
  const detail = parts.join('\n');
  const folder = short.startsWith('DevAgents ya no tiene permiso');
  const cites = short.startsWith('El modelo respondió, pero citó');
  return { short, detail: detail === short ? '' : detail, sections: folder || cites ? [] : modelErrorSections(text) };
}

/** Secciones de Configuración que arreglan un fallo del modelo (botones junto al error). */
export function modelErrorSections(msg: string): Array<{ id: string; label: string }> {
  if (!msg) return [];
  const out = [{ id: 'providers', label: 'Proveedores' }];
  if (/Agentes externos|no arrancó|CLI/.test(msg)) out.push({ id: 'agents', label: 'Agentes externos' });
  return out;
}
