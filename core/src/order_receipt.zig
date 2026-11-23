//! F1.10 — Recibo verificable de orden.
//!
//! Exporta por orden un JSON con: resumen del plan, tareas con su ejecutor y
//! auditores, resultado de las comprobaciones sin modelo, consumo en tokens,
//! el libro mayor completo con sus hashes encadenados y un hash de integridad
//! que cubre el documento entero. `receipt-verify` recalcula ambos: la cadena
//! prev_hash→row_hash de cada fila y el hash de integridad; un byte alterado
//! en cualquier campo se detecta.
//!
//! Límite declarado (frontera/05 §10): la cadena prueba que el registro no se
//! alteró después de escribirse; no quién lo escribió. Sin firma por
//! instalación no se promete autoría.

const std = @import("std");
const db = @import("db.zig");
const audit_pipeline = @import("audit_pipeline.zig");

pub const VerifyStatus = enum { ok, malformed, integrity_fail, chain_fail };

fn textOf(stmt: *db.c.sqlite3_stmt, col: c_int) []const u8 {
    const p = db.c.sqlite3_column_text(stmt, col) orelse return "";
    return std.mem.span(p);
}

fn sha256Hex(a: std.mem.Allocator, data: []const u8) ![]u8 {
    var sha = std.crypto.hash.sha2.Sha256.init(.{});
    sha.update(data);
    var digest: [32]u8 = undefined;
    sha.final(&digest);
    return std.fmt.allocPrint(a, "{s}", .{std.fmt.bytesToHex(digest, .lower)});
}

fn putStr(map: *std.json.ObjectMap, a: std.mem.Allocator, key: []const u8, val: []const u8) !void {
    try map.put(a, key, .{ .string = try a.dupe(u8, val) });
}

fn putInt(map: *std.json.ObjectMap, a: std.mem.Allocator, key: []const u8, val: i64) !void {
    try map.put(a, key, .{ .integer = val });
}

fn putNull(map: *std.json.ObjectMap, a: std.mem.Allocator, key: []const u8) !void {
    try map.put(a, key, .{ .null = {} });
}

fn newObj(a: std.mem.Allocator) !std.json.ObjectMap {
    return std.json.ObjectMap.init(a, &.{}, &.{});
}

fn newArr(a: std.mem.Allocator) !std.json.Array {
    return std.json.Array.init(a);
}

