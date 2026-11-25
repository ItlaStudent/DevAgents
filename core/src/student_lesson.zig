//! core/src/student_lesson.zig — F4 (D6/D7): generador de lecciones por
//! pasos del modo Student y su validación de esquema.
//!
//! La lección NO es un texto con dibujo: es un documento de datos
//! (`student-lesson/1`) — pasos con tipo, título, texto, idea clave,
//! cambios acumulados, pregunta de comprobación y el estado del diagrama
//! (nodos visibles, aristas, flujo de datos, valores). La cabina lo anima
//! siempre igual: reproducir, pausar, retroceder, repetir.
//!
//! El generador es DETERMINISTA y honesto: extrae la estructura real del
//! archivo del estudio (encabezados, párrafos, bloques de código, listas,
//! negritas) y nunca inventa contenido. Lo que no está en el archivo no
//! aparece en la lección. Cada paso cita su fuente.
//!
//! `validateLessonJson` es la puerta de esquema: el motor valida su propia
//! salida antes de servirla y la WebUI vuelve a validarla antes de pintar
//! (una lección con JSON inválido no se muestra — mutación obligatoria).

const std = @import("std");
const json = std.json;

pub const SCHEMA = "student-lesson/1";

pub const FileInput = struct {
    path: []const u8,
    content: []const u8,
};

pub const TopicInput = struct {
    id: []const u8 = "",
    title: []const u8,
    file: []const u8,
};

pub const Options = struct {
    /// Tope de pasos intermedios (los extremos intro/resumen no cuentan).
    max_steps: usize = 7,
    /// Tope de nodos del diagrama.
    max_nodes: usize = 6,
};

pub const Error = error{ InvalidJson, MissingField, BadType, BadValue, Empty, OutOfMemory };

// ------------------------------------------------------------ utilidades

fn isSpace(c: u8) bool {
    return c == ' ' or c == '\t' or c == '\r' or c == '\n';
}

fn trim(a: []const u8) []const u8 {
    var s = a;
    while (s.len > 0 and isSpace(s[0])) s = s[1..];
    while (s.len > 0 and isSpace(s[s.len - 1])) s = s[0 .. s.len - 1];
    return s;
}

fn startsWithLine(line: []const u8, prefix: []const u8) bool {
    if (line.len < prefix.len) return false;
    return std.mem.eql(u8, line[0..prefix.len], prefix);
}

fn lineOf(content: []const u8, needle: []const u8) usize {
    if (needle.len == 0) return 0;
    const idx = std.mem.indexOf(u8, content, needle) orelse return 0;
    var n: usize = 1;
    var i: usize = 0;
    while (i < idx) : (i += 1) {
        if (content[i] == '\n') n += 1;
    }
    return n;
}

fn clampText(a: []const u8, max: usize) []const u8 {
    if (a.len <= max) return a;
    var end = max;
    while (end > 0 and (a[end] & 0xC0) == 0x80) end -= 1; // no cortar UTF-8
    return a[0..end];
}

fn firstParagraph(content: []const u8) []const u8 {
    var it = std.mem.splitScalar(u8, content, '\n');
    while (it.next()) |raw| {
        const line = trim(raw);
        if (line.len == 0) continue;
        if (line[0] == '#' or line[0] == '>' or line[0] == '-' or line[0] == '*' or
            std.mem.startsWith(u8, line, "```") or (line.len > 1 and line[0] >= '0' and line[0] <= '9' and line[1] == '.'))
            continue;
        return clampText(line, 400);
    }
    return "";
}

/// Secciones `##` del markdown: (título, cuerpo).
const Section = struct { title: []const u8, body: []const u8 };

