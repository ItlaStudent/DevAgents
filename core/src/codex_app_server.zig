//! Cliente JSON-RPC stdio para `codex app-server` (protocolo v2 de Codex).
//!
//! Ciclo de una orden: initialize → thread/start → turn/start → bombear
//! notificaciones hasta `turn/completed`. Las peticiones del servidor
//! (aprobaciones, elicitation, tool calls) se resuelven en línea; las de
//! aprobación pasan por la misma seam `permission_fn` que ACP, ofreciendo
//! SOLO las opciones accept/decline/cancel — nunca acceptForSession ni
//! enmiendas de política.
//!
//! Los tipos de evento reutilizan `acp_client.SessionEvent`/`UpdateSink`/
//! `PermissionFn` para que el puente de eventos de la orden sea el mismo.

const std = @import("std");
const mcp_client = @import("mcp_client.zig");
const acp_client = @import("acp_client.zig");
const sandbox_mod = @import("sandbox.zig");
const GetTickCount64 = @import("platform.zig").ticks;
const Sleep = @import("platform.zig").sleep;

pub const CodexError = error{
    UnsafeBatchArgument,
    Timeout,
    /// El turno se canceló (G5-11).
    TurnCancelled,
    PermissionViolation,
    RestrictionsUnconfirmed,
    InvalidPermissionProfile,
    OutOfMemory,
    JsonParseError,
    NotConnected,
    ProcessDied,
    SpawnFailed,
    ProtocolError,
    ServerError,
    FsDenied,
    FsError,
    WriteFailed,
};

fn transportErr(e: mcp_client.McpError) CodexError {
    return switch (e) {
        error.UnsafeBatchArgument => error.UnsafeBatchArgument,
        error.Timeout => error.Timeout,
        error.OutOfMemory => error.OutOfMemory,
        error.JsonParseError => error.JsonParseError,
        error.NotConnected => error.NotConnected,
        error.ProcessDied => error.ProcessDied,
        error.SpawnFailed => error.SpawnFailed,
        else => error.ProtocolError,
    };
}

/// Opciones ofrecidas a la seam de gobernanza en cada aprobación. Son las
/// únicas decisiones válidas del protocolo que DevAgents permite: accept,
/// decline y cancel. Jamás acceptForSession ni enmiendas de política.
const APPROVAL_OPTIONS_JSON = "[{\"optionId\":\"accept\",\"kind\":\"allow_once\"},{\"optionId\":\"decline\",\"kind\":\"reject_once\"},{\"optionId\":\"cancel\"}]";
const SHELL_BLOCKED = "comando bloqueado por permisos";
pub const SHELL_VIOLATION = "violación de permisos: Codex ejecutó un comando con la terminal deshabilitada";

/// Sandbox efectivo del hilo y del turno. `read_only` es la planificación
/// (el planificador la pide siempre); `workspace_write` la corrida normal.
pub const SandboxMode = enum { read_only, workspace_write };