/// Construye el recibo de `order_id` leyendo runtime.db (órdenes, planes,
/// tareas, consumo) y ledger.db (libro mayor completo). Devuelve el JSON
/// completo como texto allocado; el llamador lo libera.
pub fn buildReceipt(
    a: std.mem.Allocator,
    runtime: db.Connection,
    ledger: db.Connection,
    order_id: i64,
) ![]u8 {
    // ── Orden ──
    var order_map = try newObj(a);
    {
        const stmt = try runtime.prepare("SELECT project_id, user_prompt, status, created_at FROM orders WHERE id = ?");
        defer runtime.finalize(stmt);
        db.bindInt(stmt, 1, order_id) catch return error.BindFailed;
        if (db.c.sqlite3_step(stmt) != db.c.SQLITE_ROW) return error.OrderNotFound;
        const prompt = textOf(stmt, 1);
        const prompt_hash = try sha256Hex(a, prompt);
        try putInt(&order_map, a, "id", order_id);
        try putStr(&order_map, a, "project_id", textOf(stmt, 0));
        try putStr(&order_map, a, "status", textOf(stmt, 2));
        try putInt(&order_map, a, "created_at", db.c.sqlite3_column_int64(stmt, 3));
        try putStr(&order_map, a, "prompt_sha256", prompt_hash);
        try putInt(&order_map, a, "prompt_bytes", @intCast(prompt.len));
    }

    // ── Plan vigente (el más reciente) ──
    var plan_id: i64 = 0;
    var plan_summary: []const u8 = "";
    var plan_owned: ?[]u8 = null;
    defer if (plan_owned) |p| a.free(p);
    {
        const stmt = try runtime.prepare("SELECT id, understanding FROM plans WHERE order_id = ? ORDER BY id DESC LIMIT 1");
        defer runtime.finalize(stmt);
        db.bindInt(stmt, 1, order_id) catch return error.BindFailed;
        if (db.c.sqlite3_step(stmt) == db.c.SQLITE_ROW) {
            plan_id = db.c.sqlite3_column_int64(stmt, 0);
            plan_owned = try a.dupe(u8, textOf(stmt, 1));
            plan_summary = plan_owned.?;
        }
    }
    try putInt(&order_map, a, "plan_id", plan_id);
    if (plan_summary.len > 0) {
        try putStr(&order_map, a, "plan_summary", plan_summary);
    } else {
        try putNull(&order_map, a, "plan_summary");
    }

    // ── Tareas de la orden (vía plans) ──
    var tasks_arr = try newArr(a);
    {
        const stmt = try runtime.prepare(
            "SELECT t.id, t.department, t.task_type, t.description, t.status, COALESCE(t.assigned_model_id,0) " ++
                "FROM tasks t JOIN plans p ON t.plan_id = p.id WHERE p.order_id = ? ORDER BY t.id ASC",
        );
        defer runtime.finalize(stmt);
        db.bindInt(stmt, 1, order_id) catch return error.BindFailed;
        while (db.c.sqlite3_step(stmt) == db.c.SQLITE_ROW) {
            var tm = try newObj(a);
            try putInt(&tm, a, "id", db.c.sqlite3_column_int64(stmt, 0));
            try putStr(&tm, a, "department", textOf(stmt, 1));
            try putStr(&tm, a, "task_type", textOf(stmt, 2));
            try putStr(&tm, a, "description", textOf(stmt, 3));
            try putStr(&tm, a, "status", textOf(stmt, 4));
            try putInt(&tm, a, "assigned_model_id", db.c.sqlite3_column_int64(stmt, 5));
            try tasks_arr.append(.{ .object = tm });
        }
    }

    // ── Libro mayor completo (la cadena es global: hace falta entera) ──
    var ledger_arr = try newArr(a);
    var order_subjects = std.StringHashMap(void).init(a);
    defer order_subjects.deinit();
    {
        const stmt = try ledger.prepare(
            "SELECT id, ts, subject_kind, subject_id, COALESCE(order_id,0), action, verdict, COALESCE(model_id,''), COALESCE(provider,''), evidence_ref, COALESCE(notes,''), COALESCE(prev_hash,''), row_hash FROM audit_ledger ORDER BY id ASC",
        );
        defer ledger.finalize(stmt);
        while (db.c.sqlite3_step(stmt) == db.c.SQLITE_ROW) {
            var rm = try newObj(a);
            try putInt(&rm, a, "id", db.c.sqlite3_column_int64(stmt, 0));
            try putInt(&rm, a, "ts", db.c.sqlite3_column_int64(stmt, 1));
            try putStr(&rm, a, "subject_kind", textOf(stmt, 2));
            const sid = db.c.sqlite3_column_int64(stmt, 3);
            try putInt(&rm, a, "subject_id", sid);
            const oid = db.c.sqlite3_column_int64(stmt, 4);
            try putInt(&rm, a, "order_id", oid);
            try putStr(&rm, a, "action", textOf(stmt, 5));
            try putStr(&rm, a, "verdict", textOf(stmt, 6));
            try putStr(&rm, a, "model_id", textOf(stmt, 7));
            try putStr(&rm, a, "provider", textOf(stmt, 8));
            try putStr(&rm, a, "evidence_ref", textOf(stmt, 9));
            try putStr(&rm, a, "notes", textOf(stmt, 10));
            try putStr(&rm, a, "prev_hash", textOf(stmt, 11));
            try putStr(&rm, a, "row_hash", textOf(stmt, 12));
            try ledger_arr.append(.{ .object = rm });
            if (oid == order_id) {
                var key_buf: [96]u8 = undefined;
                const key = std.fmt.bufPrint(&key_buf, "{s}:{d}", .{ textOf(stmt, 2), sid }) catch continue;
                const gop = try order_subjects.getOrPut(try a.dupe(u8, key));
                if (!gop.found_existing) gop.value_ptr.* = {};
            }
        }
    }

    // ── Consumo de la orden ──
    var usage_arr = try newArr(a);
    {
        const stmt = try runtime.prepare(
            "SELECT provider, model, COUNT(*), SUM(prompt_tokens), SUM(completion_tokens), SUM(total_tokens) FROM usage_records WHERE order_id = ? GROUP BY provider, model ORDER BY provider, model",
        );
        defer runtime.finalize(stmt);
        db.bindInt(stmt, 1, order_id) catch return error.BindFailed;
        while (db.c.sqlite3_step(stmt) == db.c.SQLITE_ROW) {
            var um = try newObj(a);
            try putStr(&um, a, "provider", textOf(stmt, 0));
            try putStr(&um, a, "model", textOf(stmt, 1));
            try putInt(&um, a, "calls", db.c.sqlite3_column_int64(stmt, 2));
            try putInt(&um, a, "prompt_tokens", db.c.sqlite3_column_int64(stmt, 3));
            try putInt(&um, a, "completion_tokens", db.c.sqlite3_column_int64(stmt, 4));
            try putInt(&um, a, "total_tokens", db.c.sqlite3_column_int64(stmt, 5));
            try usage_arr.append(.{ .object = um });
        }
    }

    // ── Derivado por subject de la orden ──
    var derived_arr = try newArr(a);
    var subj_it = order_subjects.keyIterator();
    while (subj_it.next()) |sk| {
        var kind_buf: [64]u8 = undefined;
        const colon = std.mem.indexOfScalar(u8, sk.*, ':') orelse continue;
        const kind = sk.*[0..colon];
        const sid = std.fmt.parseInt(i64, sk.*[colon + 1 ..], 10) catch continue;
        _ = std.fmt.bufPrint(&kind_buf, "{s}", .{kind}) catch unreachable;

        const status = audit_pipeline.deriveStatus(ledger, kind, order_id, sid) catch .pending;

        var dm = try newObj(a);
        try putStr(&dm, a, "subject_kind", kind);
        try putInt(&dm, a, "subject_id", sid);
        try putStr(&dm, a, "status", status.toText());

        // Filas del subject dentro de la orden: builder, auditores y checks
        // deterministas (model_id vacío = comprobación sin modelo).
        var builder: ?[]const u8 = null;
        var builder_owned: ?[]u8 = null;
        var auditors = std.StringHashMap([]const u8).init(a);
        defer auditors.deinit();
        var checks_arr = try newArr(a);
        {
            const stmt = try ledger.prepare(
                "SELECT action, verdict, COALESCE(model_id,''), COALESCE(provider,''), evidence_ref FROM audit_ledger WHERE order_id = ? AND subject_kind = ? AND subject_id = ? ORDER BY id ASC",
            );
            defer ledger.finalize(stmt);
            db.bindInt(stmt, 1, order_id) catch break;
            db.bindText(stmt, 2, kind) catch break;
            db.bindInt(stmt, 3, sid) catch break;
            while (db.c.sqlite3_step(stmt) == db.c.SQLITE_ROW) {
                const action = textOf(stmt, 0);
                const verdict = textOf(stmt, 1);
                const model = textOf(stmt, 2);
                const provider = textOf(stmt, 3);
                if (std.mem.eql(u8, action, "BUILD") and std.mem.eql(u8, verdict, "PASS") and builder == null and model.len > 0) {
                    builder_owned = try a.dupe(u8, model);
                    builder = builder_owned;
                } else if (std.mem.eql(u8, action, "AUDIT") and std.mem.eql(u8, verdict, "PASS") and model.len > 0) {
                    const is_self = if (builder) |b| std.mem.eql(u8, model, b) else false;
                    if (!is_self) {
                        const gop = try auditors.getOrPut(try a.dupe(u8, model));
                        if (!gop.found_existing) gop.value_ptr.* = try a.dupe(u8, provider);
                    }
                }
                if (model.len == 0 and std.mem.eql(u8, action, "AUDIT")) {
                    var cm = try newObj(a);
                    try putStr(&cm, a, "verdict", verdict);
                    try putStr(&cm, a, "evidence_ref", textOf(stmt, 4));
                    try checks_arr.append(.{ .object = cm });
                }
            }
        }
        var provider_owned: ?[]u8 = null;
        defer if (provider_owned) |p| a.free(p);
        if (builder) |b| {
            var bm = try newObj(a);
            try putStr(&bm, a, "model", b);
            provider_owned = try providerOfModel(ledger, a, b);
            try putStr(&bm, a, "provider", provider_owned orelse "");
            try dm.put(a, "executor", .{ .object = bm });
        } else {
            try putNull(&dm, a, "executor");
        }
        var aud_arr = try newArr(a);
        var ait = auditors.iterator();
        while (ait.next()) |entry| {
            var am = try newObj(a);
            try putStr(&am, a, "model", entry.key_ptr.*);
            try putStr(&am, a, "provider", entry.value_ptr.*);
            try aud_arr.append(.{ .object = am });
        }
        try dm.put(a, "auditors", .{ .array = aud_arr });
        try dm.put(a, "deterministic_checks", .{ .array = checks_arr });
        try derived_arr.append(.{ .object = dm });
        if (builder_owned) |b| {
            a.free(b);
            builder_owned = null;
        }
    }

    // ── Documento ──
    var root = try newObj(a);
    try putStr(&root, a, "format", "devagents-receipt-v1");
    try root.put(a, "order", .{ .object = order_map });
    try root.put(a, "tasks", .{ .array = tasks_arr });
    try root.put(a, "ledger", .{ .array = ledger_arr });
    try root.put(a, "usage", .{ .array = usage_arr });
    try root.put(a, "derived", .{ .array = derived_arr });
    try putNull(&root, a, "team_file_hash"); // F1.7 aún no existe: se declara null, no se omite.

    // Serialización canónica (sin integrity) → hash → documento final.
    var canon_out: std.Io.Writer.Allocating = .init(a);
    defer canon_out.deinit();
    var canon_js: std.json.Stringify = .{ .writer = &canon_out.writer, .options = .{} };
    try canon_js.write(std.json.Value{ .object = root });
    const canon = canon_out.written();
    const integrity = try sha256Hex(a, canon);

    var out: std.Io.Writer.Allocating = .init(a);
    defer out.deinit();
    var w = &out.writer;
    try w.writeAll(canon[0 .. canon.len - 1]); // sin la '}' final
    try w.print(",\"integrity\":{{\"algo\":\"sha256\",\"hash\":\"{s}\"}}}}", .{integrity});
    return try a.dupe(u8, out.written());
}