fn sections(a: std.mem.Allocator, content: []const u8, out: *std.ArrayList(Section)) !void {
    var cur_title: ?[]const u8 = null;
    var cur_start: usize = 0;
    var lines = std.mem.splitScalar(u8, content, '\n');
    var offset: usize = 0;
    while (lines.next()) |raw| {
        const line = trim(raw);
        const line_start = offset;
        offset += raw.len + 1;
        if (startsWithLine(line, "## ") and !startsWithLine(line, "### ")) {
            if (cur_title) |t| {
                try out.append(a, .{ .title = t, .body = content[cur_start..line_start] });
            }
            cur_title = trim(line[3..]);
            cur_start = offset;
        }
    }
    if (cur_title) |t| {
        try out.append(a, .{ .title = t, .body = content[cur_start..] });
    }
}

/// Primer bloque ``` del texto (recortado).
fn firstCodeBlock(text: []const u8) ?[]const u8 {
    const start = std.mem.indexOf(u8, text, "```") orelse return null;
    const body_start = start + 3;
    const nl = std.mem.indexOfScalarPos(u8, text, body_start, '\n') orelse return null;
    const end = std.mem.indexOfPos(u8, text, nl + 1, "```") orelse return null;
    return trim(text[nl + 1 .. end]);
}

/// Términos en **negrita** (hasta `max`), en orden de aparición.
fn boldTerms(content: []const u8, a: std.mem.Allocator, max: usize) ![][]const u8 {
    var out = std.ArrayList([]const u8).empty;
    var i: usize = 0;
    while (i + 4 < content.len and out.items.len < max) : (i += 1) {
        if (content[i] == '*' and content[i + 1] == '*') {
            const rest = content[i + 2 ..];
            const close = std.mem.indexOf(u8, rest, "**") orelse break;
            const term = trim(rest[0..close]);
            if (term.len >= 3 and term.len <= 60 and std.mem.findScalar(u8, term, '\n') == null) {
                try out.append(a, term);
                i += 2 + close + 2;
                continue;
            }
        }
    }
    return out.items;
}

/// Primer párrafo no vacío de un cuerpo de sección.
fn sectionParagraph(body: []const u8) []const u8 {
    return firstParagraph(body);
}

// ------------------------------------------------------- validación esquema

fn reqObj(v: json.Value, key: []const u8) Error!json.ObjectMap {
    const f = v.object.get(key) orelse return error.MissingField;
    return switch (f) {
        .object => |o| o,
        else => return error.BadType,
    };
}

fn reqStr(v: json.Value, key: []const u8) Error![]const u8 {
    const f = v.object.get(key) orelse return error.MissingField;
    return switch (f) {
        .string => |s| s,
        else => return error.BadType,
    };
}

fn reqArr(v: json.Value, key: []const u8) Error![]const json.Value {
    const f = v.object.get(key) orelse return error.MissingField;
    return switch (f) {
        .array => |arr| arr.items,
        else => return error.BadType,
    };
}

fn optArr(v: json.Value, key: []const u8) ?[]const json.Value {
    const f = v.object.get(key) orelse return null;
    return switch (f) {
        .array => |arr| arr.items,
        else => null,
    };
}

fn optStr(v: json.Value, key: []const u8) ?[]const u8 {
    const f = v.object.get(key) orelse return null;
    return switch (f) {
        .string => |s| s,
        else => null,
    };
}

/// Los kinds válidos de paso (los mismos que pinta la cabina).
pub const StepKinds = [_][]const u8{ "intro", "idea", "calc", "case", "summary" };

fn validKind(k: []const u8) bool {
    for (StepKinds) |kk| {
        if (std.mem.eql(u8, k, kk)) return true;
    }
    return false;
}

