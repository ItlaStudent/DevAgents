//! Puente MCP por orden (A2): un servidor HTTP loopback efímero que el
//! `devagents-mcp` del turno llama por stdio. Cada tools/call entra por la
//! misma puerta que las herramientas nativas: `GovernedToolExecutor` con el
//! `browser_service.Service` de la orden, su identidad y los eventos
//! browser.* en la misma tabla `events` que ve la cabina. La aprobación de un
//! sitio nuevo la resuelve el humano en el panel del navegador, igual que con
//! un modelo nativo; aquí nadie puede aprobar por MCP.
//!
//! El Bearer se genera para el puente efímero. Codex, Claude y Gemini headless
//! lo reciben por el entorno del hijo. OpenCode lo recibe dentro de
//! OPENCODE_CONFIG_CONTENT y ACP por JSON-RPC stdio en session/new. El motor
//! usa referencias en argv y en settings.json y omite el valor de sus eventos.

const std = @import("std");
const db = @import("db.zig");
const health = @import("health.zig");
const remote_server = @import("remote_server.zig");
const browser_service = @import("browser_service.zig");
const browser_tools = @import("browser_tools.zig");
const governed_tool_executor = @import("governed_tool_executor.zig");
const executor = @import("executor.zig");
const platform = @import("platform.zig");
const sync = @import("sync.zig");

/// Herramientas confinadas de archivo que el puente expone junto a browser_*:
/// el mismo conjunto que ya gobierna `GovernedToolExecutor` en modo agéntico,
/// menos `run_command`/`process_*`/`ui_action`/`finish`/`delegate_tasks`
/// (la CLI ya tiene su propia terminal y su propio ciclo de vida; la
/// aprobación por comando de éstas pediría una segunda bandeja).
pub const FILE_TOOLS = [_][]const u8{
    governed_tool_executor.READ_FILE_TOOL_NAME,
    governed_tool_executor.LIST_DIR_TOOL_NAME,
    governed_tool_executor.GREP_FILES_TOOL_NAME,
    governed_tool_executor.REPO_SEARCH_TOOL_NAME,
    governed_tool_executor.WRITE_FILE_TOOL_NAME,
    governed_tool_executor.EDIT_FILE_TOOL_NAME,
};

pub fn allowedTool(name: []const u8) bool {
    if (browser_tools.isBrowserTool(name)) return true;
    for (FILE_TOOLS) |t| if (std.mem.eql(u8, t, name)) return true;
    return false;
}