fn providerOfModel(ledger: db.Connection, a: std.mem.Allocator, model: []const u8) !?[]u8 {
    const stmt = ledger.prepare("SELECT provider FROM audit_ledger WHERE model_id = ? AND provider != '' LIMIT 1") catch return null;
    defer ledger.finalize(stmt);
    db.bindText(stmt, 1, model) catch return null;
    if (db.c.sqlite3_step(stmt) != db.c.SQLITE_ROW) return null;
    return try a.dupe(u8, textOf(stmt, 0));
}

fn valueAt(obj: std.json.ObjectMap, key: []const u8) ?std.json.Value {
    return obj.get(key);
}

fn strField(v: std.json.Value) []const u8 {
    return switch (v) {
        .string => |s| s,
        else => "",
    };
}

fn intField(v: std.json.Value) i64 {
    return switch (v) {
        .integer => |i| i,
        else => 0,
    };
}

/// Verifica un recibo: JSON bien formado, hash de integridad íntegro y cadena
/// del libro mayor sin rupturas ni filas alteradas. No toca ninguna base de
/// datos: la validez es interna al documento.
pub fn verifyReceipt(a: std.mem.Allocator, text: []const u8) VerifyStatus {
    var parsed = std.json.parseFromSlice(std.json.Value, a, text, .{}) catch return .malformed;
    defer parsed.deinit();
    const root = switch (parsed.value) {
        .object => |o| o,
        else => return .malformed,
    };

    // Integridad: quitar "integrity" y reserializar el resto.
    const integ_v = valueAt(root, "integrity") orelse return .malformed;
    const integ = switch (integ_v) {
        .object => |o| o,
        else => return .malformed,
    };
    const hash_v = valueAt(integ, "hash") orelse return .malformed;
    const expected = strField(hash_v);
    if (expected.len != 64) return .malformed;

    var copy = std.json.ObjectMap.init(a, &.{}, &.{}) catch return .malformed;
    defer copy.deinit(a);
    var it = root.iterator();
    while (it.next()) |e| {
        if (!std.mem.eql(u8, e.key_ptr.*, "integrity")) {
            copy.put(a, e.key_ptr.*, e.value_ptr.*) catch return .malformed;
        }
    }
    var canon_out: std.Io.Writer.Allocating = .init(a);
    defer canon_out.deinit();
    var canon_js: std.json.Stringify = .{ .writer = &canon_out.writer, .options = .{} };
    canon_js.write(std.json.Value{ .object = copy }) catch return .malformed;
    const actual = sha256Hex(a, canon_out.written()) catch return .malformed;
    defer a.free(actual);
    if (!std.mem.eql(u8, actual, expected)) return .integrity_fail;

    // Cadena del libro mayor: cada row_hash = SHA256(prev_hash || contenido)
    // y prev_hash no vacío enlaza con el row_hash de la fila anterior.
    const ledger_v = valueAt(root, "ledger") orelse return .malformed;
    const rows = switch (ledger_v) {
        .array => |arr| arr.items,
        else => return .malformed,
    };
    var last_hash: ?[]const u8 = null;
    var last_buf: [64]u8 = undefined;
    for (rows) |rv| {
        const ro = switch (rv) {
            .object => |o| o,
            else => return .chain_fail,
        };
        const ts = intField(valueAt(ro, "ts") orelse return .chain_fail);
        const kind = strField(valueAt(ro, "subject_kind") orelse return .chain_fail);
        const sid = intField(valueAt(ro, "subject_id") orelse return .chain_fail);
        const oid = intField(valueAt(ro, "order_id") orelse return .chain_fail);
        const action = strField(valueAt(ro, "action") orelse return .chain_fail);
        const verdict = strField(valueAt(ro, "verdict") orelse return .chain_fail);
        const model = strField(valueAt(ro, "model_id") orelse return .chain_fail);
        const provider = strField(valueAt(ro, "provider") orelse return .chain_fail);
        const evid = strField(valueAt(ro, "evidence_ref") orelse return .chain_fail);
        const prev = strField(valueAt(ro, "prev_hash") orelse return .chain_fail);
        const row_hash = strField(valueAt(ro, "row_hash") orelse return .chain_fail);

        if (prev.len > 0) {
            const last = last_hash orelse return .chain_fail;
            if (!std.mem.eql(u8, prev, last)) return .chain_fail;
        }
        var content_buf: std.Io.Writer.Allocating = .init(a);
        defer content_buf.deinit();
        content_buf.writer.print("{d}|{s}|{d}|{d}|{s}|{s}|{s}|{s}|{s}", .{ ts, kind, sid, oid, action, verdict, model, provider, evid }) catch return .chain_fail;
        const prev_opt: ?[]const u8 = if (prev.len > 0) prev else null;
        const recomputed = db.computeRowHash(prev_opt, content_buf.written());
        if (!std.mem.eql(u8, recomputed[0..], row_hash)) return .chain_fail;
        if (row_hash.len > last_buf.len) return .chain_fail;
        @memcpy(last_buf[0..row_hash.len], row_hash);
        last_hash = last_buf[0..row_hash.len];
    }
    return .ok;
}