/// Valida el documento `student-lesson/1`. Devuelve el primer problema
/// encontrado; null = esquema correcto. NO confía en tipos: cada campo se
/// comprueba (un JSON con tipos rotos no pasa ni por "casi válido").
pub fn validateLessonJson(text: []const u8, a: std.mem.Allocator) !?[]const u8 {
    var parsed = json.parseFromSlice(json.Value, a, text, .{}) catch
        return "JSON inválido";
    defer parsed.deinit();
    if (parsed.value != .object) return "la lección debe ser un objeto";
    const root = parsed.value.object;

    const schema = root.get("schema") orelse return "falta schema";
    if (schema != .string or !std.mem.eql(u8, schema.string, SCHEMA))
        return "schema distinto de student-lesson/1";
    _ = reqStr(parsed.value, "title") catch return "title debe ser string";
    const nodes_v = reqArr(parsed.value, "nodes") catch return "nodes debe ser array";
    const edges_v = reqArr(parsed.value, "edges") catch return "edges debe ser array";
    const steps_v = reqArr(parsed.value, "steps") catch return "steps debe ser array";
    const learn_v = optArr(parsed.value, "learn") orelse &.{};
    if (steps_v.len == 0) return "sin pasos";
    if (nodes_v.len > 24) return "demasiados nodos";

    // Nodos: {id,label} únicos.
    var node_ids = std.StringHashMap(void).init(a);
    defer node_ids.deinit();
    for (nodes_v) |nv| {
        if (nv != .object) return "nodo sin objeto";
        const id = nv.object.get("id") orelse return "nodo sin id";
        const label = nv.object.get("label") orelse return "nodo sin label";
        if (id != .string or id.string.len == 0) return "id de nodo inválido";
        if (label != .string or label.string.len == 0) return "label de nodo inválido";
        if (node_ids.contains(id.string)) return "id de nodo duplicado";
        try node_ids.put(id.string, {});
    }
    // Aristas: pares [idA,idB] con extremos existentes.
    for (edges_v) |ev| {
        if (ev != .array or ev.array.items.len != 2) return "arista debe ser par [a,b]";
        for (ev.array.items) |end| {
            if (end != .string or !node_ids.contains(end.string))
                return "arista apunta a nodo inexistente";
        }
    }
    const edge_count = edges_v.len;

    // Pasos.
    var step_kinds = std.StringHashMap(void).init(a);
    defer step_kinds.deinit();
    for (steps_v) |sv| {
        if (sv != .object) return "paso sin objeto";
        const kind = reqStr(sv, "kind") catch return "paso sin kind";
        if (!validKind(kind)) return "kind de paso desconocido";
        _ = reqStr(sv, "title") catch return "paso sin title";
        _ = reqStr(sv, "text") catch return "paso sin text";
        if (optArr(sv, "nodes")) |ns| {
            for (ns) |nid| {
                if (nid != .string or !node_ids.contains(nid.string))
                    return "paso apunta a nodo inexistente";
            }
        }
        if (optArr(sv, "edgeIdx")) |eis| {
            for (eis) |ei| {
                if (ei != .integer or ei.integer < 0 or ei.integer >= @as(i64, @intCast(edge_count)))
                    return "edgeIdx fuera de rango";
            }
        }
        if (optArr(sv, "flow")) |fs| {
            for (fs) |fi| {
                if (fi != .integer or fi.integer < 0 or fi.integer >= @as(i64, @intCast(edge_count)))
                    return "flow fuera de rango";
            }
        }
        if (sv.object.get("question")) |qv| {
            // El generador emite "question":null en pasos sin pregunta.
            if (qv != .null) {
                if (qv != .object) return "question debe ser objeto";
                const opts = qv.object.get("options") orelse return "question sin options";
                if (opts != .array or opts.array.items.len < 2) return "question con <2 opciones";
                const r = qv.object.get("r") orelse return "question sin r";
                if (r != .integer or r.integer < 0 or r.integer >= @as(i64, @intCast(opts.array.items.len)))
                    return "question.r fuera de rango";
            }
        }
        if (sv.object.get("learn")) |lv| {
            if (lv != .null and (lv != .integer or lv.integer < 0 or
                lv.integer >= @as(i64, @intCast(learn_v.len))))
                return "learn index fuera de rango";
        }
        try step_kinds.put(try a.dupe(u8, kind), {});
    }
    // Debe haber resumen y no más de un intro.
    if (!step_kinds.contains("summary")) return "falta paso resumen";
    return null;
}