pub const Bridge = struct {
    server: remote_server.Server,
    thread: ?std.Thread = null,
    refs: std.atomic.Value(u32) = .init(1),
    permission_arena: std.heap.ArenaAllocator,
    service: *browser_service.Service,
    events: db.Connection,
    /// La conexión de eventos se ABRE PROPIA sobre la misma ruta: la regla del
    /// motor es un handle sqlite por escritor (los `owned_event_conn` de
    /// live_worker). `:memory:` (tests) no tiene ruta y se usa la prestada.
    owned_events: bool = false,
    borrowed_events_mutex: sync.Mutex = .init(),
    borrowed_events_open: bool = true,
    origin: executor.Origin,
    permission_config: executor.PermissionConfig,
    attempt: std.atomic.Value(u64) = .init(0),
    generation: std.atomic.Value(u64) = .init(0),
    admission: sync.Mutex = .init(),
    active_dispatches: std.atomic.Value(u32) = .init(0),
    suspended: bool = false,
    is_cancelled_fn: ?*const fn (?*anyopaque) bool = null,
    cancelled_ctx: ?*anyopaque = null,
    /// Modo fijado por el motor al arrancar (p. ej. una auditoría). La
    /// petición solo puede endurecerlo, nunca relajarlo: el token viaja en la
    /// configuración de la CLI y quien lo lea podría llamar al puente directo.
    read_only: bool = false,
    deny_shell: bool = false,
    /// G5-03: cota de escritura acumulada del TURNO. Vive en el Bridge (que
    /// dura toda la corrida) y cada ejecutor por llamada la comparte: antes
    /// cada tools/call creaba un ejecutor nuevo y la cota se reiniciaba.
    write_ops_used: std.atomic.Value(usize) = .init(0),
    write_bytes_used: std.atomic.Value(u64) = .init(0),

    pub const Config = struct {
        allocator: std.mem.Allocator,
        /// El servicio de navegador de la orden (el mismo que usan los
        /// workers nativos). El puente hace `retain` al arrancar y `release`
        /// al parar; el servicio puede venir del registry o de un create
        /// suelto, da igual.
        service: *browser_service.Service,
        events: db.Connection,
        origin: executor.Origin = .local,
        permission_config: executor.PermissionConfig = .{},
        /// Cancelación de la orden (token compartido del despacho): una
        /// llamada en vuelo se corta igual que las de los workers nativos.
        is_cancelled_fn: ?*const fn (?*anyopaque) bool = null,
        cancelled_ctx: ?*anyopaque = null,
        /// Solo lectura impuesto por el motor (ver `Bridge.read_only`).
        read_only: bool = false,
        deny_shell: bool = false,
    };

    /// Levanta el listener en 127.0.0.1:<efímero>. `token` sale en claro una
    /// sola vez: el llamador lo pasa por el transporte de la CLI.
    ///
    /// El servidor y la conexión de eventos usan `smp_allocator`: el
    /// allocator del despacho es un arena NO thread-safe y las conexiones
    /// del puente atienden en sus propios hilos.
    pub fn start(cfg: Config, token: *[64]u8) !*Bridge {
        var server = try remote_server.Server.init(std.heap.smp_allocator, "127.0.0.1", 0, null, null, null, token);
        errdefer server.deinit();
        if (cfg.service.connections) |connections| try server.borrowConnections(connections);
        var events = cfg.events;
        var owned_events = false;
        if (cfg.events.path) |p| {
            events = try db.Connection.open(std.heap.smp_allocator, p);
            owned_events = true;
        }
        errdefer if (owned_events) events.close();
        // Las conexiones pueden sobrevivir al allocator de la corrida.
        const a = std.heap.smp_allocator;
        const self = try a.create(Bridge);
        errdefer a.destroy(self);
        var permission_arena = std.heap.ArenaAllocator.init(a);
        errdefer permission_arena.deinit();
        const aa = permission_arena.allocator();
        var permissions = cfg.permission_config;
        inline for (.{ "allow_prefixes", "deny_prefixes", "session_allow" }) |field| {
            const source = @field(permissions, field);
            if (source.len != 0) {
                const copies = try aa.alloc([]const u8, source.len);
                for (source, copies) |prefix, *copy| copy.* = try aa.dupe(u8, prefix);
                @field(permissions, field) = copies;
            }
        }
        cfg.service.retain();
        errdefer cfg.service.release();
        self.* = .{
            .server = server,
            .permission_arena = permission_arena,
            .service = cfg.service,
            .events = events,
            .owned_events = owned_events,
            .origin = cfg.origin,
            .permission_config = permissions,
            .is_cancelled_fn = cfg.is_cancelled_fn,
            .cancelled_ctx = cfg.cancelled_ctx,
            .read_only = cfg.read_only,
            .deny_shell = cfg.deny_shell,
        };
        self.server.dispatch_ctx = self;
        self.server.dispatch_fn = dispatch;
        self.server.admission_generation = &self.generation;
        self.server.connection_lifetime = .{ .ctx = self, .retain = retain, .release = release };
        self.server.threaded_connections = true;
        // Capturas del navegador en base64: muy por encima del tope de 1 MiB
        // del remote API de escritorio. Y una CLI agéntica encadena tools:
        // 120/min del API remoto le cortaría el turno.
        self.server.max_response_limit = 8 * 1024 * 1024;
        // write_file con contenido supera los 8 KiB del API remoto.
        self.server.max_body_limit = remote_server.max_body;
        self.server.rate_limit = 4096;
        // Si el hilo no arranca, los errdefer de arriba ya liberan `self`, el
        // servicio y la conexión: liberarlo aquí también era doble liberación.
        self.thread = try std.Thread.spawn(.{}, serveMain, .{self});
        return self;
    }

    fn serveMain(self: *Bridge) void {
        self.server.serve() catch {};
    }

    /// Puerto efímero asignado por el SO y token de un solo uso (64 hex).
    pub fn url(self: *const Bridge, buf: []u8) []const u8 {
        return std.fmt.bufPrint(buf, "http://127.0.0.1:{d}", .{self.server.port}) catch "";
    }

    /// Plazo para decidir si se puede restaurar y medir el árbol.
    pub const drain_timeout_ms: u64 = 30_000;

    fn retain(ctx: *anyopaque) void {
        const self: *Bridge = @ptrCast(@alignCast(ctx));
        _ = self.refs.fetchAdd(1, .monotonic);
    }

    fn release(ctx: *anyopaque) void {
        const self: *Bridge = @ptrCast(@alignCast(ctx));
        if (self.refs.fetchSub(1, .acq_rel) != 1) return;
        self.server.deinit();
        if (self.owned_events) self.events.close();
        self.service.release();
        self.permission_arena.deinit();
        std.heap.smp_allocator.destroy(self);
    }

    pub fn suspendBridge(self: *Bridge) void {
        self.admission.lock();
        defer self.admission.unlock();
        self.suspended = true;
    }

    pub fn suspendAndDrain(self: *Bridge, timeout_ms: u64) bool {
        self.suspendBridge();
        const deadline = platform.ticks() +| timeout_ms;
        while (self.active_dispatches.load(.acquire) != 0) {
            if (platform.ticks() >= deadline) return false;
            platform.sleep(5);
        }
        return true;
    }

    /// Reabre el puente para el siguiente intento de la misma corrida.
    pub fn resumeBridge(self: *Bridge) void {
        self.admission.lock();
        defer self.admission.unlock();
        if (self.suspended and self.active_dispatches.load(.acquire) == 0) {
            _ = self.generation.fetchAdd(1, .acq_rel);
            self.suspended = false;
        }
    }

    fn admitDispatch(self: *Bridge, generation: u64) bool {
        self.admission.lock();
        defer self.admission.unlock();
        if (self.suspended or generation != self.generation.load(.monotonic)) return false;
        _ = self.active_dispatches.fetchAdd(1, .acq_rel);
        return true;
    }

    pub fn deinit(self: *Bridge) void {
        self.suspendBridge();
        if (!self.owned_events) {
            self.borrowed_events_mutex.lock();
            self.borrowed_events_open = false;
            self.borrowed_events_mutex.unlock();
        }
        self.server.requestStop();
        if (self.thread) |t| t.join();
        self.server.closeListener();
        release(self);
    }
};