pub const CodexAppServer = struct {
    allocator: std.mem.Allocator,
    transport: mcp_client.McpTransport,
    next_id: i64,
    /// Deadline por espera de respuesta (initialize, thread/start, turn/start).
    timeout_ms: u64,
    thread_id: ?[]u8 = null,
    /// Turno en curso (turn/start ya respondió, falta turn/completed).
    active_turn_id: ?[]u8 = null,
    /// Config JSON del thread (p. ej. mcp_servers del puente por orden y
    /// features de la corrida). Objeto JSON crudo ya renderizado; prestado,
    /// no lo libera el cliente.
    config_json: ?[]const u8 = null,
    model: ?[]const u8 = null,
    reasoning_effort: ?[]const u8 = null,
    sandbox: SandboxMode = .workspace_write,
    deny_shell: bool = false,
    pending_file_changes: std.StringHashMapUnmanaged([]u8) = .empty,
    update_sink: acp_client.UpdateSink = .{},
    permission_fn: ?acp_client.PermissionFn = null,
    permission_ctx: ?*anyopaque = null,
    is_cancelled_fn: ?*const fn (?*anyopaque) bool = null,
    cancelled_ctx: ?*anyopaque = null,
    cancelled_local: bool = false,
    turn_deadline: ?u64 = null,
    cancel_since: ?u64 = null,
    /// null hasta que se cierre el transporte; conserva el resultado del árbol.
    stopped: ?bool = null,
    worktree: ?[]const u8 = null,
    /// Margen para que el turno confirme su fin antes de cortar el árbol.
    cancel_grace_ms: u64 = DEFAULT_CANCEL_GRACE_MS,
    /// Último error devuelto por el agente o por el turno (owned).
    last_error: ?[]u8 = null,
    /// Texto del agente acumulado (deltas agentMessage) — declaración.
    agent_text: std.ArrayList(u8) = .empty,
    /// userAgent devuelto por initialize (owned; "" si no vino).
    agent_version: []u8 = &.{},

    pub fn init(allocator: std.mem.Allocator, transport: mcp_client.McpTransport, timeout_ms: u64) CodexAppServer {
        return .{ .allocator = allocator, .transport = transport, .next_id = 1, .timeout_ms = timeout_ms };
    }

    /// Lanza `codex app-server` como hijo por stdio (mismo StdioTransport
    /// que ACP: env saneado del agente, create_no_window, kill al cerrar).
    pub fn connect(allocator: std.mem.Allocator, argv: []const []const u8, cwd: ?[]const u8, timeout_ms: u64) CodexError!CodexAppServer {
        return connectWithEnv(allocator, argv, cwd, timeout_ms, null);
    }

    pub fn connectWithEnv(allocator: std.mem.Allocator, argv: []const []const u8, cwd: ?[]const u8, timeout_ms: u64, env: ?*const std.process.Environ.Map) CodexError!CodexAppServer {
        const tick = @min(timeout_ms, 500);
        const tr = mcp_client.StdioTransport.connectInCwdEnv(allocator, argv, cwd, tick, null, env) catch |e| return transportErr(e);
        return init(allocator, tr, timeout_ms);
    }

    pub fn deinit(self: *CodexAppServer) void {
        if (self.thread_id) |s| self.allocator.free(s);
        if (self.active_turn_id) |s| self.allocator.free(s);
        if (self.agent_version.len > 0) self.allocator.free(self.agent_version);
        self.agent_version = &.{};
        if (self.last_error) |e| self.allocator.free(e);
        self.agent_text.deinit(self.allocator);
        self.clearFileChanges();
        self.pending_file_changes.deinit(self.allocator);
        _ = self.close();
    }

    pub fn close(self: *CodexAppServer) bool {
        if (self.stopped) |stopped| return stopped;
        const stopped = if (self.transport.closeCheckedFn) |closeChecked|
            closeChecked(self.transport.ptr)
        else blk: {
            self.transport.closeFn(self.transport.ptr);
            break :blk true;
        };
        self.stopped = stopped;
        return stopped;
    }

    fn isCancelled(self: *const CodexAppServer) bool {
        if (self.cancelled_local) return true;
        if (self.is_cancelled_fn) |f| return f(self.cancelled_ctx);
        return false;
    }

    fn jsonAlloc(self: *CodexAppServer, comptime fmt: []const u8, args: anytype) CodexError![]u8 {
        return std.fmt.allocPrint(self.allocator, fmt, args) catch return error.OutOfMemory;
    }

    fn stringifyValue(self: *CodexAppServer, v: anytype) CodexError![]u8 {
        var out: std.Io.Writer.Allocating = .init(self.allocator);
        defer out.deinit();
        var js: std.json.Stringify = .{ .writer = &out.writer, .options = .{} };
        js.write(v) catch return error.OutOfMemory;
        return self.allocator.dupe(u8, out.written()) catch return error.OutOfMemory;
    }

    /// Cadena JSON con comillas y escape (para cwd, prompt, ids).
    fn jsonStringAlloc(self: *CodexAppServer, s: []const u8) CodexError![]u8 {
        return self.stringifyValue(s);
    }

    fn writeLine(self: *CodexAppServer, bytes: []const u8) CodexError!void {
        if (self.stopped != null) return error.NotConnected;
        if (self.transport.writeGuardedFn) |writeGuarded| {
            writeGuarded(self.transport.ptr, bytes, .{
                .deadline = self.turn_deadline orelse (GetTickCount64() +| self.timeout_ms),
                .is_cancelled_fn = if (self.turn_deadline != null) self.is_cancelled_fn else null,
                .cancelled_ctx = self.cancelled_ctx,
            }) catch |e| return transportErr(e);
        } else self.transport.writeFn(self.transport.ptr, bytes) catch |e| return transportErr(e);
    }

    fn setLastError(self: *CodexAppServer, msg: []const u8) void {
        const owned = self.allocator.dupe(u8, msg) catch return;
        if (self.last_error) |old| self.allocator.free(old);
        self.last_error = owned;
    }

    // ── Peticiones cliente → app-server ─────────────────────────────────

    /// Envía una petición y bombea hasta la respuesta con ese id. Las
    /// notificaciones y peticiones del servidor se despachan en línea.
    fn request(self: *CodexAppServer, method: []const u8, params_json: []const u8, deadline_ms: u64) CodexError![]u8 {
        const id = self.next_id;
        self.next_id += 1;
        const m_json = try self.jsonStringAlloc(method);
        defer self.allocator.free(m_json);
        const line = try self.jsonAlloc("{{\"jsonrpc\":\"2.0\",\"id\":{d},\"method\":{s},\"params\":{s}}}\n", .{ id, m_json, params_json });
        defer self.allocator.free(line);
        try self.writeLine(line);
        return self.pumpResponse(id, deadline_ms);
    }

    /// Bucle de lectura compartido: despacha peticiones del servidor y
    /// notificaciones; devuelve la respuesta cruda del id pedido.
    fn pumpResponse(self: *CodexAppServer, want_id: i64, deadline_ms: u64) CodexError![]u8 {
        const start = GetTickCount64();
        while (true) {
            try self.checkDeadline(self.turn_deadline orelse (start +| deadline_ms));
            const msg = self.transport.readFn(self.transport.ptr, self.allocator) catch |e| {
                const ae = transportErr(e);
                if (ae == error.Timeout) continue;
                return ae;
            };
            defer self.allocator.free(msg);
            var parsed = std.json.parseFromSlice(std.json.Value, self.allocator, msg, .{}) catch
                return error.ProtocolError;
            defer parsed.deinit();
            if (parsed.value != .object) return error.ProtocolError;
            const obj = parsed.value.object;
            if (!envelopeOk(obj)) return error.ProtocolError;
            const method_v = obj.get("method");
            const id_v = obj.get("id");
            if (method_v) |m| {
                if (m != .string) return error.ProtocolError;
                if (id_v == null) try self.checkShellNotification(m.string, obj.get("params"));
                if (self.turn_deadline != null and self.isCancelled()) continue;
                if (id_v) |iv| {
                    try self.handleServerRequest(iv, m.string, obj.get("params"));
                } else {
                    try self.handleNotification(m.string, obj.get("params"));
                }
                continue;
            }
            if (id_v) |iv| {
                if (idMatches(iv, want_id)) return self.allocator.dupe(u8, msg) catch return error.OutOfMemory;
                continue;
            }
            return error.ProtocolError;
        }
    }

    /// Plazo por defecto de espera tras cancelar (ver `cancel_grace_ms`).
    pub const DEFAULT_CANCEL_GRACE_MS: u64 = 2_000;

    fn checkDeadline(self: *CodexAppServer, deadline: u64) CodexError!void {
        const now = GetTickCount64();
        if (self.turn_deadline != null and self.isCancelled()) {
            self.cancelled_local = true;
            const since = self.cancel_since orelse now;
            self.cancel_since = since;
            if (now - since >= self.cancel_grace_ms) return error.TurnCancelled;
        } else if (now >= deadline) return error.Timeout;
    }

    /// Espera el fin del turno activo y devuelve su status como slice owned.
    fn pumpTurn(self: *CodexAppServer) CodexError![]u8 {
        while (true) {
            try self.checkDeadline(self.turn_deadline.?);
            const msg = self.transport.readFn(self.transport.ptr, self.allocator) catch |e| {
                const ae = transportErr(e);
                if (ae == error.Timeout) continue;
                return ae;
            };
            defer self.allocator.free(msg);
            var parsed = std.json.parseFromSlice(std.json.Value, self.allocator, msg, .{}) catch
                return error.ProtocolError;
            defer parsed.deinit();
            if (parsed.value != .object) return error.ProtocolError;
            const obj = parsed.value.object;
            if (!envelopeOk(obj)) return error.ProtocolError;
            const method_v = obj.get("method");
            const id_v = obj.get("id");
            if (method_v) |m| {
                if (m != .string) return error.ProtocolError;
                if (id_v == null) try self.checkShellNotification(m.string, obj.get("params"));
                if (id_v == null and std.mem.eql(u8, m.string, "turn/completed")) {
                    if (try self.turnCompletedStatus(obj.get("params"))) |status| {
                        if (self.isCancelled()) return error.TurnCancelled;
                        return self.allocator.dupe(u8, status) catch return error.OutOfMemory;
                    }
                } else if (!self.isCancelled()) {
                    if (id_v) |iv| {
                        try self.handleServerRequest(iv, m.string, obj.get("params"));
                    } else {
                        try self.handleNotification(m.string, obj.get("params"));
                    }
                }
                continue;
            }
            if (id_v != null) continue; // respuesta de id ajeno: descartar
            return error.ProtocolError;
        }
    }

    fn idMatches(v: std.json.Value, want: i64) bool {
        return switch (v) {
            .integer => |i| i == want,
            // Ids exactos: un float solo casa si ES el entero pedido
            // (1.9 no puede responder por el id 1 por truncado — G5-06).
            .float => |f| f == @as(f64, @floatFromInt(want)),
            else => false,
        };
    }

    /// Sobre JSON-RPC 2.0 obligatorio: sin `"jsonrpc":"2.0"` el mensaje no
    /// es del protocolo y no puede mover el turno (G5-06).
    /// Sobre del mensaje. Verificado con el binario real codex-cli 0.170.0
    /// (sonda initialize, 30-nov): el app-server responde
    /// `{"id":1,"result":{...}}` y notifica `{"method":...,"params":...}`
    /// SIN campo "jsonrpc". Exigirlo rompía el protocolo real; se acepta
    /// ausente o "2.0" y se rechaza cualquier otro valor.
    fn envelopeOk(obj: std.json.ObjectMap) bool {
        const jr = obj.get("jsonrpc") orelse return true;
        return jr == .string and std.mem.eql(u8, jr.string, "2.0");
    }

    /// ¿Los params pertenecen al hilo/turno activos? Un evento o solicitud
    /// con threadId/turnId ajeno (u otro turno) no debe cerrar el turno en
    /// curso ni abrir una aprobación de otro contexto (G5-06). Los campos
    /// ausentes no contradicen la identidad; los presentes deben ser
    /// string exactos.
    fn activeIdentityOk(self: *const CodexAppServer, params: ?std.json.Value) bool {
        const p = params orelse return true;
        if (p != .object) return true;
        const obj = p.object;
        if (obj.get("threadId")) |tv| {
            const tid = self.thread_id orelse return false;
            if (tv != .string or !std.mem.eql(u8, tv.string, tid)) return false;
        }
        if (obj.get("turnId")) |uv| {
            const active = self.active_turn_id orelse return false;
            if (uv != .string or !std.mem.eql(u8, uv.string, active)) return false;
        }
        return true;
    }

    /// G5-06: identidad OBLIGATORIA para aprobaciones y deltas del turno —
    /// un params sin threadId/turnId (o de otro hilo/turno) no puede abrir
    /// tarjeta ni mover el estado del turno en curso.
    fn activeIdentityStrict(self: *const CodexAppServer, params: ?std.json.Value) bool {
        const p = params orelse return false;
        if (p != .object) return false;
        const obj = p.object;
        const tid = self.thread_id orelse return false;
        const tv = obj.get("threadId") orelse return false;
        if (tv != .string or !std.mem.eql(u8, tv.string, tid)) return false;
        const active = self.active_turn_id orelse return false;
        const uv = obj.get("turnId") orelse return false;
        return uv == .string and std.mem.eql(u8, uv.string, active);
    }

    /// Valida la respuesta JSON-RPC y devuelve el objeto `result` del parse
    /// ya abierto por el llamador (que conserva vivo el `parsed`).
    fn resultObject(self: *CodexAppServer, root: std.json.Value) CodexError!std.json.Value {
        if (root != .object) return error.ProtocolError;
        const obj = root.object;
        if (obj.get("error")) |ev| {
            if (ev == .object) {
                const msg = if (ev.object.get("message")) |m| blk: {
                    if (m == .string) break :blk m.string;
                    break :blk "codex app-server error";
                } else "codex app-server error";
                self.setLastError(msg);
            }
            return error.ServerError;
        }
        const result = obj.get("result") orelse return error.ProtocolError;
        if (result != .object) return error.ProtocolError;
        return result;
    }

    fn parseResponse(self: *CodexAppServer, msg: []const u8) CodexError!std.json.Parsed(std.json.Value) {
        return std.json.parseFromSlice(std.json.Value, self.allocator, msg, .{}) catch error.JsonParseError;
    }

    // ── Ciclo de la orden ────────────────────────────────────────────────

    /// initialize: solo clientInfo; las capacidades de fs/terminal no se
    /// anuncian (Codex no pide fs/* al cliente; el sandbox es suyo).
    pub fn initialize(self: *CodexAppServer) CodexError!void {
        const ver = try self.jsonStringAlloc(@import("root.zig").VERSION);
        defer self.allocator.free(ver);
        const params = try self.jsonAlloc("{{\"clientInfo\":{{\"name\":\"devagents\",\"title\":\"DevAgents\",\"version\":{s}}},\"capabilities\":{{}}}}", .{ver});
        defer self.allocator.free(params);
        const resp = try self.request("initialize", params, self.timeout_ms);
        defer self.allocator.free(resp);
        var parsed = try self.parseResponse(resp);
        defer parsed.deinit();
        const result = try self.resultObject(parsed.value);
        if (result.object.get("userAgent")) |uv| {
            if (uv == .string) {
                if (self.agent_version.len > 0) self.allocator.free(self.agent_version);
                self.agent_version = self.allocator.dupe(u8, uv.string) catch &.{};
            }
        }
    }

    /// thread/start: cwd del worktree, política de aprobación y sandbox del modo pedido
    /// (read-only para planificación, workspace-write para la corrida) y
    /// reviewer "user" (nosotros). `config_json` lleva overrides de config
    /// de Codex (p. ej. mcp_servers del puente por orden y features).
    pub fn threadStart(self: *CodexAppServer, cwd: []const u8) CodexError!void {
        const params = try self.threadParamsJson(cwd, null);
        defer self.allocator.free(params);
        const resp = try self.request("thread/start", params, self.timeout_ms);
        defer self.allocator.free(resp);
        var parsed = try self.parseResponse(resp);
        defer parsed.deinit();
        const result = try self.resultObject(parsed.value);
        try self.confirmRestrictions(result);
        try self.adoptThreadId(result);
    }

    /// thread/resume: reanuda un hilo existente con los mismos ajustes del
    /// arranque (G5-07). La respuesta trae el mismo `thread` que start.
    pub fn threadResume(self: *CodexAppServer, resume_id: []const u8, cwd: []const u8) CodexError!void {
        const rid_json = try self.jsonStringAlloc(resume_id);
        defer self.allocator.free(rid_json);
        const params = try self.threadParamsJson(cwd, rid_json);
        defer self.allocator.free(params);
        const resp = try self.request("thread/resume", params, self.timeout_ms);
        defer self.allocator.free(resp);
        var parsed = try self.parseResponse(resp);
        defer parsed.deinit();
        const result = try self.resultObject(parsed.value);
        try self.confirmRestrictions(result);
        try self.adoptThreadId(result);
    }

    /// Params comunes de thread/start y thread/resume. `resume_id_json` es
    /// la cadena JSON con comillas del hilo a reanudar (null = start).
    fn threadParamsJson(self: *CodexAppServer, cwd: []const u8, resume_id_json: ?[]const u8) CodexError![]u8 {
        const cwd_json = try self.jsonStringAlloc(cwd);
        defer self.allocator.free(cwd_json);
        const sandbox_json = if (self.sandbox == .read_only) "read-only" else "workspace-write";
        var buf: std.Io.Writer.Allocating = .init(self.allocator);
        defer buf.deinit();
        const w = &buf.writer;
        if (resume_id_json) |rid| {
            try w.print("{{\"threadId\":{s},\"cwd\":{s},\"approvalPolicy\":\"{s}\",\"approvalsReviewer\":\"user\",\"sandbox\":\"{s}\"", .{ rid, cwd_json, self.approvalPolicy(), sandbox_json });
        } else {
            try w.print("{{\"cwd\":{s},\"approvalPolicy\":\"{s}\",\"approvalsReviewer\":\"user\",\"sandbox\":\"{s}\"", .{ cwd_json, self.approvalPolicy(), sandbox_json });
        }
        if (self.model) |m| {
            const mj = try self.jsonStringAlloc(m);
            defer self.allocator.free(mj);
            try w.print(",\"model\":{s}", .{mj});
        }
        if (self.config_json) |cfg| try w.print(",\"config\":{s}", .{cfg});
        try w.writeAll("}");
        return self.allocator.dupe(u8, buf.written()) catch return error.OutOfMemory;
    }

    fn confirmRestrictions(self: *const CodexAppServer, result: std.json.Value) CodexError!void {
        if (self.deny_shell or self.sandbox == .read_only) {
            const approval = getStr(result.object, "approvalPolicy") orelse return error.RestrictionsUnconfirmed;
            if (!std.mem.eql(u8, approval, self.approvalPolicy())) return error.RestrictionsUnconfirmed;
        }
        if (self.sandbox != .read_only) return;
        const policy = result.object.get("sandbox") orelse return error.RestrictionsUnconfirmed;
        if (policy != .object) return error.RestrictionsUnconfirmed;
        const kind = getStr(policy.object, "type") orelse return error.RestrictionsUnconfirmed;
        if (!std.mem.eql(u8, kind, "readOnly")) return error.RestrictionsUnconfirmed;
        if (policy.object.get("networkAccess")) |net| {
            if (net != .bool or net.bool) return error.RestrictionsUnconfirmed;
        }
    }

    fn approvalPolicy(self: *const CodexAppServer) []const u8 {
        if (self.sandbox == .read_only) return "never";
        return if (self.deny_shell) "untrusted" else "on-request";
    }

    /// Lee `result.thread.id` de una respuesta de start/resume y lo fija
    /// como hilo activo.
    fn adoptThreadId(self: *CodexAppServer, result: std.json.Value) CodexError!void {
        const thread_v = result.object.get("thread") orelse return error.ProtocolError;
        if (thread_v != .object) return error.ProtocolError;
        const id_v = thread_v.object.get("id") orelse return error.ProtocolError;
        if (id_v != .string or id_v.string.len == 0) return error.ProtocolError;
        const id = try self.allocator.dupe(u8, id_v.string);
        if (self.thread_id) |old| self.allocator.free(old);
        self.thread_id = id;
    }

    /// turn/start + espera de turn/completed. Devuelve el status final del
    /// turno ("completed" | "interrupted" | "failed" | "inProgress"),
    /// slice owned que libera el llamador.
    pub fn runTurn(self: *CodexAppServer, prompt: []const u8, deadline_ms: u64) CodexError![]u8 {
        if (self.stopped != null) return error.NotConnected;
        self.turn_deadline = GetTickCount64() +| deadline_ms;
        defer {
            self.turn_deadline = null;
            self.cancel_since = null;
            if (self.active_turn_id) |id| self.allocator.free(id);
            self.active_turn_id = null;
            self.clearFileChanges();
        }
        return self.runTurnInner(prompt, deadline_ms) catch |e| {
            if (e == error.PermissionViolation) return e;
            if (e != error.TurnCancelled and !self.isCancelled()) return e;
            self.cancelled_local = true;
            _ = self.close();
            return error.TurnCancelled;
        };
    }

    fn runTurnInner(self: *CodexAppServer, prompt: []const u8, deadline_ms: u64) CodexError![]u8 {
        if (self.isCancelled()) return error.TurnCancelled;
        const tid = self.thread_id orelse return error.ProtocolError;
        const tid_json = try self.jsonStringAlloc(tid);
        defer self.allocator.free(tid_json);
        const text_json = try self.jsonStringAlloc(prompt);
        defer self.allocator.free(text_json);
        var buf: std.Io.Writer.Allocating = .init(self.allocator);
        defer buf.deinit();
        const w = &buf.writer;
        // El sandboxPolicy del turno repite el modo del hilo: la
        // planificación viaja en readOnly (G5-04); la corrida normal en
        // workspaceWrite sin red.
        const policy_json = if (self.sandbox == .read_only)
            "{\"type\":\"readOnly\",\"networkAccess\":false}"
        else
            "{\"type\":\"workspaceWrite\",\"networkAccess\":false}";
        try w.print("{{\"threadId\":{s},\"input\":[{{\"type\":\"text\",\"text\":{s}}}],\"approvalPolicy\":\"{s}\",\"sandboxPolicy\":{s}", .{ tid_json, text_json, self.approvalPolicy(), policy_json });
        if (self.model) |m| {
            const mj = try self.jsonStringAlloc(m);
            defer self.allocator.free(mj);
            try w.print(",\"model\":{s}", .{mj});
        }
        if (self.reasoning_effort) |e| {
            const ej = try self.jsonStringAlloc(e);
            defer self.allocator.free(ej);
            try w.print(",\"effort\":{s}", .{ej});
        }
        try w.writeAll("}");
        const resp = try self.request("turn/start", buf.written(), deadline_ms);
        defer self.allocator.free(resp);
        var parsed = try self.parseResponse(resp);
        defer parsed.deinit();
        const result = try self.resultObject(parsed.value);
        const turn_v = result.object.get("turn") orelse return error.ProtocolError;
        if (turn_v != .object) return error.ProtocolError;
        if (self.deny_shell and turnIncludesCommand(turn_v)) return self.shellViolation();
        const id_v = turn_v.object.get("id") orelse return error.ProtocolError;
        if (id_v != .string or id_v.string.len == 0) return error.ProtocolError;
        self.active_turn_id = try self.allocator.dupe(u8, id_v.string);
        // La cancelación deja de escribir en stdin. Si no hay confirmación
        // durante la gracia, runTurn cierra el árbol completo.
        return self.pumpTurn();
    }

    /// Extrae status + error de params de `turn/completed` si el turno
    /// coincide con el activo. null = notificación de otro turno.
    /// G5-06: la identidad es obligatoria — threadId del hilo activo y
    /// turn.id string igual al turno en curso; un id ausente, de otro tipo
    /// o de otro turno NO cierra la corrida.
    fn turnCompletedStatus(self: *CodexAppServer, params: ?std.json.Value) CodexError!?[]const u8 {
        const p = params orelse return null;
        if (p != .object) return null;
        const obj = p.object;
        const tid = self.thread_id orelse return null;
        const tid_v = obj.get("threadId") orelse return null;
        if (tid_v != .string or !std.mem.eql(u8, tid_v.string, tid)) return null;
        const turn_v = obj.get("turn") orelse return null;
        if (turn_v != .object) return null;
        const turn = turn_v.object;
        const id_v = turn.get("id") orelse return null;
        const active = self.active_turn_id orelse return null;
        if (id_v != .string or !std.mem.eql(u8, id_v.string, active)) return null;
        if (turn.get("error")) |ev| {
            if (ev == .object) {
                if (ev.object.get("message")) |m| {
                    if (m == .string) self.setLastError(m.string);
                }
            }
        }
        const status_v = turn.get("status");
        if (status_v) |sv| {
            if (sv == .string) return sv.string;
        }
        return error.ProtocolError;
    }

    // ── Peticiones servidor → cliente ────────────────────────────────────

    fn handleServerRequest(self: *CodexAppServer, id_v: std.json.Value, method: []const u8, params: ?std.json.Value) CodexError!void {
        if (std.mem.eql(u8, method, "item/fileChange/requestApproval")) {
            return self.respondDecision(id_v, self.fileChangeDecision(params));
        }
        if (std.mem.eql(u8, method, "item/commandExecution/requestApproval")) {
            if (self.deny_shell) {
                self.policyWarning(SHELL_BLOCKED);
                return self.respondDecision(id_v, "decline");
            }
            // Una aprobación sin identidad completa o de otro hilo/turno se
            // deniega sin consultar la gobernanza: nunca abre tarjeta ajena
            // ni una tarjeta sin rutas (G5-05/G5-06).
            if (!self.activeIdentityStrict(params))
                return self.respondDecision(id_v, "decline");
            const outcome = self.resolveApproval(params) catch |e| {
                return self.respondError(id_v, -32000, @errorName(e));
            };
            defer self.allocator.free(outcome);
            return self.respondRaw(id_v, try self.jsonAlloc("{{\"decision\":{s}}}", .{outcome}));
        }
        if (std.mem.eql(u8, method, "item/permissions/requestApproval")) {
            if (self.deny_shell) {
                self.policyWarning(SHELL_BLOCKED);
                return self.respondRaw(id_v, try self.allocator.dupe(u8, empty_permissions));
            }
            if (!self.activeIdentityStrict(params))
                return self.respondRaw(id_v, try self.allocator.dupe(u8, empty_permissions));
            const outcome = self.resolvePermissions(params) catch |e| {
                return self.respondError(id_v, if (e == error.InvalidPermissionProfile) -32602 else -32000, @errorName(e));
            };
            // respondRaw toma posesión y libera `outcome`.
            return self.respondRaw(id_v, outcome);
        }
        if (std.mem.eql(u8, method, "item/tool/call")) {
            // DevAgents no expone herramientas dinámicas al agente.
            return self.respondRaw(id_v, try self.allocator.dupe(u8, "{\"contentItems\":[],\"success\":false}"));
        }
        if (std.mem.eql(u8, method, "item/tool/requestUserInput")) {
            return self.respondRaw(id_v, try self.allocator.dupe(u8, "{\"answers\":{}}"));
        }
        if (std.mem.eql(u8, method, "mcpServer/elicitation/request")) {
            return self.respondRaw(id_v, try self.allocator.dupe(u8, "{\"action\":\"decline\"}"));
        }
        const legacy_command = std.mem.eql(u8, method, "execCommandApproval");
        if (legacy_command or std.mem.eql(u8, method, "applyPatchApproval")) {
            if (legacy_command and self.deny_shell) self.policyWarning(SHELL_BLOCKED);
            // ReviewDecision v1 representa el rechazo como un objeto.
            return self.respondRaw(id_v, try self.allocator.dupe(u8, "{\"decision\":{\"denied\":{\"rejection\":\"bloqueado por permisos\"}}}"));
        }
        // account/chatgptAuthTokens/refresh, attestation/generate y demás:
        // el cliente no puede cumplirlas → method not found honesto.
        return self.respondError(id_v, -32601, "method not found");
    }

    fn respondDecision(self: *CodexAppServer, id_v: std.json.Value, decision: []const u8) CodexError!void {
        return self.respondRaw(id_v, try self.jsonAlloc("{{\"decision\":\"{s}\"}}", .{decision}));
    }

    fn respondRaw(self: *CodexAppServer, id_v: std.json.Value, result_json: []u8) CodexError!void {
        defer self.allocator.free(result_json);
        const id_json = try self.stringifyValue(id_v);
        defer self.allocator.free(id_json);
        const line = try self.jsonAlloc("{{\"jsonrpc\":\"2.0\",\"id\":{s},\"result\":{s}}}\n", .{ id_json, result_json });
        defer self.allocator.free(line);
        try self.writeLine(line);
    }

    fn respondError(self: *CodexAppServer, id_v: std.json.Value, code: i64, message: []const u8) CodexError!void {
        const id_json = try self.stringifyValue(id_v);
        defer self.allocator.free(id_json);
        const msg_json = try self.stringifyValue(message);
        defer self.allocator.free(msg_json);
        const line = try self.jsonAlloc("{{\"jsonrpc\":\"2.0\",\"id\":{s},\"error\":{{\"code\":{d},\"message\":{s}}}}}\n", .{ id_json, code, msg_json });
        defer self.allocator.free(line);
        try self.writeLine(line);
    }

    // ── Aprobaciones → seam de gobernanza ────────────────────────────────

    // La tarjeta recibe el comando completo y su directorio de ejecución.
    fn commandToolCallJson(self: *CodexAppServer, p: std.json.ObjectMap) CodexError!?[]u8 {
        const cmd = getStr(p, "command") orelse return null;
        if (cmd.len == 0) return null;
        const cmd_j = try self.jsonStringAlloc(cmd);
        defer self.allocator.free(cmd_j);
        const reason_j = try self.jsonStringAlloc(getStr(p, "reason") orelse "");
        defer self.allocator.free(reason_j);
        if (getStr(p, "cwd")) |cwd| {
            if (cwd.len > 0) {
                const cwd_j = try self.jsonStringAlloc(cwd);
                defer self.allocator.free(cwd_j);
                return try self.jsonAlloc("{{\"kind\":\"execute\",\"title\":{s},\"rawInput\":{{\"command\":{s},\"cwd\":{s}}},\"reason\":{s}}}", .{ cmd_j, cmd_j, cwd_j, reason_j });
            }
        }
        return try self.jsonAlloc("{{\"kind\":\"execute\",\"title\":{s},\"rawInput\":{{\"command\":{s}}},\"reason\":{s}}}", .{ cmd_j, cmd_j, reason_j });
    }

    fn resolveApproval(self: *CodexAppServer, params: ?std.json.Value) CodexError![]u8 {
        if (self.isCancelled()) return self.jsonStringAlloc("cancel");
        if (self.sandbox == .read_only) return self.jsonStringAlloc("decline");
        const p = params orelse return error.ProtocolError;
        if (p != .object) return error.ProtocolError;
        // La tarjeta de comando no representa decisiones de política de red.
        if (p.object.get("networkApprovalContext")) |network| {
            if (network != .null) return self.jsonStringAlloc("decline");
        }

        const tc_json = (try self.commandToolCallJson(p.object)) orelse
            return self.jsonStringAlloc("decline");
        defer self.allocator.free(tc_json);

        return self.jsonStringAlloc(self.permissionDecision(tc_json));
    }

    fn permissionDecision(self: *CodexAppServer, tc_json: []const u8) []const u8 {
        const decision: acp_client.PermissionOutcome = if (self.permission_fn) |f|
            f(self.permission_ctx, self.thread_id orelse "", tc_json, APPROVAL_OPTIONS_JSON) catch .cancelled
        else
            .cancelled;

        return switch (decision) {
            // Sin handler o diálogo cancelado: denegar solo esta acción —
            // el agente puede reintentar o rendirse, el turno continúa.
            .cancelled => "decline",
            .selected => |opt| if (std.mem.eql(u8, opt, "accept") or
                std.mem.eql(u8, opt, "decline") or
                std.mem.eql(u8, opt, "cancel")) opt else "decline",
        };
    }

    fn fileChangeDecision(self: *CodexAppServer, params: ?std.json.Value) []const u8 {
        if (!self.deny_shell or self.sandbox == .read_only or !self.activeIdentityStrict(params)) return "decline";
        const obj = params.?.object;
        if (obj.get("grantRoot")) |root| if (root != .null) return "decline";
        const id = getStr(obj, "itemId") orelse return "decline";
        const entry = self.pending_file_changes.fetchRemove(id) orelse return "decline";
        defer self.allocator.free(entry.key);
        defer self.allocator.free(entry.value);
        return self.permissionDecision(entry.value);
    }

    fn trackFileChange(self: *CodexAppServer, method: []const u8, obj: std.json.ObjectMap) CodexError!void {
        const patch_updated = std.mem.eql(u8, method, "item/fileChange/patchUpdated");
        const completed = std.mem.eql(u8, method, "item/completed");
        const change = if (patch_updated) obj else blk: {
            if (!completed and !std.mem.eql(u8, method, "item/started")) return;
            const item = obj.get("item") orelse return;
            if (item != .object) return;
            if (!std.mem.eql(u8, getStr(item.object, "type") orelse "", "fileChange")) return;
            break :blk item.object;
        };
        const id = getStr(change, if (patch_updated) "itemId" else "id") orelse return;
        if (self.pending_file_changes.fetchRemove(id)) |entry| {
            self.allocator.free(entry.key);
            self.allocator.free(entry.value);
        }
        if (completed or id.len == 0) return;
        const changes = change.get("changes") orelse return;
        if (changes != .array or changes.array.items.len == 0) return;
        const root = self.worktree orelse return;
        var confined = @import("confined_fs.zig").Root.init(self.allocator, root) catch return;
        defer confined.deinit();
        var locations: std.ArrayList(struct { path: []const u8 }) = .empty;
        defer locations.deinit(self.allocator);
        for (changes.array.items) |file| {
            if (file != .object) return;
            const path = getStr(file.object, "path") orelse return;
            if (!fileChangePathAllowed(&confined, path)) return;
            try locations.append(self.allocator, .{ .path = path });
            const kind = file.object.get("kind") orelse return;
            if (kind != .object) return;
            if (kind.object.get("move_path")) |dest| {
                if (dest == .null) continue;
                if (dest != .string or !fileChangePathAllowed(&confined, dest.string)) return;
                try locations.append(self.allocator, .{ .path = dest.string });
            }
        }
        const key = try self.allocator.dupe(u8, id);
        errdefer self.allocator.free(key);
        const value = try self.stringifyValue(.{ .kind = "edit", .title = "Editar archivos", .locations = locations.items, .rawInput = .{ .changes = changes } });
        errdefer self.allocator.free(value);
        try self.pending_file_changes.put(self.allocator, key, value);
    }

    fn fileChangePathAllowed(root: *const @import("confined_fs.zig").Root, path: []const u8) bool {
        const relative = root.relativePath(path) catch return false;
        defer root.allocator.free(relative);
        // Una creación puede tener componentes que aún no existen. Los
        // existentes se abren sin seguir enlaces antes de admitir la ruta.
        const file = root.openMetadata(relative) catch |err| return err == error.FileNotFound;
        file.close(std.Io.Threaded.global_single_threaded.io());
        return true;
    }

    fn clearFileChanges(self: *CodexAppServer) void {
        var entries = self.pending_file_changes.iterator();
        while (entries.next()) |entry| {
            self.allocator.free(entry.key_ptr.*);
            self.allocator.free(entry.value_ptr.*);
        }
        self.pending_file_changes.clearRetainingCapacity();
    }

    const empty_permissions = "{\"permissions\":{\"fileSystem\":null,\"network\":null}}";

    fn resolvePermissions(self: *CodexAppServer, params: ?std.json.Value) CodexError![]u8 {
        const p = params orelse return error.ProtocolError;
        if (p != .object) return error.ProtocolError;
        const profile = p.object.get("permissions") orelse return error.InvalidPermissionProfile;
        var sb = if (self.worktree) |root| sandbox_mod.Sandbox.init(self.allocator, root) catch
            return error.InvalidPermissionProfile else null;
        defer if (sb) |*root| root.deinit();
        if (!permissionsProfileSane(profile, if (sb) |*root| root else null))
            return error.InvalidPermissionProfile;

        // El esquema de Codex solo ofrece turn (también el valor por
        // defecto) y session. Un perfil no vacío ampliaría otras peticiones.
        return self.allocator.dupe(u8, empty_permissions);
    }

    // ── Notificaciones → eventos DevAgents ───────────────────────────────

    fn policyWarning(self: *CodexAppServer, text: []const u8) void {
        if (self.update_sink.func) |f| f(self.update_sink.ctx, &.{
            .kind = .other,
            .variant = "warning",
            .session_id = self.thread_id orelse "",
            .update = .null,
            .text = text,
        });
    }

    fn shellViolation(self: *CodexAppServer) CodexError {
        _ = self.close();
        self.policyWarning(SHELL_VIOLATION);
        return error.PermissionViolation;
    }

    fn isCommandItem(item: std.json.Value) bool {
        return item == .object and std.mem.eql(u8, getStr(item.object, "type") orelse "", "commandExecution");
    }

    fn turnIncludesCommand(turn: std.json.Value) bool {
        if (turn != .object) return false;
        const items = turn.object.get("items") orelse return false;
        if (items != .array) return false;
        for (items.array.items) |item| if (isCommandItem(item)) return true;
        return false;
    }

    fn checkShellNotification(self: *CodexAppServer, method: []const u8, params: ?std.json.Value) CodexError!void {
        if (!self.deny_shell) return;
        // Este proceso es exclusivo de la corrida. La evidencia de ejecución
        // corta el árbol incluso si llegó antes de que turn/start fijara el ID.
        if (std.mem.startsWith(u8, method, "item/commandExecution/") or
            std.mem.startsWith(u8, method, "codex/event/exec_command_") or
            std.mem.eql(u8, method, "codex/event/terminal_interaction") or
            std.mem.eql(u8, method, "command/exec/outputDelta") or
            std.mem.eql(u8, method, "process/outputDelta") or
            std.mem.eql(u8, method, "process/exited")) return self.shellViolation();
        const p = params orelse return;
        if (p != .object) return;
        if (std.mem.eql(u8, method, "item/started") or std.mem.eql(u8, method, "item/completed")) {
            if (p.object.get("item")) |item| if (isCommandItem(item)) return self.shellViolation();
        } else if (std.mem.eql(u8, method, "turn/started") or std.mem.eql(u8, method, "turn/completed")) {
            if (p.object.get("turn")) |turn| if (turnIncludesCommand(turn)) return self.shellViolation();
        } else if (std.mem.eql(u8, method, "hook/started") or std.mem.eql(u8, method, "hook/completed")) {
            const run = p.object.get("run") orelse return;
            if (run != .object or !std.mem.eql(u8, getStr(run.object, "handlerType") orelse "", "command")) return;
            const status = getStr(run.object, "status") orelse return;
            if (!std.mem.eql(u8, status, "blocked")) return self.shellViolation();
        }
    }

    fn handleNotification(self: *CodexAppServer, method: []const u8, params: ?std.json.Value) CodexError!void {
        // Eventos de otro hilo/turno no se republican: no pueden mezclarse
        // con la actividad del turno en curso (G5-06). Los deltas `item/*`
        // además EXIGEN la identidad completa: un delta sin threadId/turnId
        // no puede atribuirse al turno (G5-06).
        const has_delta = if (params) |p| p == .object and p.object.contains("delta") else false;
        if (has_delta or std.mem.startsWith(u8, method, "item/")) {
            if (!self.activeIdentityStrict(params)) return;
        } else if (!self.activeIdentityOk(params)) return;
        var ev = acp_client.SessionEvent{
            .kind = .other,
            .variant = method,
            .session_id = self.thread_id orelse "",
            .update = if (params) |pv| pv else std.json.Value.null,
        };
        if (params) |pv| {
            if (pv == .object) {
                const obj = pv.object;
                if (self.deny_shell and self.sandbox != .read_only and self.active_turn_id != null)
                    try self.trackFileChange(method, obj);
                const delta = getStr(obj, "delta");
                if (delta) |d| ev.text = d;
                if (std.mem.eql(u8, method, "item/agentMessage/delta")) {
                    ev.kind = .content;
                    if (delta) |d| self.agent_text.appendSlice(self.allocator, d) catch {};
                } else if (std.mem.eql(u8, method, "item/commandExecution/outputDelta") or
                    std.mem.eql(u8, method, "item/fileChange/outputDelta") or
                    std.mem.eql(u8, method, "item/mcpToolCall/progress"))
                {
                    ev.kind = .tool;
                } else if (std.mem.eql(u8, method, "item/plan/delta")) {
                    ev.kind = .plan;
                } else if (std.mem.eql(u8, method, "item/reasoning/textDelta") or
                    std.mem.eql(u8, method, "item/reasoning/summaryTextDelta") or
                    std.mem.eql(u8, method, "item/reasoning/summaryPartAdded"))
                {
                    ev.kind = .reasoning;
                    if (ev.text == null) {
                        if (getStr(obj, "text")) |t| ev.text = t;
                    }
                } else if (std.mem.eql(u8, method, "item/started") or
                    std.mem.eql(u8, method, "item/completed"))
                {
                    ev.kind = .tool;
                } else if (std.mem.eql(u8, method, "turn/started") or
                    std.mem.eql(u8, method, "turn/completed") or
                    std.mem.eql(u8, method, "turn/planUpdated"))
                {
                    ev.kind = .session_info;
                } else if (std.mem.eql(u8, method, "thread/tokenUsage/updated")) {
                    ev.kind = .usage;
                } else if (std.mem.eql(u8, method, "error") or
                    std.mem.eql(u8, method, "warning"))
                {
                    ev.kind = .other;
                    if (ev.text == null) {
                        if (getStr(obj, "message")) |m2| ev.text = m2;
                    }
                }
            }
        }
        if (self.update_sink.func) |f| f(self.update_sink.ctx, &ev);
    }
};