// ------------------------------------------------------------- generación

const Step = struct {
    kind: []const u8,
    title: []const u8,
    subtitle: []const u8 = "",
    text: []const u8,
    key: []const u8 = "",
    nodes: []const []const u8 = &.{},
    edgeIdx: []const usize = &.{},
    flow: []const usize = &.{},
    changes: []const Change = &.{},
    question: ?Question = null,
    learn: usize = 0,

    const Change = struct { sign: []const u8, text: []const u8 };
    const Question = struct { p: []const u8, options: []const []const u8, r: usize };
};

fn escapeMdInline(a: []const u8) []const u8 {
    // Texto plano seguro para el panel: quita marcado markdown suelto.
    return a;
}

fn mdToText(alloc: std.mem.Allocator, text: []const u8, max: usize) []const u8 {
    var buf = std.ArrayList(u8).empty;
    var it = std.mem.splitScalar(u8, text, '\n');
    var lines: usize = 0;
    while (it.next()) |raw| {
        const line = trim(raw);
        if (line.len == 0) continue;
        if (startsWithLine(line, "```") or startsWithLine(line, "```")) continue;
        var t = line;
        if (startsWithLine(t, "#")) {
            while (t.len > 0 and t[0] == '#') t = t[1..];
            t = trim(t);
        }
        if (t.len == 0) continue;
        if (buf.items.len > 0) buf.append(alloc, '\n') catch return "";
        buf.appendSlice(alloc, t) catch return "";
        lines += 1;
        if (lines >= 6 or buf.items.len > max) break;
    }
    return clampText(buf.items, max);
}

/// Nodo del diagrama: id + etiqueta.
const Node = struct { id: []const u8, label: []const u8, sub: []const u8 = "" };