const RequestView = struct { method: []const u8, path: []const u8, body: []const u8 };

fn reply(a: std.mem.Allocator, status: u16, body: []const u8) ![]u8 {
    return std.json.Stringify.valueAlloc(a, .{ .status = status, .body = body }, .{});
}

fn dispatch(ctx: ?*anyopaque, a: std.mem.Allocator, request_json: [:0]const u8, generation: u64) anyerror![]u8 {
    const self: *Bridge = @ptrCast(@alignCast(ctx orelse return error.InvalidContext));
    const parsed = std.json.parseFromSlice(RequestView, a, request_json, .{}) catch return reply(a, 400, "{\"error\":\"peticion invalida\"}");
    defer parsed.deinit();
    const req = parsed.value;
    if (!std.mem.eql(u8, req.method, "POST") or !std.mem.eql(u8, req.path, "/tool"))
        return reply(a, 404, "{\"error\":\"ruta no encontrada\"}");
    if (!self.admitDispatch(generation)) return reply(a, 503, "{\"error\":\"el intento de la orden termino\"}");
    defer _ = self.active_dispatches.fetchSub(1, .acq_rel);

    const body = std.json.parseFromSlice(std.json.Value, a, req.body, .{}) catch
        return reply(a, 400, "{\"error\":\"llamada invalida\"}");
    defer body.deinit();
    if (body.value != .object) return reply(a, 400, "{\"error\":\"llamada invalida\"}");
    const tool_name = if (body.value.object.get("tool")) |v| (if (v == .string) v.string else "") else "";
    if (tool_name.len == 0) return reply(a, 400, "{\"error\":\"falta tool\"}");
    if (!allowedTool(tool_name))
        return reply(a, 403, "{\"error\":\"herramienta no permitida en esta superficie\"}");
    if (self.deny_shell and std.mem.startsWith(u8, tool_name, "app_server_"))
        return reply(a, 403, "{\"error\":\"los servidores de aplicacion estan bloqueados por deny_shell\"}");

    // arguments viaja como valor JSON; el ejecutor lo quiere texto.
    const args_text = if (body.value.object.get("arguments")) |v|
        std.json.Stringify.valueAlloc(a, v, .{}) catch return error.OutOfMemory
    else
        try a.dupe(u8, "{}");
    defer a.free(args_text);

    const asked_read_only = if (body.value.object.get("read_only")) |v| v == .bool and v.bool else false;
    const read_only = self.read_only or asked_read_only;
    const attempt = self.attempt.fetchAdd(1, .acq_rel) + 1;
    var tool = governed_tool_executor.GovernedToolExecutor{
        .allocator = a,
        .policy = .{ .workspace_root = self.service.owner.workspace_root, .origin = self.origin },
        .permission_config = self.permission_config,
        .plan_approved = true,
        .agentic = true,
        .read_only = read_only,
        .deny_shell = self.deny_shell,
        .browser = self.service,
        .browser_identity = self.service.identity("external-cli", attempt),
        .browser_event_fn = emitEvent,
        .browser_event_ctx = self,
        .is_cancelled_fn = cancelledFn,
        .cancelled_ctx = self,
        .shared_write_ops = &self.write_ops_used,
        .shared_write_bytes = &self.write_bytes_used,
    };
    defer tool.deinitState(a);
    // `execute` devuelve `self.response` (prestado): NO se libera aquí; lo
    // libera `deinitState`. `reply` copia el cuerpo dentro del sobre.
    const result = governed_tool_executor.GovernedToolExecutor.execute(@ptrCast(&tool), tool_name, args_text) catch |e| {
        if (e == error.OutOfMemory) return e;
        return reply(a, 200, "{\"error\":\"la herramienta gobernada rechazo la llamada\"}");
    };
    return reply(a, 200, result);
}

fn cancelledFn(ptr: ?*anyopaque) bool {
    const self: *Bridge = @ptrCast(@alignCast(ptr.?));
    // deinit suspende bajo este bloqueo antes de devolver el contexto prestado.
    self.admission.lock();
    defer self.admission.unlock();
    if (self.suspended) return true;
    if (self.is_cancelled_fn) |f| return f(self.cancelled_ctx);
    return false;
}