test "receipt: build + verify ok, byte alterado detectado" {
    var arena_inst = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_inst.deinit();
    const a = arena_inst.allocator();
    var rt = try db.Connection.open(a, ":memory:");
    defer rt.close();
    var lg = try db.Connection.open(a, ":memory:");
    defer lg.close();
    try db.Migrator.init(a).migrate(rt, &db.runtime_schema);
    try db.Migrator.init(a).migrate(lg, &db.ledger_schema);

    try rt.exec("INSERT INTO orders (id, project_id, user_prompt, status, created_at) VALUES (7, 'p', 'haz una cosa', 'done', 100)");
    try rt.exec("INSERT INTO plans (id, order_id, understanding, approved, created_at) VALUES (3, 7, 'plan resumen', 1, 100)");
    try rt.exec("INSERT INTO tasks (id, plan_id, department, task_type, description, status, created_at) VALUES (11, 3, 'core', 'build', 'implementar X', 'done', 100)");
    try rt.exec("INSERT INTO usage_records (order_id, provider, model, prompt_tokens, completion_tokens, total_tokens, timestamp) VALUES (7, 'prov', 'mod', 10, 5, 15, 100)");

    // Fila de ledger con hash real encadenado. computeRowHash ya devuelve los
    // 64 caracteres hex en minúscula (no hay que volver a codificar).
    const h1 = db.computeRowHash(null, "100|task|11|7|BUILD|PASS|mod|prov|ref");
    const h2 = db.computeRowHash(h1[0..], "101|task|11|7|AUDIT|PASS|aud|other|ref");
    const ins = try std.fmt.allocPrint(a, "INSERT INTO audit_ledger (ts, subject_kind, subject_id, order_id, action, verdict, model_id, provider, evidence_ref, prev_hash, row_hash) VALUES " ++
        "(100,'task',11,7,'BUILD','PASS','mod','prov','ref','','{s}')," ++
        "(101,'task',11,7,'AUDIT','PASS','aud','other','ref','{s}','{s}')", .{ h1[0..], h1[0..], h2[0..] });
    defer a.free(ins);
    try lg.exec(ins);

    const receipt = try buildReceipt(a, rt, lg, 7);
    defer a.free(receipt);
    try std.testing.expectEqual(VerifyStatus.ok, verifyReceipt(a, receipt));

    // Un byte alterado en un campo cubierto → integrity_fail.
    const bad = try std.mem.replaceOwned(u8, a, receipt, "implementar X", "implementar Y");
    defer a.free(bad);
    try std.testing.expectEqual(VerifyStatus.integrity_fail, verifyReceipt(a, bad));

    // JSON roto → malformed.
    try std.testing.expectEqual(VerifyStatus.malformed, verifyReceipt(a, "{no json"));
}