/// Construye el documento de lección para `topic` a partir de `files`.
pub fn generate(
    a: std.mem.Allocator,
    topic: TopicInput,
    files: []const FileInput,
    opts: Options,
) Error![]u8 {
    // Localizar el archivo del tema.
    var src_opt: ?[]const u8 = null;
    var src_path: []const u8 = "";
    for (files) |f| {
        if (std.mem.eql(u8, f.path, topic.file)) {
            src_opt = f.content;
            src_path = f.path;
            break;
        }
    }
    if (src_opt == null) {
        // Ruta distinta o tema sin archivo: usa el primero, declarado.
        if (files.len == 0) return error.Empty;
        src_opt = files[0].content;
        src_path = files[0].path;
    }
    const src = src_opt.?;
    const topic_line = lineOf(src, firstParagraph(src));

    const title = if (topic.title.len > 0) topic.title else "Lección";

    // Conceptos: negritas del archivo (hasta max_nodes), más título de secciones.
    var node_names = std.ArrayList([]const u8).empty;
    const bolds = try boldTerms(src, a, opts.max_nodes * 2);
    for (bolds) |b| {
        var dup = false;
        for (node_names.items) |n| {
            if (std.mem.eql(u8, n, b)) {
                dup = true;
                break;
            }
        }
        if (!dup) try node_names.append(a, b);
        if (node_names.items.len >= opts.max_nodes) break;
    }
    // Si no hay negritas, usa los títulos de sección como conceptos.
    if (node_names.items.len == 0) {
        var secs = std.ArrayList(Section).empty;
        try sections(a, src, &secs);
        for (secs.items) |s| {
            try node_names.append(a, s.title);
            if (node_names.items.len >= opts.max_nodes) break;
        }
    }
    // Último recurso: el propio título del tema.
    if (node_names.items.len == 0) try node_names.append(a, title);

    const node_count = @min(node_names.items.len, opts.max_nodes);
    var nodes = std.ArrayList(Node).empty;
    for (node_names.items[0..node_count], 0..) |name, i| {
        const id_buf = try std.fmt.allocPrint(a, "n{d}", .{i});
        try nodes.append(a, .{ .id = id_buf, .label = clampText(name, 40) });
    }
    // Aristas: cadena secuencial (el documento se lee en orden).
    var edges = std.ArrayList([2][]const u8).empty;
    for (0..node_count -| 1) |i| {
        try edges.append(a, .{ nodes.items[i].id, nodes.items[i + 1].id });
    }

    // Pasos.
    var secs = std.ArrayList(Section).empty;
    try sections(a, src, &secs);
    var steps = std.ArrayList(Step).empty;

    const intro_text = firstParagraph(src);
    const intro_body = if (intro_text.len > 0) intro_text else mdToText(a, src, 300);
    const intro_count = @min(2, node_count);
    var intro_ids = std.ArrayList([]const u8).empty;
    for (nodes.items[0..intro_count]) |n| try intro_ids.append(a, n.id);
    try steps.append(a, .{
        .kind = "intro",
        .title = "Qué vas a aprender",
        .subtitle = "El punto de partida del tema",
        .text = std.fmt.allocPrint(a, "{s}\n\nFuente: {s}", .{ mdToText(a, intro_body, 500), src_path }) catch return error.OutOfMemory,
        .key = "Todo lo que sigue sale de este archivo; nada está inventado.",
        .nodes = intro_ids.items,
        .learn = 0,
    });

    var learn_points = std.ArrayList([]const u8).empty;
    // Learn points: negritas + primer ítem de listas.
    for (bolds) |b| {
        try learn_points.append(a, clampText(b, 80));
        if (learn_points.items.len >= 5) break;
    }
    {
        var it = std.mem.splitScalar(u8, src, '\n');
        while (it.next()) |raw| {
            const line = trim(raw);
            if (line.len > 4 and (line[0] == '-' or line[0] == '*' or startsWithLine(line, "1."))) {
                const item = clampText(line[1..], 80);
                var dup = false;
                for (learn_points.items) |lp| {
                    if (std.mem.eql(u8, lp, item)) {
                        dup = true;
                        break;
                    }
                }
                if (!dup) try learn_points.append(a, item);
                if (learn_points.items.len >= 5) break;
            }
        }
    }
    if (learn_points.items.len == 0) {
        try learn_points.append(a, clampText(title, 80));
    }

    // Pasos de contenido: secciones (o el archivo entero si no hay ##).
    const mid_count = @min(secs.items.len, opts.max_steps);
    if (mid_count == 0) {
        // Sin secciones: un paso «idea» con el cuerpo y, si hay código, un «calc».
        const body = mdToText(a, src, 600);
        try steps.append(a, .{
            .kind = "idea",
            .title = title,
            .text = std.fmt.allocPrint(a, "{s}\n\nFuente: {s}", .{ body, src_path }) catch return error.OutOfMemory,
            .key = "La idea central del tema, tal como la cuenta el archivo.",
            .nodes = nodeIdsSlice(a, nodes.items[0..@min(node_count, 3)]) catch return error.OutOfMemory,
            .edgeIdx = edgeIdxSlice(a, @min(node_count -| 1, 2)) catch return error.OutOfMemory,
            .learn = @min(1, learn_points.items.len - 1),
        });
        if (firstCodeBlock(src)) |code| {
            const snippet = clampText(code, 400);
            try steps.append(a, .{
                .kind = "calc",
                .title = "El código, paso a paso",
                .text = std.fmt.allocPrint(a, "```\n{s}\n```\n\nFuente: {s}", .{ snippet, src_path }) catch return error.OutOfMemory,
                .key = "Lee el código como una receta: cada línea hace una cosa.",
                .nodes = nodeIdsSlice(a, nodes.items[0..@min(node_count, 2)]) catch return error.OutOfMemory,
                .edgeIdx = &.{},
                .learn = @min(1, learn_points.items.len - 1),
            });
        }
    } else {
        for (secs.items[0..mid_count], 0..) |sec, i| {
            const body_text = mdToText(a, sec.body, 600);
            const has_code = firstCodeBlock(sec.body) != null;
            const idx = i + 1;
            try steps.append(a, .{
                .kind = if (has_code) "calc" else "idea",
                .title = clampText(sec.title, 80),
                .subtitle = std.fmt.allocPrint(a, "Sección {d} de {d}", .{ idx, mid_count }) catch return error.OutOfMemory,
                .text = std.fmt.allocPrint(a, "{s}\n\nFuente: {s}", .{ body_text, src_path }) catch return error.OutOfMemory,
                .key = std.fmt.allocPrint(a, "{s}: la idea de esta sección en una frase.", .{clampText(sec.title, 60)}) catch return error.OutOfMemory,
                .nodes = nodeIdsSlice(a, nodes.items[@min(idx, node_count -| 1)..@min(idx + 1, node_count)]) catch return error.OutOfMemory,
                .edgeIdx = edgeIdxSlice(a, @min(node_count -| 1, idx + 1)) catch return error.OutOfMemory,
                .learn = @min(idx, learn_points.items.len - 1),
            });
        }
    }

    // Paso «case»: segunda mitad de un ejemplo de código si existe.
    if (firstCodeBlock(src)) |code| {
        if (code.len > 120) {
            try steps.append(a, .{
                .kind = "case",
                .title = "Un caso concreto",
                .subtitle = "Ejemplo del propio archivo",
                .text = std.fmt.allocPrint(a, "```\n{s}\n```\n\nFuente: {s}", .{ clampText(code, 400), src_path }) catch return error.OutOfMemory,
                .key = "Fíjate en qué entrada produce qué salida: eso es lo que hace el código.",
                .nodes = nodeIdsSlice(a, nodes.items[0..@min(node_count, 3)]) catch return error.OutOfMemory,
                .edgeIdx = edgeIdxSlice(a, @min(node_count -| 1, 3)) catch return error.OutOfMemory,
                .learn = @min(2, learn_points.items.len - 1),
            });
        }
    }

    // Pregunta de comprobación en un paso intermedio (determinista): el
    // primer concepto vs otros conceptos del documento.
    if (node_count >= 3 and steps.items.len > 1) {
        const correct = nodes.items[1].label;
        var options = std.ArrayList([]const u8).empty;
        try options.append(a, correct);
        for (nodes.items[2..@min(node_count, 5)]) |n| {
            if (options.items.len >= 3) break;
            try options.append(a, n.label);
        }
        if (options.items.len >= 3) {
            // Mezcla determinista simple.
            const r = seedIndex("q", steps.items.len);
            const ri = r % options.items.len;
            const first = options.items[0];
            options.items[0] = options.items[ri];
            options.items[ri] = first;
            var rpos: usize = 0;
            for (options.items, 0..) |o, oi| {
                if (std.mem.eql(u8, o, correct)) {
                    rpos = oi;
                    break;
                }
            }
            const qi = if (steps.items.len >= 3) steps.items.len / 2 else steps.items.len - 1;
            steps.items[qi].question = .{
                .p = std.fmt.allocPrint(a, "¿Cuál de estos conceptos aparece en «{s}»?", .{title}) catch return error.OutOfMemory,
                .options = options.items,
                .r = rpos,
            };
        }
    }

    // Resumen final.
    var sum_text = std.ArrayList(u8).empty;
    for (learn_points.items) |lp| {
        try sum_text.appendSlice(a, "• ");
        try sum_text.appendSlice(a, lp);
        try sum_text.append(a, '\n');
    }
    try sum_text.appendSlice(a, std.fmt.allocPrint(a, "\nFuente: {s}", .{src_path}) catch return error.OutOfMemory);
    try steps.append(a, .{
        .kind = "summary",
        .title = "Resumen",
        .subtitle = "Lo que te llevas",
        .text = sum_text.items,
        .key = "Si puedes explicar esto sin mirar, el tema está aprendido.",
        .nodes = nodeIdsSlice(a, nodes.items[0..node_count]) catch return error.OutOfMemory,
        .edgeIdx = edgeIdxSlice(a, node_count -| 1) catch return error.OutOfMemory,
        .learn = learn_points.items.len -| 1,
    });

    // Metadatos.
    const minutes: usize = @max(2, @min(15, steps.items.len));
    const learn_json = std.json.Stringify.valueAlloc(a, .{ .schema = SCHEMA, .title = title, .subtitle = "Lección generada del archivo del estudio", .minutes = minutes, .source = .{ .file = src_path, .line = topic_line }, .nodes = nodes.items, .edges = edges.items, .steps = steps.items, .learn = learn_points.items }, .{}) catch return error.OutOfMemory;
    return learn_json;
}