fn emitEvent(ptr: ?*anyopaque, event: browser_service.Event) !void {
    const self: *Bridge = @ptrCast(@alignCast(ptr.?));
    if (event.order_id != self.service.owner.order_id) return error.OrderMismatch;
    // Corre en el hilo de la conexión del puente: allocator thread-safe.
    const a = std.heap.smp_allocator;
    const text = try std.json.Stringify.valueAlloc(a, event, .{});
    defer a.free(text);
    const kind: []const u8 = if (std.mem.eql(u8, event.state, "request"))
        "browser.request.v1"
    else if (std.mem.eql(u8, event.state, "started"))
        "browser.started.v1"
    else if (std.mem.eql(u8, event.state, "completed"))
        "browser.completed.v1"
    else
        "browser.failed.v1";
    if (!self.owned_events) self.borrowed_events_mutex.lock();
    defer if (!self.owned_events) self.borrowed_events_mutex.unlock();
    if (!self.borrowed_events_open) return error.BridgeClosed;
    const stmt = try self.events.prepare("INSERT INTO events (ts, source, kind, payload_json, order_id) VALUES (?, ?, ?, ?, ?)");
    defer self.events.finalize(stmt);
    try db.bindInt(stmt, 1, health.nowMillis(self.events));
    try db.bindText(stmt, 2, "external_mcp");
    try db.bindText(stmt, 3, kind);
    try db.bindText(stmt, 4, text);
    try db.bindInt(stmt, 5, event.order_id);
    if (db.c.sqlite3_step(stmt) != db.c.SQLITE_DONE) return error.EventWriteFailed;
}

// ---------------------------------------------------------------------------
// Cliente del puente (lado devagents-mcp, modo --order-bridge). HTTP/1.1
// mínimo sobre TCP loopback: un POST /tool con Bearer y lectura hasta EOF
// (el servidor cierra la conexión). La URL solo puede ser http://127.0.0.1.
// ---------------------------------------------------------------------------

const is_windows = @import("builtin").os.tag == .windows;
const SOCKET = if (is_windows) usize else std.c.fd_t;
const invalid_socket: SOCKET = if (is_windows) ~@as(usize, 0) else -1;

const WsaData = extern struct { version: u16, high_version: u16, max_sockets: u16, max_udp: u16, vendor: ?*u8, description: [257]u8, status: [129]u8 };
const SockAddr = if (is_windows) extern struct { family: u16 = 2, port: u16, ip: u32 = 0x0100007f, padding: [8]u8 = @splat(0) } else extern struct { family: u16 = 2, port: u16, ip: u32 = 0x0100007f, padding: [8]u8 = @splat(0) };

fn ws2Startup() void {
    if (!is_windows) return;
    var wsa: WsaData = undefined;
    _ = Win.WSAStartup(0x202, &wsa);
}

const Win = struct {
    extern "ws2_32" fn WSAStartup(u16, *WsaData) callconv(.winapi) i32;
    extern "ws2_32" fn WSACleanup() callconv(.winapi) i32;
    extern "ws2_32" fn socket(i32, i32, i32) callconv(.winapi) SOCKET;
    extern "ws2_32" fn connect(SOCKET, *const SockAddr, i32) callconv(.winapi) i32;
    extern "ws2_32" fn send(SOCKET, [*]const u8, i32, i32) callconv(.winapi) i32;
    extern "ws2_32" fn recv(SOCKET, [*]u8, i32, i32) callconv(.winapi) i32;
    extern "ws2_32" fn closesocket(SOCKET) callconv(.winapi) i32;
    extern "ws2_32" fn htons(u16) callconv(.winapi) u16;
};

fn sockSend(fd: SOCKET, bytes: []const u8) !void {
    if (is_windows) {
        var sent: usize = 0;
        while (sent < bytes.len) {
            const n = Win.send(fd, bytes.ptr + sent, @intCast(bytes.len - sent), 0);
            if (n <= 0) return error.SocketFailed;
            sent += @intCast(n);
        }
        return;
    }
    var sent: usize = 0;
    while (sent < bytes.len) {
        const n = std.c.send(fd, bytes.ptr + sent, bytes.len - sent, 0);
        if (n <= 0) return error.SocketFailed;
        sent += @intCast(n);
    }
}

fn sockRecv(fd: SOCKET, buf: []u8) !usize {
    if (is_windows) {
        const n = Win.recv(fd, buf.ptr, @intCast(buf.len), 0);
        if (n <= 0) return error.SocketClosed;
        return @intCast(n);
    }
    const n = std.c.recv(fd, buf.ptr, buf.len, 0);
    if (n <= 0) return error.SocketClosed;
    return @intCast(n);
}

fn sockClose(fd: SOCKET) void {
    if (is_windows) _ = Win.closesocket(fd) else _ = std.c.close(fd);
}

const BridgeResponse = struct { status: u16, body: []u8 };

/// POST /tool al puente. Devuelve el `body` del sobre {"status","body"} — el
/// JSON de resultado de la herramienta gobernada.
pub fn postTool(a: std.mem.Allocator, bridge_url: []const u8, token: []const u8, tool: []const u8, arguments_json: []const u8, read_only: bool) ![]u8 {
    return (try postToolResponse(a, bridge_url, token, tool, arguments_json, read_only)).body;
}