fn permissionsProfileSane(v: std.json.Value, sb: ?*const sandbox_mod.Sandbox) bool {
    if (v != .object) return false;
    var fields = v.object.iterator();
    while (fields.next()) |field| {
        const key = field.key_ptr.*;
        const value = field.value_ptr.*;
        if (std.mem.eql(u8, key, "network")) {
            if (value == .null) continue;
            if (value != .object or value.object.count() > 1) return false;
            const enabled = value.object.get("enabled") orelse {
                if (value.object.count() != 0) return false;
                continue;
            };
            if (enabled != .bool and enabled != .null) return false;
        } else if (std.mem.eql(u8, key, "fileSystem")) {
            if (!fileSystemProfileSane(value, sb)) return false;
        } else return false;
    }
    return true;
}

fn fileSystemProfileSane(v: std.json.Value, sb: ?*const sandbox_mod.Sandbox) bool {
    if (v == .null) return true;
    if (v != .object) return false;
    var fields = v.object.iterator();
    while (fields.next()) |field| {
        const key = field.key_ptr.*;
        const value = field.value_ptr.*;
        if (std.mem.eql(u8, key, "globScanMaxDepth")) {
            if (value != .null and (value != .integer or value.integer < 1)) return false;
            continue;
        }
        const entries = std.mem.eql(u8, key, "entries");
        if (!entries and !std.mem.eql(u8, key, "read") and !std.mem.eql(u8, key, "write")) return false;
        if (value == .null) continue;
        if (value != .array) return false;
        for (value.array.items) |item| {
            if (entries) {
                if (item != .object or item.object.count() != 2) return false;
                const access = getStr(item.object, "access") orelse return false;
                if (!std.mem.eql(u8, access, "read") and !std.mem.eql(u8, access, "write") and
                    !std.mem.eql(u8, access, "deny")) return false;
                const path = item.object.get("path") orelse return false;
                if (path != .object or path.object.count() != 2) return false;
                const kind = getStr(path.object, "type") orelse return false;
                if (!std.mem.eql(u8, kind, "path")) return false;
                if (!permissionPathAllowed(sb, getStr(path.object, "path") orelse return false)) return false;
            } else if (item != .string or !permissionPathAllowed(sb, item.string)) return false;
        }
    }
    return true;
}