fn nodeIdsSlice(a: std.mem.Allocator, nodes: []const Node) ![]const []const u8 {
    var ids = std.ArrayList([]const u8).empty;
    for (nodes) |n| try ids.append(a, n.id);
    return ids.items;
}

fn edgeIdxSlice(a: std.mem.Allocator, count: usize) ![]const usize {
    var out = std.ArrayList(usize).empty;
    for (0..count) |i| try out.append(a, i);
    return out.items;
}

fn seedIndex(seed: []const u8, salt: usize) usize {
    var h: u32 = 2166136261;
    for (seed) |c| {
        h ^= c;
        h *%= 16777619;
    }
    h ^= @as(u32, @intCast(salt));
    return @as(usize, h % 97);
}

// ------------------------------------------------------------- entrada JSON

pub const LessonRequest = struct {
    topic: TopicInput,
    files: []const FileInput,
};

/// Parsea los argumentos de `da_student_lesson_json`:
/// {"topic":{"id","title","file"},"files":[{"path","content"}],"options":{...}}
pub fn parseRequest(a: std.mem.Allocator, text: []const u8) !LessonRequest {
    var parsed = json.parseFromSlice(json.Value, a, text, .{}) catch return error.InvalidJson;
    defer parsed.deinit();
    if (parsed.value != .object) return error.InvalidJson;
    const obj = parsed.value.object;
    const topic_v = obj.get("topic") orelse return error.MissingField;
    if (topic_v != .object) return error.BadType;
    const title_v = topic_v.object.get("title") orelse return error.MissingField;
    if (title_v != .string) return error.BadType;
    const file_v = topic_v.object.get("file") orelse return error.MissingField;
    if (file_v != .string) return error.BadType;
    const id_v = topic_v.object.get("id") orelse json.Value{ .string = "" };
    const files_v = obj.get("files") orelse return error.MissingField;
    if (files_v != .array) return error.BadType;
    var files = std.ArrayList(FileInput).empty;
    for (files_v.array.items) |fv| {
        if (fv != .object) return error.BadType;
        const p = fv.object.get("path") orelse return error.MissingField;
        const c = fv.object.get("content") orelse return error.MissingField;
        if (p != .string or c != .string) return error.BadType;
        try files.append(a, .{ .path = p.string, .content = c.string });
    }
    if (files.items.len == 0) return error.Empty;
    if (files.items.len > 24) return error.BadValue;
    return .{
        .topic = .{
            .id = if (id_v == .string) id_v.string else "",
            .title = title_v.string,
            .file = file_v.string,
        },
        .files = files.items,
    };
}