fn postToolResponse(a: std.mem.Allocator, bridge_url: []const u8, token: []const u8, tool: []const u8, arguments_json: []const u8, read_only: bool) !BridgeResponse {
    if (token.len != 64) return error.InvalidBridgeToken;
    const prefix = "http://127.0.0.1:";
    if (!std.mem.startsWith(u8, bridge_url, prefix)) return error.InvalidBridgeUrl;
    const port_text = bridge_url[prefix.len..];
    const port = std.fmt.parseInt(u16, port_text, 10) catch return error.InvalidBridgeUrl;
    if (port == 0) return error.InvalidBridgeUrl;

    // Cuerpo: {"tool":"<nombre>","arguments":<json crudo del cliente>}
    const tool_json = try std.json.Stringify.valueAlloc(a, tool, .{});
    defer a.free(tool_json);
    const payload = try std.fmt.allocPrint(a, "{{\"tool\":{s},\"arguments\":{s},\"read_only\":{s}}}", .{ tool_json, arguments_json, if (read_only) "true" else "false" });
    defer a.free(payload);

    const fd = try connectBridge(port);
    defer sockClose(fd);

    const request_head = try std.fmt.allocPrint(a, "POST /tool HTTP/1.1\r\nHost: 127.0.0.1:{d}\r\nAuthorization: Bearer {s}\r\nContent-Type: application/json\r\nContent-Length: {d}\r\nConnection: close\r\n\r\n", .{ port, token, payload.len });
    defer a.free(request_head);
    try sockSend(fd, request_head);
    try sockSend(fd, payload);
    return readBridgeResponse(a, fd);
}

fn connectBridge(port: u16) !SOCKET {
    ws2Startup();
    const fd = if (is_windows) Win.socket(2, 1, 6) else std.c.socket(2, 1, 6);
    if (fd == invalid_socket) return error.SocketFailed;
    errdefer sockClose(fd);
    var addr: SockAddr = .{ .port = if (is_windows) Win.htons(port) else std.mem.nativeToBig(u16, port) };
    if (is_windows) {
        if (Win.connect(fd, &addr, @sizeOf(SockAddr)) != 0) return error.BridgeUnreachable;
    } else {
        if (std.c.connect(fd, @ptrCast(&addr), @sizeOf(SockAddr)) != 0) return error.BridgeUnreachable;
    }
    return fd;
}

fn readBridgeResponse(a: std.mem.Allocator, fd: SOCKET) !BridgeResponse {
    var response: std.ArrayList(u8) = .empty;
    defer response.deinit(a);
    var buf: [16384]u8 = undefined;
    while (true) {
        const n = sockRecv(fd, &buf) catch |e| {
            if (e == error.SocketClosed) break;
            return e;
        };
        try response.appendSlice(a, buf[0..n]);
        if (response.items.len > 9 * 1024 * 1024) return error.ResponseTooLarge;
    }
    const raw = response.items;
    const split = std.mem.indexOf(u8, raw, "\r\n\r\n") orelse return error.InvalidBridgeResponse;
    const status_line = raw[0..split];
    var words = std.mem.splitScalar(u8, status_line, ' ');
    _ = words.next(); // HTTP/1.1
    const status = std.fmt.parseInt(u16, words.next() orelse return error.InvalidBridgeResponse, 10) catch return error.InvalidBridgeResponse;
    // El cuerpo ES el resultado: el servidor ya desenvolvió el sobre
    // {status,body} del dispatch en el status HTTP y este cuerpo. Un rechazo
    // (herramienta no permitida, token inválido, orden cancelada) llega como
    // JSON {"error":...} y el llamador lo marca isError.
    return .{ .status = status, .body = try a.dupe(u8, raw[split + 4 ..]) };
}

/// Ruta al `devagents-mcp.exe` del mismo directorio que el binario en curso
/// (motor o cabina). Los CLIs la reciben como `command` del servidor MCP del
/// turno; el modo puente se activa por entorno, no por argv.
pub fn mcpServerExePath(a: std.mem.Allocator, io: std.Io) ![]u8 {
    const self_exe = try std.process.executablePathAlloc(io, a);
    defer a.free(self_exe);
    const dir = std.fs.path.dirname(self_exe) orelse return error.ExeDirUnknown;
    return std.fs.path.join(a, &.{ dir, "devagents-mcp.exe" });
}

// ── Tests ──────────────────────────────────────────────────────────────

test "A2 puente: allowedTool solo expone la superficie gobernada" {
    try std.testing.expect(allowedTool("browser_navigate"));
    try std.testing.expect(allowedTool("browser_snapshot"));
    try std.testing.expect(allowedTool("app_server_start"));
    try std.testing.expect(allowedTool("read_file"));
    try std.testing.expect(allowedTool("list_dir"));
    try std.testing.expect(allowedTool("grep_files"));
    try std.testing.expect(allowedTool("repo_search"));
    try std.testing.expect(allowedTool("write_file"));
    try std.testing.expect(allowedTool("edit_file"));
    for ([_][]const u8{ "run_command", "process_logs", "process_stop", "ui_action", "finish", "delegate_tasks", "web_search", "web_fetch", "" }) |bad|
        try std.testing.expect(!allowedTool(bad));
}