fn permissionPathAllowed(sandbox: ?*const sandbox_mod.Sandbox, path: []const u8) bool {
    const sb = sandbox orelse return false;
    if (sb.root_canonical == null or !std.fs.path.isAbsolute(path) or std.mem.indexOfScalar(u8, path, 0) != null)
        return false;
    const canonical = sandbox_mod.canonicalizeExisting(sb.allocator, path) orelse return false;
    defer sb.allocator.free(canonical);
    return sb.isAllowed(path) and sb.isAllowed(canonical);
}

fn getStr(obj: std.json.ObjectMap, key: []const u8) ?[]const u8 {
    const v = obj.get(key) orelse return null;
    if (v == .string) return v.string;
    return null;
}

// ── Tests ──────────────────────────────────────────────────────────────
// Transporte scriptado (mismo patrón que acp_client): el "servidor" emite
// líneas precargadas; las escrituras del cliente se graban para aserción.

const ScriptCtx = struct {
    allocator: std.mem.Allocator,
    lines: std.ArrayList([]const u8),
    written: std.ArrayList([]const u8),
    hang_on_empty: bool = false,
    closed: ?*bool = null,
    write_count: ?*usize = null,
    fn write(ctx: *anyopaque, data: []const u8) mcp_client.McpError!void {
        const self: *ScriptCtx = @ptrCast(@alignCast(ctx));
        const copy = self.allocator.dupe(u8, data) catch return error.OutOfMemory;
        self.written.append(self.allocator, copy) catch {
            self.allocator.free(copy);
            return error.OutOfMemory;
        };
    }

    fn read(ctx: *anyopaque, allocator: std.mem.Allocator) mcp_client.McpError![]u8 {
        const self: *ScriptCtx = @ptrCast(@alignCast(ctx));
        if (self.lines.items.len == 0) {
            if (self.hang_on_empty) {
                Sleep(5);
                return error.Timeout;
            }
            return error.ProtocolError;
        }
        const line = self.lines.orderedRemove(0);
        defer self.allocator.free(line);
        return allocator.dupe(u8, line) catch return error.OutOfMemory;
    }

    fn close(ctx: *anyopaque) void {
        const self: *ScriptCtx = @ptrCast(@alignCast(ctx));
        if (self.closed) |value| value.* = true;
        if (self.write_count) |value| value.* = self.written.items.len;
        for (self.lines.items) |l| self.allocator.free(l);
        self.lines.deinit(self.allocator);
        for (self.written.items) |w| self.allocator.free(w);
        self.written.deinit(self.allocator);
        self.allocator.destroy(self);
    }
};