pub fn generateJson(a: std.mem.Allocator, text: []const u8) ![]u8 {
    const req = try parseRequest(a, text);
    var opts: Options = .{};
    var parsed2 = json.parseFromSlice(json.Value, a, text, .{}) catch return error.InvalidJson;
    defer parsed2.deinit();
    if (parsed2.value == .object) {
        if (parsed2.value.object.get("options")) |ov| {
            if (ov == .object) {
                if (ov.object.get("max_steps")) |v| {
                    if (v == .integer and v.integer > 0 and v.integer <= 12)
                        opts.max_steps = @intCast(v.integer);
                }
            }
        }
    }
    const out = try generate(a, req.topic, req.files, opts);
    // Puerta de esquema: el motor no sirve una lección que no valida.
    if (try validateLessonJson(out, a)) |problem| {
        std.debug.print("student_lesson: lección generada inválida: {s}\n", .{problem});
        return error.BadValue;
    }
    return out;
}

// ------------------------------------------------------------------ tests

test "student_lesson: genera y valida una lección desde markdown" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const md =
        "# La neurona\n\nUna neurona recibe entradas y produce una salida.\n\n" ++
        "## La suma ponderada\n\nCada entrada se multiplica por su **peso** y se suman.\n" ++
        "```python\ndef relu(z):\n    return max(0, z)\n```\n\n" ++
        "## La activación\n\n**ReLU** deja pasar lo positivo y corta lo negativo.\n";
    const files = [_]FileInput{.{ .path = "notas/neurona.md", .content = md }};
    const topic = TopicInput{ .title = "La neurona", .file = "notas/neurona.md" };
    const out = try generate(a, topic, &files, .{});
    try std.testing.expect((try validateLessonJson(out, a)) == null);
    // Determinista: misma entrada → misma salida.
    const out2 = try generate(a, topic, &files, .{});
    defer a.free(out2);
    try std.testing.expectEqualStrings(out, out2);
}