test "A2 puente: postTool valida URL y token antes de tocar la red" {
    const a = std.testing.allocator;
    const tok = "0" ** 64;
    try std.testing.expectError(error.InvalidBridgeToken, postTool(a, "http://127.0.0.1:9", "corto", "list_dir", "{}", false));
    try std.testing.expectError(error.InvalidBridgeUrl, postTool(a, "http://192.168.1.1:9", tok, "list_dir", "{}", false));
    try std.testing.expectError(error.InvalidBridgeUrl, postTool(a, "https://127.0.0.1:9", tok, "list_dir", "{}", false));
    try std.testing.expectError(error.InvalidBridgeUrl, postTool(a, "http://127.0.0.1:0", tok, "list_dir", "{}", false));
    try std.testing.expectError(error.InvalidBridgeUrl, postTool(a, "http://127.0.0.1", tok, "list_dir", "{}", false));
}

test "A2 puente E2E: tools/call cruza HTTP+auth y lo gobierna el ejecutor" {
    const a = std.testing.allocator;
    var threaded = std.Io.Threaded.init(a, .{});
    defer threaded.deinit();
    const io = threaded.io();
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const root = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(root);
    try tmp.dir.writeFile(io, .{ .sub_path = "hola.txt", .data = "hola" });
    var conn = try db.Connection.open(a, ":memory:");
    defer conn.close();
    try conn.exec("CREATE TABLE events (ts INTEGER, source TEXT, kind TEXT, payload_json TEXT, order_id INTEGER)");
    const svc = try browser_service.Service.create(a, .{ .order_id = 7, .space_id = 0, .workspace_root = root });
    defer svc.release();
    var token: [64]u8 = undefined;
    const bridge = try Bridge.start(.{ .allocator = a, .service = svc, .events = conn }, &token);
    defer bridge.deinit();
    var url_buf: [64]u8 = undefined;
    const url = try a.dupe(u8, bridge.url(&url_buf));
    defer a.free(url);
    const tok = try a.dupe(u8, token[0..]);
    defer a.free(tok);

    // Herramienta de archivo permitida: el ejecutor gobernado la sirve.
    const out = try postTool(a, url, tok, "list_dir", "{\"path\":\".\"}", false);
    defer a.free(out);
    try std.testing.expect(std.mem.indexOf(u8, out, "hola.txt") != null);

    // Fuera de la superficie: el puente contesta 403 con {"error":...} en el
    // cuerpo (el servidor desenvuelve el sobre {status,body} del dispatch).
    const denied = try postTool(a, url, tok, "run_command", "{\"exe\":\"cmd\"}", false);
    defer a.free(denied);
    try std.testing.expect(std.mem.indexOf(u8, denied, "no permitida") != null);

    // Token incorrecto: el guardia HTTP lo rechaza antes del dispatch con un
    // 401 cuyo cuerpo es {"error":"acceso rechazado"}.
    const bad_tok = try a.dupe(u8, "0" ** 64);
    defer a.free(bad_tok);
    const rejected = try postTool(a, url, bad_tok, "list_dir", "{\"path\":\".\"}", false);
    defer a.free(rejected);
    try std.testing.expect(std.mem.indexOf(u8, rejected, "rechazado") != null);
}

test "A2 puente: el solo lectura del motor no lo relaja la peticion" {
    const a = std.testing.allocator;
    var threaded = std.Io.Threaded.init(a, .{});
    defer threaded.deinit();
    const io = threaded.io();
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const root = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(root);
    var conn = try db.Connection.open(a, ":memory:");
    defer conn.close();
    try conn.exec("CREATE TABLE events (ts INTEGER, source TEXT, kind TEXT, payload_json TEXT, order_id INTEGER)");
    const svc = try browser_service.Service.create(a, .{ .order_id = 8, .space_id = 0, .workspace_root = root });
    defer svc.release();
    var token: [64]u8 = undefined;
    const bridge = try Bridge.start(.{ .allocator = a, .service = svc, .events = conn, .read_only = true }, &token);
    defer bridge.deinit();
    var url_buf: [64]u8 = undefined;
    const url = try a.dupe(u8, bridge.url(&url_buf));
    defer a.free(url);
    const tok = try a.dupe(u8, token[0..]);
    defer a.free(tok);
    // La CLI pide escribir diciendo read_only=false: el puente lo impide.
    const out = try postTool(a, url, tok, "write_file", "{\"path\":\"intruso.txt\",\"content\":\"x\"}", false);
    defer a.free(out);
    try std.testing.expectError(error.FileNotFound, tmp.dir.access(io, "intruso.txt", .{}));
    // Leer sigue permitido.
    const listed = try postTool(a, url, tok, "list_dir", "{\"path\":\".\"}", false);
    defer a.free(listed);
    try std.testing.expect(listed.len > 0);
}