const ScriptTransport = struct {
    transport: mcp_client.McpTransport,
    ctx: *ScriptCtx,
};

fn scripted(allocator: std.mem.Allocator, lines: []const []const u8) !ScriptTransport {
    const ctx = try allocator.create(ScriptCtx);
    ctx.* = .{ .allocator = allocator, .lines = .empty, .written = .empty };
    for (lines) |l| try ctx.lines.append(allocator, try allocator.dupe(u8, l));
    return .{
        .transport = .{ .ptr = ctx, .writeFn = ScriptCtx.write, .readFn = ScriptCtx.read, .closeFn = ScriptCtx.close },
        .ctx = ctx,
    };
}

fn writtenJoined(ctx: *ScriptCtx, allocator: std.mem.Allocator) ![]u8 {
    var out: std.Io.Writer.Allocating = .init(allocator);
    defer out.deinit();
    for (ctx.written.items) |w| out.writer.writeAll(w) catch return error.OutOfMemory;
    return allocator.dupe(u8, out.written());
}

const SinkCollector = struct {
    kinds: std.ArrayList(acp_client.UpdateKind) = .empty,
    texts: std.ArrayList([]const u8) = .empty,
    allocator: std.mem.Allocator,

    fn onEvent(ctx: ?*anyopaque, ev: *const acp_client.SessionEvent) void {
        const self: *SinkCollector = @ptrCast(@alignCast(ctx.?));
        self.kinds.append(self.allocator, ev.kind) catch {};
        if (ev.text) |t| {
            const copy = self.allocator.dupe(u8, t) catch return;
            self.texts.append(self.allocator, copy) catch {
                self.allocator.free(copy);
            };
        }
    }

    fn deinit(self: *SinkCollector) void {
        self.kinds.deinit(self.allocator);
        for (self.texts.items) |t| self.allocator.free(t);
        self.texts.deinit(self.allocator);
    }
};