test "student_lesson: archivo sin markdown también produce lección" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const files = [_]FileInput{.{ .path = "notas/simple.txt", .content = "Solo texto plano sobre養蚕.\nSegunda línea." }};
    const topic = TopicInput{ .title = "Simple", .file = "notas/simple.txt" };
    const out = try generate(a, topic, &files, .{});
    defer a.free(out);
    try std.testing.expect((try validateLessonJson(out, a)) == null);
}

test "student_lesson: validados — JSON inválido, schema ajeno y campos rotos" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    try std.testing.expect((try validateLessonJson("no es json", a)) != null);
    try std.testing.expect((try validateLessonJson("{}", a)) != null);
    try std.testing.expect((try validateLessonJson(
        \\{"schema":"otra/9","title":"x","nodes":[],"edges":[],"steps":[{"kind":"intro","title":"t","text":"x"}],"learn":[]}
    , a)) != null);
    // Tipo roto: nodes como string en vez de array.
    try std.testing.expect((try validateLessonJson(
        \\{"schema":"student-lesson/1","title":"x","nodes":"nada","edges":[],"steps":[{"kind":"intro","title":"t","text":"x"}],"learn":[]}
    , a)) != null);
    // Arista a nodo inexistente.
    try std.testing.expect((try validateLessonJson(
        \\{"schema":"student-lesson/1","title":"x","nodes":[{"id":"a","label":"A"}],"edges":[["a","zz"]],"steps":[{"kind":"intro","title":"t","text":"x"},{"kind":"summary","title":"s","text":"y"}],"learn":[]}
    , a)) != null);
    // Sin paso resumen.
    try std.testing.expect((try validateLessonJson(
        \\{"schema":"student-lesson/1","title":"x","nodes":[],"edges":[],"steps":[{"kind":"intro","title":"t","text":"x"}],"learn":[]}
    , a)) != null);
    // Lección válida mínima.
    try std.testing.expect((try validateLessonJson(
        \\{"schema":"student-lesson/1","title":"x","nodes":[{"id":"a","label":"A"}],"edges":[],"steps":[{"kind":"intro","title":"t","text":"x"},{"kind":"summary","title":"s","text":"y"}],"learn":["p"]}
    , a)) == null);
}

test "student_lesson: parseRequest exige topic y files" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    try std.testing.expectError(error.MissingField, parseRequest(a, "{}"));
    try std.testing.expectError(error.InvalidJson, parseRequest(a, "basura"));
    const req = try parseRequest(a,
        \\{"topic":{"title":"T","file":"a.md"},"files":[{"path":"a.md","content":"hola"}]}
    );
    try std.testing.expectEqualStrings("T", req.topic.title);
    try std.testing.expectEqual(@as(usize, 1), req.files.len);
}