test "G5-03 la cota de escritura del turno se acumula entre llamadas" {
    const a = std.testing.allocator;
    var threaded = std.Io.Threaded.init(a, .{});
    defer threaded.deinit();
    const io = threaded.io();
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const root = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(root);
    var conn = try db.Connection.open(a, ":memory:");
    defer conn.close();
    try conn.exec("CREATE TABLE events (ts INTEGER, source TEXT, kind TEXT, payload_json TEXT, order_id INTEGER)");
    const svc = try browser_service.Service.create(a, .{ .order_id = 9, .space_id = 0, .workspace_root = root });
    defer svc.release();
    var token: [64]u8 = undefined;
    const bridge = try Bridge.start(.{ .allocator = a, .service = svc, .events = conn }, &token);
    defer bridge.deinit();
    var url_buf: [64]u8 = undefined;
    const url = try a.dupe(u8, bridge.url(&url_buf));
    defer a.free(url);
    const tok = try a.dupe(u8, token[0..]);
    defer a.free(tok);

    // TASK_WRITE_MAX_OPS = 64: la llamada 65 debe rechazar por cota. Antes de
    // G5-03 cada dispatch creaba un ejecutor nuevo y la cota volvia a cero,
    // asi que las 65 pasaban.
    var i: usize = 0;
    while (i < 64) : (i += 1) {
        const args = try std.fmt.allocPrint(a, "{{\"path\":\"f{d}.txt\",\"content\":\"x\"}}", .{i});
        defer a.free(args);
        const out = try postTool(a, url, tok, "write_file", args, false);
        defer a.free(out);
        try std.testing.expect(std.mem.indexOf(u8, out, "task_write_limit") == null);
    }
    const over_args = try a.dupe(u8, "{\"path\":\"f64.txt\",\"content\":\"x\"}");
    defer a.free(over_args);
    const over = try postTool(a, url, tok, "write_file", over_args, false);
    defer a.free(over);
    try std.testing.expect(std.mem.indexOf(u8, over, "task_write_limit") != null);
    try std.testing.expectError(error.FileNotFound, tmp.dir.access(io, "f64.txt", .{}));
}

test "G4c I3: suspend/reanudar mantiene el puente e invalida la conexión del intento anterior" {
    const a = std.testing.allocator;
    var threaded = std.Io.Threaded.init(a, .{});
    defer threaded.deinit();
    const io = threaded.io();
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const root = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(root);
    try tmp.dir.writeFile(io, .{ .sub_path = "hola.txt", .data = "hola" });
    var conn = try db.Connection.open(a, ":memory:");
    defer conn.close();
    try conn.exec("CREATE TABLE events (ts INTEGER, source TEXT, kind TEXT, payload_json TEXT, order_id INTEGER)");
    const svc = try browser_service.Service.create(a, .{ .order_id = 11, .space_id = 0, .workspace_root = root });
    defer svc.release();
    var token: [64]u8 = undefined;
    const bridge = try Bridge.start(.{ .allocator = a, .service = svc, .events = conn }, &token);
    defer bridge.deinit();
    var url_buf: [64]u8 = undefined;
    const url = try a.dupe(u8, bridge.url(&url_buf));
    defer a.free(url);
    const tok = try a.dupe(u8, token[0..]);
    defer a.free(tok);

    // Intento 1: el puente sirve.
    const first = try postTool(a, url, tok, "list_dir", "{\"path\":\".\"}", false);
    defer a.free(first);
    try std.testing.expect(std.mem.indexOf(u8, first, "hola.txt") != null);
    try std.testing.expect(bridge.server.waitConnectionsDeadline(2_000));

    // Deja una petición de lectura con el cuerpo pendiente al cambiar de intento.
    const fd = try connectBridge(bridge.server.port);
    defer sockClose(fd);
    const payload = "{\"tool\":\"list_dir\",\"arguments\":{\"path\":\".\"}}";
    const head = try std.fmt.allocPrint(a, "POST /tool HTTP/1.1\r\nHost: 127.0.0.1:{d}\r\nAuthorization: Bearer {s}\r\nContent-Type: application/json\r\nContent-Length: {d}\r\n\r\n", .{ bridge.server.port, token, payload.len });
    defer a.free(head);
    try sockSend(fd, head);
    const accepted_by = platform.ticks() +| 2_000;
    while (bridge.server.active_connections.load(.acquire) != 1 and platform.ticks() < accepted_by) platform.sleep(5);
    try std.testing.expectEqual(@as(u32, 1), bridge.server.active_connections.load(.acquire));

    // Fin del intento: el adaptador solo ENMUDECE (closeOrderBridgeSession →
    // suspendSession), nunca destruye: url, token y servicio siguen vivos.
    bridge.suspendBridge();
    // Con el puente enmudecido las tools/call responden 503: el segundo
    // intento NO puede usarlo hasta reanudar.
    const muted = try postTool(a, url, tok, "list_dir", "{\"path\":\".\"}", false);
    defer a.free(muted);
    // El puente suspendido responde con 503.
    try std.testing.expect(std.mem.indexOf(u8, muted, "\"error\"") != null);

    // Intento 2 (otra cuenta de la rotación): MISMA url y MISMO token, el
    // puente reanuda y vuelve a gobernar.
    bridge.resumeBridge();
    try sockSend(fd, payload);
    const stale = try readBridgeResponse(a, fd);
    defer a.free(stale.body);
    try std.testing.expectEqual(@as(u16, 503), stale.status);
    const second = try postTool(a, url, tok, "list_dir", "{\"path\":\".\"}", false);
    defer a.free(second);
    try std.testing.expect(std.mem.indexOf(u8, second, "hola.txt") != null);
}