test "G4-codex G5-06: pending turn start denies approval and discards unbound deltas" {
    const a = std.testing.allocator;
    const st = try scripted(a, &.{
        \\{"id":1,"result":{"thread":{"id":"thread"}}}
        ,
        \\{"id":70,"method":"item/commandExecution/requestApproval","params":{"threadId":"thread","turnId":"forged","command":"git status"}}
        ,
        \\{"method":"item/agentMessage/delta","params":{"threadId":"thread","delta":"unbound"}}
        ,
        \\{"id":2,"result":{"turn":{"id":"turn"}}}
        ,
        \\{"method":"item/agentMessage/delta","params":{"threadId":"thread","turnId":"turn","delta":"bound"}}
        ,
        \\{"method":"turn/completed","params":{"threadId":"thread","turn":{"id":"turn","status":"completed"}}}
        ,
    });
    var client = CodexAppServer.init(a, st.transport, 1000);
    defer client.deinit();
    var cap = CapturePerm{ .allocator = a };
    defer cap.deinit();
    client.permission_fn = CapturePerm.decide;
    client.permission_ctx = &cap;
    try client.threadStart(".");
    const status = try client.runTurn("test", 1000);
    defer a.free(status);
    try std.testing.expectEqual(@as(usize, 0), cap.calls);
    try std.testing.expectEqualStrings("bound", client.agent_text.items);
    const written = try writtenJoined(st.ctx, a);
    defer a.free(written);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"id\":70,\"result\":{\"decision\":\"decline\"}") != null);
}

test "codex app-server: ciclo completo initialize → thread/start → turn" {
    const a = std.testing.allocator;
    const lines = [_][]const u8{
        // initialize → id 1
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"userAgent\":\"codex/0.170.0\"}}",
        // thread/start → id 2
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"thread\":{\"id\":\"th-1\"}}}",
        // turn/start → id 3
        "{\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"turn\":{\"id\":\"tu-1\",\"status\":\"inProgress\"}}}",
        // durante el turno: deltas de mensaje + item started + notificación ruido
        "{\"jsonrpc\":\"2.0\",\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-1\",\"turnId\":\"tu-1\",\"itemId\":\"it-1\",\"delta\":\"Hola \"}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-1\",\"turnId\":\"tu-1\",\"itemId\":\"it-1\",\"delta\":\"mundo\"}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"item/started\",\"params\":{\"threadId\":\"th-1\",\"turnId\":\"tu-1\",\"item\":{\"id\":\"it-2\",\"type\":\"commandExecution\"}}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"account/rateLimits/updated\",\"params\":{}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-1\",\"turn\":{\"id\":\"tu-1\",\"status\":\"completed\"}}}",
    };
    const st = try scripted(a, &lines);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();

    var sink = SinkCollector{ .allocator = a };
    defer sink.deinit();
    client.update_sink = .{ .ctx = &sink, .func = SinkCollector.onEvent };

    try client.initialize();
    try client.threadStart("C:\\\\worktree");
    try std.testing.expectEqualStrings("th-1", client.thread_id.?);

    const status = try client.runTurn("haz algo", 5000);
    defer a.free(status);
    try std.testing.expectEqualStrings("completed", status);
    try std.testing.expectEqualStrings("Hola mundo", client.agent_text.items);

    // Eventos entregados al sink: 2 content + 1 tool (+ruido como other).
    var content_count: usize = 0;
    var tool_count: usize = 0;
    for (sink.kinds.items) |k| {
        switch (k) {
            .content => content_count += 1,
            .tool => tool_count += 1,
            else => {},
        }
    }
    try std.testing.expectEqual(@as(usize, 2), content_count);
    try std.testing.expectEqual(@as(usize, 1), tool_count);

    // Peticiones enviadas: initialize, thread/start, turn/start.
    const written = try writtenJoined(st.ctx, a);
    defer a.free(written);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"method\":\"initialize\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"method\":\"thread/start\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"method\":\"turn/start\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"approvalPolicy\":\"on-request\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"type\":\"workspaceWrite\"") != null);
}

const ApproveAll = struct {
    fn decide(ctx: ?*anyopaque, session_id: []const u8, tool_call_json: []const u8, options_json: []const u8) anyerror!acp_client.PermissionOutcome {
        _ = ctx;
        _ = session_id;
        _ = tool_call_json;
        // Solo accept/decline/cancel pueden venir en options_json.
        if (std.mem.indexOf(u8, options_json, "acceptForSession") != null) return error.BadOptions;
        return .{ .selected = "accept" };
    }
};

test "codex app-server: aprobación de comando → accept del usuario" {
    const a = std.testing.allocator;
    const lines = [_][]const u8{
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}",
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"thread\":{\"id\":\"th-9\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"turn\":{\"id\":\"tu-9\",\"status\":\"inProgress\"}}}",
        // Petición de aprobación del servidor (id propio, no es respuesta).
        "{\"jsonrpc\":\"2.0\",\"id\":\"srv-1\",\"method\":\"item/commandExecution/requestApproval\",\"params\":{\"threadId\":\"th-9\",\"turnId\":\"tu-9\",\"itemId\":\"it-9\",\"command\":\"rm -rf build\",\"reason\":\"limpieza\"}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-9\",\"turn\":{\"id\":\"tu-9\",\"status\":\"completed\"}}}",
    };
    const st = try scripted(a, &lines);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();
    client.permission_fn = ApproveAll.decide;

    try client.initialize();
    try client.threadStart("C:\\\\wt");
    const status = try client.runTurn("borra build", 5000);
    defer a.free(status);
    try std.testing.expectEqualStrings("completed", status);

    const written = try writtenJoined(st.ctx, a);
    defer a.free(written);
    // La respuesta a srv-1 lleva decision accept.
    try std.testing.expect(std.mem.indexOf(u8, written, "\"id\":\"srv-1\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"decision\":\"accept\"") != null);
}

test "codex app-server: sin permission_fn la aprobación se deniega (fail-closed)" {
    const a = std.testing.allocator;
    const lines = [_][]const u8{
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}",
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"thread\":{\"id\":\"th-7\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"turn\":{\"id\":\"tu-7\",\"status\":\"inProgress\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":77,\"method\":\"item/fileChange/requestApproval\",\"params\":{\"threadId\":\"th-7\",\"turnId\":\"tu-7\",\"itemId\":\"it-7\"}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-7\",\"turn\":{\"id\":\"tu-7\",\"status\":\"completed\"}}}",
    };
    const st = try scripted(a, &lines);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();

    try client.initialize();
    try client.threadStart("C:\\\\wt");
    const st3 = try client.runTurn("edita", 5000);
    defer a.free(st3);

    const written = try writtenJoined(st.ctx, a);
    defer a.free(written);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"id\":77") != null);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"decision\":\"decline\"") != null);
}

test "codex app-server: item/tool/call y elicitation se rechazan sin gobernanza extra" {
    const a = std.testing.allocator;
    const lines = [_][]const u8{
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}",
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"thread\":{\"id\":\"th-5\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"turn\":{\"id\":\"tu-5\",\"status\":\"inProgress\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":\"t1\",\"method\":\"item/tool/call\",\"params\":{\"threadId\":\"th-5\",\"turnId\":\"tu-5\",\"itemId\":\"x\"}}",
        "{\"jsonrpc\":\"2.0\",\"id\":\"e1\",\"method\":\"mcpServer/elicitation/request\",\"params\":{\"threadId\":\"th-5\",\"serverName\":\"devagents\"}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-5\",\"turn\":{\"id\":\"tu-5\",\"status\":\"completed\"}}}",
    };
    const st = try scripted(a, &lines);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();

    try client.initialize();
    try client.threadStart("C:\\\\wt");
    const st4 = try client.runTurn("t", 5000);
    defer a.free(st4);

    const written = try writtenJoined(st.ctx, a);
    defer a.free(written);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"success\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"action\":\"decline\"") != null);
}

// ── Pruebas G2 (hallazgos G5-04..G5-07, G5-11) ─────────────────────────

test "G5-04: sandbox read_only viaja en thread/start y turn/start" {
    const a = std.testing.allocator;
    const lines = [_][]const u8{
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}",
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"approvalPolicy\":\"never\",\"sandbox\":{\"type\":\"readOnly\",\"networkAccess\":false},\"thread\":{\"id\":\"th-ro\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"turn\":{\"id\":\"tu-ro\",\"status\":\"inProgress\"}}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-ro\",\"turn\":{\"id\":\"tu-ro\",\"status\":\"completed\"}}}",
    };
    const st = try scripted(a, &lines);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();
    client.sandbox = .read_only;

    try client.initialize();
    try client.threadStart("C:\\wt");
    const status = try client.runTurn("planifica", 5000);
    defer a.free(status);

    const written = try writtenJoined(st.ctx, a);
    defer a.free(written);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"sandbox\":\"read-only\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"type\":\"readOnly\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, written, "workspaceWrite") == null);
}

const CapturePerm = struct {
    calls: usize = 0,
    last_json: std.ArrayList(u8) = .empty,
    allocator: std.mem.Allocator,

    fn decide(ctx: ?*anyopaque, session_id: []const u8, tool_call_json: []const u8, options_json: []const u8) anyerror!acp_client.PermissionOutcome {
        const self: *CapturePerm = @ptrCast(@alignCast(ctx.?));
        _ = session_id;
        _ = options_json;
        self.calls += 1;
        self.last_json.clearRetainingCapacity();
        self.last_json.appendSlice(self.allocator, tool_call_json) catch return error.OutOfMemory;
        return .{ .selected = "accept" };
    }

    fn deinit(self: *CapturePerm) void {
        self.last_json.deinit(self.allocator);
    }
};

test "G5-05: aprobación de comando lleva kind execute y el comando COMPLETO" {
    const a = std.testing.allocator;
    // Comando de >400 bytes: la tarjeta debe enseñarlo entero.
    var cmd_buf: [900]u8 = undefined;
    const cmd = std.fmt.bufPrint(&cmd_buf, "compile --target release --out dist/app with-a-very-long-flag-name-{d:0>700}", .{12345}) catch unreachable;
    const params_tpl = "{{\"threadId\":\"th-c\",\"turnId\":\"tu-c\",\"itemId\":\"it-c\",\"command\":{s},\"reason\":\"compilar\"}}";
    const cmd_j = std.json.Stringify.valueAlloc(a, cmd, .{}) catch unreachable;
    defer a.free(cmd_j);
    const params = std.fmt.allocPrint(a, params_tpl, .{cmd_j}) catch unreachable;
    defer a.free(params);
    var all = std.ArrayList([]const u8).empty;
    defer {
        for (all.items) |l| a.free(l);
        all.deinit(a);
    }
    const l1 = a.dupe(u8, "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}") catch unreachable;
    const l2 = a.dupe(u8, "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"thread\":{\"id\":\"th-c\"}}}") catch unreachable;
    const l3 = a.dupe(u8, "{\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"turn\":{\"id\":\"tu-c\",\"status\":\"inProgress\"}}}") catch unreachable;
    all.append(a, l1) catch unreachable;
    all.append(a, l2) catch unreachable;
    all.append(a, l3) catch unreachable;
    const req_line = std.fmt.allocPrint(a, "{{\"jsonrpc\":\"2.0\",\"id\":\"srv-c\",\"method\":\"item/commandExecution/requestApproval\",\"params\":{s}}}", .{params}) catch unreachable;
    all.append(a, req_line) catch unreachable;
    const done = a.dupe(u8, "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-c\",\"turn\":{\"id\":\"tu-c\",\"status\":\"completed\"}}}") catch unreachable;
    all.append(a, done) catch unreachable;
    const st = try scripted(a, all.items);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();
    var cap = CapturePerm{ .allocator = a };
    defer cap.deinit();
    client.permission_fn = CapturePerm.decide;
    client.permission_ctx = &cap;

    try client.initialize();
    try client.threadStart("C:\\\\wt");
    const status = try client.runTurn("compila", 5000);
    defer a.free(status);
    try std.testing.expectEqual(@as(usize, 1), cap.calls);
    const seen = cap.last_json.items;
    try std.testing.expect(std.mem.indexOf(u8, seen, "\"kind\":\"execute\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, seen, cmd) != null);

    const written = try writtenJoined(st.ctx, a);
    defer a.free(written);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"decision\":\"accept\"") != null);
}