test "G4c B2: deny_shell blocks app server tools at HTTP admission and in the executor" {
    const a = std.testing.allocator;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const root = try tmp.dir.realPathFileAlloc(std.testing.io, ".", a);
    defer a.free(root);
    var conn = try db.Connection.open(a, ":memory:");
    defer conn.close();
    const svc = try browser_service.Service.create(a, .{ .order_id = 12, .space_id = 0, .workspace_root = root });
    defer svc.release();
    var token: [64]u8 = undefined;
    const bridge = try Bridge.start(.{ .allocator = a, .service = svc, .events = conn, .deny_shell = true }, &token);
    defer bridge.deinit();
    var url: [64]u8 = undefined;
    const blocked = try postToolResponse(a, bridge.url(&url), &token, "app_server_start", "{}", false);
    defer a.free(blocked.body);
    try std.testing.expectEqual(@as(u16, 403), blocked.status);
    try std.testing.expect(std.mem.indexOf(u8, blocked.body, "deny_shell") != null);

    var tool = governed_tool_executor.GovernedToolExecutor{ .allocator = a, .deny_shell = true };
    defer tool.deinitState(a);
    for ([_][]const u8{ "app_server_start", "app_server_stop", "app_server_logs" }) |name| {
        const output = try governed_tool_executor.GovernedToolExecutor.execute(&tool, name, "{}");
        try std.testing.expect(std.mem.indexOf(u8, output, "\"code\":\"command_denied\"") != null);
    }
    try std.testing.expect(bridge.server.waitConnectionsDeadline(2_000));
}

test "G4 puente: cierre con despacho HTTP vivo y reanudación bloqueada" {
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const root = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(root);
    var conn = try db.Connection.open(a, ":memory:");
    defer conn.close();
    try conn.exec("CREATE TABLE events (ts INTEGER, source TEXT, kind TEXT, payload_json TEXT, order_id INTEGER)");
    const svc = try browser_service.Service.create(a, .{ .order_id = 12, .space_id = 0, .workspace_root = root });
    defer svc.release();
    var token: [64]u8 = undefined;
    const bridge = try Bridge.start(.{ .allocator = a, .service = svc, .events = conn }, &token);
    var owner_live = true;
    defer if (owner_live) bridge.deinit();
    var url_buf: [64]u8 = undefined;
    const url = bridge.url(&url_buf);
    const args = try std.fmt.allocPrint(a, "{{\"session_id\":\"{s}\",\"action\":\"list\"}}", .{svc.session_id});
    defer a.free(args);
    const Client = struct {
        response: anyerror![]u8 = error.NoResponse,

        fn run(self: *@This(), bridge_url: []const u8, bearer: []const u8, json: []const u8) void {
            self.response = postTool(std.testing.allocator, bridge_url, bearer, "browser_tabs", json, false);
        }
    };
    var client: Client = .{};
    defer if (client.response) |body| a.free(body) else |_| {};
    svc.mutex.lock();
    var locked = true;
    const thread = std.Thread.spawn(.{}, Client.run, .{ &client, url, &token, args }) catch |err| {
        svc.mutex.unlock();
        return err;
    };
    defer {
        if (locked) svc.mutex.unlock();
        thread.join();
    }
    const deadline = platform.ticks() +| 2_000;
    while (bridge.active_dispatches.load(.acquire) == 0 and platform.ticks() < deadline) platform.sleep(5);
    try std.testing.expectEqual(@as(u32, 1), bridge.active_dispatches.load(.acquire));
    try std.testing.expectEqual(@as(u32, 2), bridge.refs.load(.acquire));
    try std.testing.expect(!bridge.suspendAndDrain(10));
    bridge.resumeBridge();
    const denied = try postTool(a, url, &token, "list_dir", "{\"path\":\".\"}", false);
    defer a.free(denied);
    try std.testing.expect(std.mem.indexOf(u8, denied, "la orden termino") != null);

    bridge.deinit();
    owner_live = false;
    try std.testing.expectEqual(@as(u32, 1), bridge.refs.load(.acquire));
    svc.mutex.unlock();
    locked = false;
    const release_deadline = platform.ticks() +| 3_000;
    while (svc.refs.load(.acquire) != 1 and platform.ticks() < release_deadline) platform.sleep(5);
    try std.testing.expectEqual(@as(u32, 1), svc.refs.load(.acquire));
}