test "G4-codex G5-05: valid profile receives no broader grant; invalid fields are rejected" {
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.createDir(io, "project", .default_dir);
    const root = try tmp.dir.realPathFileAlloc(io, "project", a);
    defer a.free(root);
    const outside = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(outside);

    const fixtures = [_]struct { profile: []const u8, path: ?[]const u8 = null }{
        .{ .profile =
        \\{"fileSystem":{"entries":[{"path":{"type":"path","path":
        , .path = root },
        .{ .profile =
        \\{"fileSystem":{"entries":[{"path":{"type":"path","path":
        , .path = outside },
        .{ .profile =
        \\{"fileSystem":{"write":false}}
        },
        .{ .profile =
        \\{"network":{"enabled":"true"}}
        },
        .{ .profile =
        \\{"fileSystem":{"entries":[{"path":{"type":"glob_pattern","pattern":"**"},"access":"write"}]}}
        },
        .{ .profile =
        \\{"fileSystem":{"entries":[{"path":{"type":"path","path":
        , .path = null },
    };
    var requests: [fixtures.len][]u8 = undefined;
    var built: usize = 0;
    defer for (requests[0..built]) |line| a.free(line);
    for (fixtures, 0..) |fixture, i| {
        const prefix = fixture.profile;
        var profile: []const u8 = prefix;
        const encoded = if (fixture.path) |path| try std.json.Stringify.valueAlloc(a, path, .{}) else null;
        defer if (encoded) |value| a.free(value);
        const access = if (i == fixtures.len - 1) "admin" else "write";
        const json = if (encoded orelse (if (i == fixtures.len - 1) @as(?[]const u8, "\"ignored\"") else null)) |value|
            try std.fmt.allocPrint(a, "{s}{s}}},\"access\":\"{s}\"}}]}},\"network\":{{\"enabled\":true}}}}", .{ prefix, value, access })
        else
            null;
        defer if (json) |value| a.free(value);
        if (json) |value| profile = value;
        requests[i] = try std.fmt.allocPrint(a, "{{\"id\":{d},\"method\":\"item/permissions/requestApproval\",\"params\":{{\"threadId\":\"th\",\"turnId\":\"tu\",\"permissions\":{s}}}}}", .{ i + 70, profile });
        built += 1;
    }
    const st = try scripted(a, &([_][]const u8{
        \\{"id":1,"result":{"thread":{"id":"th"}}}
        ,
        \\{"id":2,"result":{"turn":{"id":"tu"}}}
        ,
    } ++ requests ++ [_][]const u8{
        \\{"method":"turn/completed","params":{"threadId":"th","turn":{"id":"tu","status":"completed"}}}
        ,
    }));
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();
    client.worktree = root;
    var cap = CapturePerm{ .allocator = a };
    defer cap.deinit();
    client.permission_fn = CapturePerm.decide;
    client.permission_ctx = &cap;
    try client.threadStart(root);
    const status = try client.runTurn("test", 5000);
    defer a.free(status);
    try std.testing.expectEqual(@as(usize, 0), cap.calls);
    try std.testing.expect(std.mem.indexOf(u8, st.ctx.written.items[2], CodexAppServer.empty_permissions) != null);
    for (st.ctx.written.items[3..]) |response| {
        try std.testing.expect(std.mem.indexOf(u8, response, "\"code\":-32602") != null);
    }
}

test "G4-codex G5-05: fileChange grantRoot is denied because it expands the session" {
    const a = std.testing.allocator;
    const params = "{\"threadId\":\"th-f\",\"turnId\":\"tu-f\",\"itemId\":\"it-f\",\"grantRoot\":\"src\",\"reason\":\"escritura en proyecto\"}";
    const req_line = std.fmt.allocPrint(a, "{{\"jsonrpc\":\"2.0\",\"id\":\"srv-f\",\"method\":\"item/fileChange/requestApproval\",\"params\":{s}}}", .{params}) catch unreachable;
    defer a.free(req_line);
    const lines = [_][]const u8{
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}",
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"thread\":{\"id\":\"th-f\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"turn\":{\"id\":\"tu-f\",\"status\":\"inProgress\"}}}",
        req_line,
        "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"tu-f\",\"status\":\"completed\"}}}",
    };
    const st = try scripted(a, &lines);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();
    var cap = CapturePerm{ .allocator = a };
    defer cap.deinit();
    client.permission_fn = CapturePerm.decide;
    client.permission_ctx = &cap;

    try client.initialize();
    try client.threadStart("C:\\\\wt");
    const status = try client.runTurn("edita", 5000);
    defer a.free(status);
    try std.testing.expectEqual(@as(usize, 0), cap.calls);
    const written = try writtenJoined(st.ctx, a);
    defer a.free(written);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"id\":\"srv-f\",\"result\":{\"decision\":\"decline\"}") != null);
}

test "G5-06: aprobación con turnId ajeno se deniega sin tarjeta" {
    const a = std.testing.allocator;
    const lines = [_][]const u8{
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}",
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"thread\":{\"id\":\"th-i\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"turn\":{\"id\":\"tu-i\",\"status\":\"inProgress\"}}}",
        // Aprobación de OTRO turno: no debe llegar al permission_fn.
        "{\"jsonrpc\":\"2.0\",\"id\":\"srv-i\",\"method\":\"item/commandExecution/requestApproval\",\"params\":{\"threadId\":\"th-i\",\"turnId\":\"tu-OTRO\",\"itemId\":\"it-i\",\"command\":\"rm -rf /\"}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-i\",\"turn\":{\"id\":\"tu-i\",\"status\":\"completed\"}}}",
    };
    const st = try scripted(a, &lines);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();
    var cap = CapturePerm{ .allocator = a };
    defer cap.deinit();
    client.permission_fn = CapturePerm.decide;
    client.permission_ctx = &cap;

    try client.initialize();
    try client.threadStart("C:\\\\wt");
    const status = try client.runTurn("peligro", 5000);
    defer a.free(status);
    try std.testing.expectEqual(@as(usize, 0), cap.calls);
    const written = try writtenJoined(st.ctx, a);
    defer a.free(written);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"decision\":\"decline\"") != null);
}

test "G5-06: turn/completed sin threadId o con turno ajeno no cierra la corrida" {
    const a = std.testing.allocator;
    const lines = [_][]const u8{
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}",
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"thread\":{\"id\":\"th-t\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"turn\":{\"id\":\"tu-t\",\"status\":\"inProgress\"}}}",
        // completed SIN threadId: no puede cerrar el turno.
        "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"turn\":{\"id\":\"tu-t\",\"status\":\"completed\"}}}",
        // completed de OTRO turno: tampoco.
        "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-t\",\"turn\":{\"id\":\"tu-otro\",\"status\":\"completed\"}}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-t\",\"turnId\":\"tu-t\",\"itemId\":\"it-1\",\"delta\":\"sigo\"}}",
        // completed correcto: sí cierra.
        "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-t\",\"turn\":{\"id\":\"tu-t\",\"status\":\"completed\"}}}",
    };
    const st = try scripted(a, &lines);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();
    var sink = SinkCollector{ .allocator = a };
    defer sink.deinit();
    client.update_sink = .{ .ctx = &sink, .func = SinkCollector.onEvent };

    try client.initialize();
    try client.threadStart("C:\\\\wt");
    const status = try client.runTurn("sigue", 5000);
    defer a.free(status);
    try std.testing.expectEqualStrings("completed", status);
    try std.testing.expectEqualStrings("sigo", client.agent_text.items);
}

test "G5-06: id fraccionario no casa por truncado y jsonrpc ausente es ProtocolError" {
    const a = std.testing.allocator;
    // Respuesta con id 1.9 NO responde al id 1; la buena llega después.
    const lines = [_][]const u8{
        "{\"jsonrpc\":\"2.0\",\"id\":1.9,\"result\":{}}",
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"userAgent\":\"codex/test\"}}",
    };
    const st = try scripted(a, &lines);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();
    try client.initialize();
    try std.testing.expectEqualStrings("codex/test", client.agent_version);

    // jsonrpc distinto de "2.0" no es del protocolo (ausente sí: el
    // binario real 0.170.0 no lo envía — verificado por sonda).
    const bad = [_][]const u8{
        "{\"jsonrpc\":\"1.0\",\"id\":1,\"result\":{}}",
    };
    const st2 = try scripted(a, &bad);
    var client2 = CodexAppServer.init(a, st2.transport, 5000);
    defer client2.deinit();
    try std.testing.expectError(error.ProtocolError, client2.initialize());
}

test "G5-07: thread/resume envía el método y fija el hilo" {
    const a = std.testing.allocator;
    const lines = [_][]const u8{
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}",
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"thread\":{\"id\":\"th-old\"}}}",
    };
    const st = try scripted(a, &lines);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();

    try client.initialize();
    try client.threadResume("th-old", "C:\\\\wt");
    try std.testing.expectEqualStrings("th-old", client.thread_id.?);

    const written = try writtenJoined(st.ctx, a);
    defer a.free(written);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"method\":\"thread/resume\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"threadId\":\"th-old\"") != null);
}

test "G4-codex G5-11: cancellation while turn start has no response closes within grace" {
    const a = std.testing.allocator;
    const st = try scripted(a, &.{
        \\{"id":1,"result":{"thread":{"id":"th"}}}
        ,
    });
    st.ctx.hang_on_empty = true;
    var closed = false;
    st.ctx.closed = &closed;
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();
    try client.threadStart(".");
    client.cancel_grace_ms = 80;
    const start = GetTickCount64();
    var cancel_at = start + 40;
    client.cancelled_ctx = &cancel_at;
    client.is_cancelled_fn = cancelAt;
    try std.testing.expectError(error.TurnCancelled, client.runTurn("test", 3000));
    try std.testing.expect(closed);
    try std.testing.expect(GetTickCount64() - start < 1500);
}

test "G4-codex G5-11: completed after cancellation is cancelled and closes without writing" {
    const a = std.testing.allocator;
    const st = try scripted(a, &.{
        \\{"id":1,"result":{"thread":{"id":"th"}}}
        ,
        \\{"id":2,"result":{"turn":{"id":"tu"}}}
        ,
        \\{"method":"turn/completed","params":{"threadId":"th","turn":{"id":"tu","status":"completed"}}}
        ,
    });
    var closed = false;
    st.ctx.closed = &closed;
    var write_count: usize = 0;
    st.ctx.write_count = &write_count;
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();
    try client.threadStart(".");
    client.cancelled_ctx = st.ctx;
    client.is_cancelled_fn = struct {
        fn check(ctx: ?*anyopaque) bool {
            const script: *ScriptCtx = @ptrCast(@alignCast(ctx.?));
            return script.lines.items.len <= 1;
        }
    }.check;
    try std.testing.expectError(error.TurnCancelled, client.runTurn("test", 3000));
    try std.testing.expect(closed);
    try std.testing.expectEqual(@as(usize, 2), write_count);
}

fn cancelAt(ctx: ?*anyopaque) bool {
    const deadline: *const u64 = @ptrCast(@alignCast(ctx.?));
    return GetTickCount64() >= deadline.*;
}

test "G4-codex G5-11: blocked real stdin tears down child and descendant" {
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const root = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(root);
    const bin = (try @import("headless_adapter.zig").defaultGetEnv(a, "BEATS_TEST_BIN_DIR")) orelse return error.MissingMockBin;
    defer a.free(bin);
    const exe = try std.fs.path.join(a, &.{ bin, "cli-worker-mock" ++ comptime @import("builtin").target.exeFileExt() });
    defer a.free(exe);
    var client = try CodexAppServer.connect(a, &.{ exe, "--headless", "tree-hang" }, root, 5000);
    defer client.deinit();
    const message = try client.transport.readFn(client.transport.ptr, a);
    defer a.free(message);
    const marker = "DESCENDANT_PID=";
    try std.testing.expect(std.mem.startsWith(u8, message, marker));
    const pid = try std.fmt.parseInt(u32, message[marker.len..], 10);

    client.thread_id = try a.dupe(u8, "th");
    const prompt = try a.alloc(u8, 2 * 1024 * 1024);
    defer a.free(prompt);
    @memset(prompt, 'x');
    const start = GetTickCount64();
    var cancel_at = start + 250;
    client.is_cancelled_fn = cancelAt;
    client.cancelled_ctx = &cancel_at;
    try std.testing.expectError(error.TurnCancelled, client.runTurn(prompt, 5000));
    try std.testing.expect(client.stopped orelse false);
    try std.testing.expect(GetTickCount64() - start < 3500);
    try @import("process_tree.zig").expectTestProcessStopped(pid);
}

test "G4-codex G5-04: read-only requires confirmation before adopting a thread" {
    const a = std.testing.allocator;
    for ([_][]const u8{
        \\{"id":1,"result":{"thread":{"id":"wrong"}}}
        ,
        \\{"id":1,"result":{"thread":{"id":"wrong"},"sandbox":{"type":"workspaceWrite"},"approvalPolicy":"never"}}
        ,
        \\{"id":1,"result":{"thread":{"id":"wrong"},"sandbox":{"type":"readOnly","networkAccess":true},"approvalPolicy":"never"}}
        ,
        \\{"id":1,"result":{"thread":{"id":"wrong"},"sandbox":{"type":"readOnly"},"approvalPolicy":"on-request"}}
        ,
    }) |line| {
        const st = try scripted(a, &.{line});
        var client = CodexAppServer.init(a, st.transport, 1000);
        defer client.deinit();
        client.sandbox = .read_only;
        try std.testing.expectError(error.RestrictionsUnconfirmed, client.threadStart("."));
        try std.testing.expect(client.thread_id == null);
    }
}

test "G5-05 (G3): fileChange SIN grantRoot ni rutas se deniega sin tarjeta" {
    const a = std.testing.allocator;
    // Escenario de la revisión: la aprobación de archivo llega sin ruta
    // mostrable; una tarjeta con solo el motivo no puede decidir nada.
    const lines = [_][]const u8{
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}",
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"thread\":{\"id\":\"th-nr\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"turn\":{\"id\":\"tu-nr\",\"status\":\"inProgress\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":\"srv-nr\",\"method\":\"item/fileChange/requestApproval\",\"params\":{\"threadId\":\"th-nr\",\"turnId\":\"tu-nr\",\"itemId\":\"it-nr\",\"reason\":\"escritura\"}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-nr\",\"turn\":{\"id\":\"tu-nr\",\"status\":\"completed\"}}}",
    };
    const st = try scripted(a, &lines);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();
    var cap = CapturePerm{ .allocator = a };
    defer cap.deinit();
    client.permission_fn = CapturePerm.decide;
    client.permission_ctx = &cap;

    try client.initialize();
    try client.threadStart("C:\\wt");
    const status = try client.runTurn("edita", 5000);
    defer a.free(status);
    try std.testing.expectEqual(@as(usize, 0), cap.calls);
    const written = try writtenJoined(st.ctx, a);
    defer a.free(written);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"decision\":\"decline\"") != null);
}

test "G5-05 (G3): perfil de permisos con clave desconocida se deniega sin tarjeta" {
    const a = std.testing.allocator;
    const params = "{\"threadId\":\"th-bad\",\"turnId\":\"tu-bad\",\"itemId\":\"it-bad\",\"permissions\":{\"fileSystem\":{\"read\":[\"C:\\\\x\"]},\"admin\":true},\"reason\":\"todo\"}";
    const req_line = std.fmt.allocPrint(a, "{{\"jsonrpc\":\"2.0\",\"id\":\"srv-bad\",\"method\":\"item/permissions/requestApproval\",\"params\":{s}}}", .{params}) catch unreachable;
    defer a.free(req_line);
    const lines = [_][]const u8{
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}",
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"thread\":{\"id\":\"th-bad\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"turn\":{\"id\":\"tu-bad\",\"status\":\"inProgress\"}}}",
        req_line,
        "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-bad\",\"turn\":{\"id\":\"tu-bad\",\"status\":\"completed\"}}}",
    };
    const st = try scripted(a, &lines);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();
    var cap = CapturePerm{ .allocator = a };
    defer cap.deinit();
    client.permission_fn = CapturePerm.decide;
    client.permission_ctx = &cap;

    try client.initialize();
    try client.threadStart("C:\\wt");
    const status = try client.runTurn("pide todo", 5000);
    defer a.free(status);
    try std.testing.expectEqual(@as(usize, 0), cap.calls);
    const written = try writtenJoined(st.ctx, a);
    defer a.free(written);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"id\":\"srv-bad\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"code\":-32602") != null);
}

test "G5-04: solo lectura deniega una aprobación de comando sin tarjeta" {
    const a = std.testing.allocator;
    const lines = [_][]const u8{
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}",
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"approvalPolicy\":\"never\",\"sandbox\":{\"type\":\"readOnly\"},\"thread\":{\"id\":\"th-ds\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"turn\":{\"id\":\"tu-ds\",\"status\":\"inProgress\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":\"srv-ds\",\"method\":\"item/commandExecution/requestApproval\",\"params\":{\"threadId\":\"th-ds\",\"turnId\":\"tu-ds\",\"itemId\":\"it-ds\",\"command\":\"rm -rf x\",\"cwd\":\"C:\\\\wt\",\"reason\":\"limpieza\"}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-ds\",\"turn\":{\"id\":\"tu-ds\",\"status\":\"completed\"}}}",
    };
    const st = try scripted(a, &lines);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();
    var cap = CapturePerm{ .allocator = a };
    defer cap.deinit();
    client.permission_fn = CapturePerm.decide;
    client.permission_ctx = &cap;
    client.sandbox = .read_only;

    try client.initialize();
    try client.threadStart("C:\\wt");
    const status = try client.runTurn("borra", 5000);
    defer a.free(status);
    // Ni tarjeta ni aceptación: el comando no puede salir por la costura.
    try std.testing.expectEqual(@as(usize, 0), cap.calls);
    const written = try writtenJoined(st.ctx, a);
    defer a.free(written);
    try std.testing.expect(std.mem.indexOf(u8, written, "\"decision\":\"decline\"") != null);
}

test "G5-06 (G3): delta item/* sin threadId/turnId completos no se emite" {
    const a = std.testing.allocator;
    const lines = [_][]const u8{
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}",
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"thread\":{\"id\":\"th-d\"}}}",
        "{\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"turn\":{\"id\":\"tu-d\",\"status\":\"inProgress\"}}}",
        // Delta sin identidad: no se puede atribuir al turno.
        "{\"jsonrpc\":\"2.0\",\"method\":\"item/agentMessage/delta\",\"params\":{\"itemId\":\"it-x\",\"delta\":\"intruso\"}}",
        // Delta de otro turno: tampoco.
        "{\"jsonrpc\":\"2.0\",\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-d\",\"turnId\":\"tu-otro\",\"itemId\":\"it-y\",\"delta\":\"ajeno\"}}",
        // Delta correcto: sí.
        "{\"jsonrpc\":\"2.0\",\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-d\",\"turnId\":\"tu-d\",\"itemId\":\"it-z\",\"delta\":\"mío\"}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-d\",\"turn\":{\"id\":\"tu-d\",\"status\":\"completed\"}}}",
    };
    const st = try scripted(a, &lines);
    var client = CodexAppServer.init(a, st.transport, 5000);
    defer client.deinit();
    var sink = SinkCollector{ .allocator = a };
    defer sink.deinit();
    client.update_sink = .{ .ctx = &sink, .func = SinkCollector.onEvent };

    try client.initialize();
    try client.threadStart("C:\\wt");
    const status = try client.runTurn("filtra", 5000);
    defer a.free(status);
    try std.testing.expectEqualStrings("mío", client.agent_text.items);
    var texts: usize = 0;
    for (sink.texts.items) |t| {
        if (std.mem.eql(u8, t, "intruso") or std.mem.eql(u8, t, "ajeno")) return error.ForeignDeltaEmitted;
        if (std.mem.eql(u8, t, "mío")) texts += 1;
    }
    try std.testing.expectEqual(@as(usize, 1), texts);
}
