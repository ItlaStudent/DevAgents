//! F2.2: registro ACP oficial — listar agentes, bajar el
//! binario de la plataforma con SHA-256 verificado ANTES de instalarlo y
//! dejarlo listo para `acp_client.connect` (que ya gobierna el protocolo).
//!
//! Esquema del registro (cdn.agentclientprotocol.com/registry/v1/latest):
//!   { version, agents: [{ id, name, version, description, repository,
//!     license, distribution: { binary: { "<os>-<arch>": { archive, cmd,
//!     args?, sha256 } }, npx: { package, args?, env? } } }] }
//!
//! La verificación es fail-closed: sin `sha256` en la entrada del registro,
//! sin coincidencia de huella o sin `cmd` resoluble tras extraer, no hay
//! instalación. La extracción usa `tar` del sistema (bsdtar en Windows lee
//! .zip y .tar.gz); es inyectable en pruebas.

const std = @import("std");
const updater = @import("updater.zig");
const headless_adapter = @import("headless_adapter.zig");
const builtin = @import("builtin");

pub const REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
pub const MAX_REGISTRY_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_ARCHIVE_BYTES: usize = 512 * 1024 * 1024;

pub const BinaryDist = struct {
    platform: []const u8,
    archive: []const u8,
    cmd: []const u8,
    args: []const []const u8,
    sha256: []const u8,

    pub fn deinit(self: *BinaryDist, a: std.mem.Allocator) void {
        a.free(self.platform);
        a.free(self.archive);
        a.free(self.cmd);
        for (self.args) |s| a.free(s);
        a.free(self.args);
        a.free(self.sha256);
        self.* = undefined;
    }
};

pub const NpxDist = struct {
    package: []const u8,
    args: []const []const u8,

    pub fn deinit(self: *NpxDist, a: std.mem.Allocator) void {
        a.free(self.package);
        for (self.args) |s| a.free(s);
        a.free(self.args);
        self.* = undefined;
    }
};

pub const Agent = struct {
    id: []const u8,
    name: []const u8,
    version: []const u8,
    description: []const u8 = "",
    repository: []const u8 = "",
    license: []const u8 = "",
    binaries: []BinaryDist = &.{},
    npx: ?NpxDist = null,

    pub fn deinit(self: *Agent, a: std.mem.Allocator) void {
        a.free(self.id);
        a.free(self.name);
        a.free(self.version);
        a.free(self.description);
        a.free(self.repository);
        a.free(self.license);
        for (self.binaries) |*b| b.deinit(a);
        if (self.binaries.len > 0) a.free(self.binaries);
        if (self.npx) |*n| n.deinit(a);
        self.* = undefined;
    }
};

pub const Registry = struct {
    agents: []Agent,

    pub fn deinit(self: *Registry, a: std.mem.Allocator) void {
        for (self.agents) |*g| g.deinit(a);
        a.free(self.agents);
        self.* = undefined;
    }

    pub fn find(self: *const Registry, id: []const u8) ?*const Agent {
        for (self.agents) |*g| {
            if (std.mem.eql(u8, g.id, id)) return g;
        }
        return null;
    }
};

fn optStr(a: std.mem.Allocator, obj: std.json.ObjectMap, key: []const u8) ![]const u8 {
    const v = obj.get(key) orelse return a.dupe(u8, "");
    return switch (v) {
        .string => |t| a.dupe(u8, t),
        else => a.dupe(u8, ""),
    };
}

fn optStrList(a: std.mem.Allocator, v: ?std.json.Value) ![]const []const u8 {
    const items = if (v) |x| switch (x) {
        .array => |arr| arr.items,
        else => return a.alloc([]const u8, 0),
    } else return a.alloc([]const u8, 0);
    const out = try a.alloc([]const u8, items.len);
    for (items, 0..) |item, i| {
        out[i] = switch (item) {
            .string => |t| try a.dupe(u8, t),
            else => try a.dupe(u8, ""),
        };
    }
    return out;
}

fn parseBinaryDist(a: std.mem.Allocator, platform: []const u8, v: std.json.Value) !BinaryDist {
    if (v != .object) return error.InvalidRegistry;
    const obj = v.object;
    // sha256 es OBLIGATORIO: sin huella publicada no hay instalación
    // verificable y la entrada no sirve para el canal binario.
    const sha = obj.get("sha256") orelse return error.MissingSha256;
    const sha_s = switch (sha) {
        .string => |t| t,
        else => return error.InvalidRegistry,
    };
    if (sha_s.len != 64) return error.InvalidRegistry;
    for (sha_s) |c| {
        if (!std.ascii.isHex(c)) return error.InvalidRegistry;
    }
    return .{
        .platform = try a.dupe(u8, platform),
        .archive = try optStr(a, obj, "archive"),
        .cmd = try optStr(a, obj, "cmd"),
        .args = try optStrList(a, obj.get("args")),
        .sha256 = try a.dupe(u8, sha_s),
    };
}

/// Parsea el JSON del registro oficial. Un agente cuya entrada `binary` no
/// tiene sha256 válido para alguna plataforma simplemente no lista esa
/// plataforma (fail-closed por plataforma, no por agente).
pub fn parseRegistry(a: std.mem.Allocator, text: []const u8) !Registry {
    var parsed = std.json.parseFromSlice(std.json.Value, a, text, .{}) catch return error.InvalidRegistry;
    defer parsed.deinit();
    if (parsed.value != .object) return error.InvalidRegistry;
    const agents_v = parsed.value.object.get("agents") orelse return error.InvalidRegistry;
    const arr = switch (agents_v) {
        .array => |x| x.items,
        else => return error.InvalidRegistry,
    };
    var agents = std.ArrayList(Agent).empty;
    errdefer {
        for (agents.items) |*g| g.deinit(a);
        agents.deinit(a);
    }
    for (arr) |item| {
        if (item != .object) return error.InvalidRegistry;
        var agent = Agent{
            .id = try optStr(a, item.object, "id"),
            .name = try optStr(a, item.object, "name"),
            .version = try optStr(a, item.object, "version"),
            .description = try optStr(a, item.object, "description"),
            .repository = try optStr(a, item.object, "repository"),
            .license = try optStr(a, item.object, "license"),
        };
        errdefer agent.deinit(a);
        if (agent.id.len == 0 or agent.version.len == 0) return error.InvalidRegistry;
        if (item.object.get("distribution")) |dist| {
            if (dist == .object) {
                if (dist.object.get("binary")) |bin| {
                    if (bin == .object) {
                        var bins = std.ArrayList(BinaryDist).empty;
                        errdefer {
                            for (bins.items) |*b| b.deinit(a);
                            bins.deinit(a);
                        }
                        var it = bin.object.iterator();
                        while (it.next()) |kv| {
                            const bd = parseBinaryDist(a, kv.key_ptr.*, kv.value_ptr.*) catch |e| switch (e) {
                                // Sin sha256 válido esa plataforma no es
                                // instalable: se omite, no se aborta el agente.
                                error.MissingSha256, error.InvalidRegistry => continue,
                                else => return e,
                            };
                            bins.append(a, bd) catch |e| {
                                var leaked = bd;
                                leaked.deinit(a);
                                return e;
                            };
                        }
                        agent.binaries = try bins.toOwnedSlice(a);
                    }
                }
                if (dist.object.get("npx")) |npx| {
                    if (npx == .object) {
                        agent.npx = .{
                            .package = try optStr(a, npx.object, "package"),
                            .args = try optStrList(a, npx.object.get("args")),
                        };
                    }
                }
            }
        }
        try agents.append(a, agent);
    }
    return .{ .agents = try agents.toOwnedSlice(a) };
}

/// Plataforma binaria de este equipo tal como la nombra el registro:
/// `windows-x86_64`, `linux-x86_64`, `linux-x86_64-musl`, `darwin-aarch64`…
/// En Linux `-musl` va primero: el binario estático arranca en cualquier
/// sitio; la variante dinámica es el fallback.
pub fn platformKeys() []const []const u8 {
    return switch (builtin.os.tag) {
        .windows => if (builtin.cpu.arch == .aarch64) &.{"windows-aarch64"} else &.{"windows-x86_64"},
        .linux => if (builtin.cpu.arch == .aarch64) &.{ "linux-aarch64-musl", "linux-aarch64" } else &.{ "linux-x86_64-musl", "linux-x86_64" },
        .macos => if (builtin.cpu.arch == .aarch64) &.{"darwin-aarch64"} else &.{"darwin-x86_64"},
        else => &.{},
    };
}

/// Elige la entrada binaria para este equipo. `prefer` (opcional) fuerza una
/// plataforma concreta del registro (p.ej. "linux-x86_64").
pub fn binaryDistFor(agent: *const Agent, prefer: ?[]const u8) ?*const BinaryDist {
    if (prefer) |p| {
        for (agent.binaries) |*b| {
            if (std.mem.eql(u8, b.platform, p)) return b;
        }
        return null;
    }
    for (platformKeys()) |k| {
        for (agent.binaries) |*b| {
            if (std.mem.eql(u8, b.platform, k)) return b;
        }
    }
    return null;
}

/// Resultado de una instalación verificada.
pub const Installed = struct {
    agent_id: []const u8,
    version: []const u8,
    platform: []const u8,
    dir: []const u8,
    /// argv listo para `acp_client.connect` (cmd + args del registro).
    argv: []const []const u8,

    pub fn deinit(self: *Installed, a: std.mem.Allocator) void {
        a.free(self.agent_id);
        a.free(self.version);
        a.free(self.platform);
        a.free(self.dir);
        for (self.argv) |s| a.free(s);
        a.free(self.argv);
        self.* = undefined;
    }
};

fn registryCachePath(a: std.mem.Allocator, data_dir: []const u8) ![]u8 {
    return std.fs.path.join(a, &.{ data_dir, "acp-registry.json" });
}

/// Lee el registro cacheado en `<data_dir>/acp-registry.json`; null si no hay.
pub fn loadCached(a: std.mem.Allocator, data_dir: []const u8) !?Registry {
    var threaded = std.Io.Threaded.init(a, .{});
    defer threaded.deinit();
    const io = threaded.io();
    const path = try registryCachePath(a, data_dir);
    defer a.free(path);
    const text = std.Io.Dir.cwd().readFileAlloc(io, path, a, .limited(MAX_REGISTRY_BYTES)) catch |e| switch (e) {
        error.FileNotFound => return null,
        else => return e,
    };
    defer a.free(text);
    return try parseRegistry(a, text);
}

/// Baja el registro y lo cachea. Devuelve el registro parseado.
pub fn refresh(a: std.mem.Allocator, data_dir: []const u8, fetch: updater.FetchFn, fetch_ctx: ?*anyopaque) !Registry {
    var threaded = std.Io.Threaded.init(a, .{});
    defer threaded.deinit();
    const io = threaded.io();
    const resp = try fetch(fetch_ctx, a, REGISTRY_URL, .api, MAX_REGISTRY_BYTES);
    defer a.free(resp.body);
    if (resp.status != 200) return error.RegistryHttp;
    var reg = try parseRegistry(a, resp.body);
    errdefer reg.deinit(a);
    // Cachear el texto crudo para `loadCached` (re-parsear JSON es más
    // barato que re-serializar los Agents, que son copias propias).
    const path = try registryCachePath(a, data_dir);
    defer a.free(path);
    std.Io.Dir.cwd().writeFile(io, .{ .sub_path = path, .data = resp.body }) catch {};
    return reg;
}

/// Extrae el archivo con `tar` del sistema en `dest`. Inyectable en pruebas.
pub const ExtractFn = *const fn (a: std.mem.Allocator, archive: []const u8, dest: []const u8) anyerror!void;

pub fn extractWithTar(a: std.mem.Allocator, archive: []const u8, dest: []const u8) !void {
    var cap = try headless_adapter.defaultCapture(a, &.{ "tar", "-xf", archive, "-C", dest }, null);
    defer cap.deinit(a);
    if (cap.exit_code != 0) return error.ExtractFailed;
}

/// Sonda inyectable de `npx` (las pruebas no dependen del Node del equipo).
pub const NpxProbeFn = *const fn (a: std.mem.Allocator) anyerror!bool;
var npx_probe_override: ?NpxProbeFn = null;

pub fn setNpxProbeForTest(probe: ?NpxProbeFn) void {
    npx_probe_override = probe;
}

/// `npx --version` por el mismo capture Win32 que `tar`: en Windows `npx`
/// es un .cmd y CreateProcess no lo ejecuta directo — hace falta cmd.exe.
fn npxAvailable(a: std.mem.Allocator) bool {
    if (npx_probe_override) |probe| return probe(a) catch false;
    const argv: []const []const u8 = if (builtin.os.tag == .windows)
        &.{ "cmd.exe", "/d", "/c", "npx", "--version" }
    else
        &.{ "npx", "--version" };
    var cap = headless_adapter.defaultCapture(a, argv, null) catch return false;
    defer cap.deinit(a);
    return cap.exit_code == 0;
}

/// Canal npx: no hay archive ni huella que verificar — npm aplica su propia
/// integridad al resolver el paquete en cada ejecución. Lo que sí se exige:
/// `npx` resoluble en el equipo y un `manifest.json` con el argv completo
/// (`cmd`+`args`, el mismo formato que `argvFromManifest`).
fn installNpx(a: std.mem.Allocator, data_dir: []const u8, agent: *const Agent, npx: NpxDist) !Installed {
    if (npx.package.len == 0) return error.InvalidRegistry;
    if (!npxAvailable(a)) return error.NpxMissing;

    var threaded = std.Io.Threaded.init(a, .{});
    defer threaded.deinit();
    const io = threaded.io();
    const dir = try std.fs.path.join(a, &.{ data_dir, "agents", "acp", agent.id });
    defer a.free(dir);
    std.Io.Dir.cwd().deleteTree(io, dir) catch {};
    try std.Io.Dir.cwd().createDirPath(io, dir);
    errdefer std.Io.Dir.cwd().deleteTree(io, dir) catch {};

    // En Windows `npx` es un .cmd y va tras `cmd.exe /d /s /c`; en POSIX el
    // propio `npx` es argv[0] (antes se repetia: `npx npx -y paquete`).
    const use_cmd = builtin.os.tag == .windows;
    const argc = (if (use_cmd) 4 else 0) + 3 + npx.args.len;
    const argv = try a.alloc([]const u8, argc);
    var i: usize = 0;
    if (use_cmd) {
        argv[i] = try a.dupe(u8, "cmd.exe");
        argv[i + 1] = try a.dupe(u8, "/d");
        argv[i + 2] = try a.dupe(u8, "/s");
        argv[i + 3] = try a.dupe(u8, "/c");
        i += 4;
    }
    argv[i] = try a.dupe(u8, "npx");
    argv[i + 1] = try a.dupe(u8, "-y");
    argv[i + 2] = try a.dupe(u8, npx.package);
    i += 3;
    for (npx.args) |arg| {
        argv[i] = try a.dupe(u8, arg);
        i += 1;
    }

    var manifest_path_buf: [512]u8 = undefined;
    const manifest_path = try std.fmt.bufPrint(&manifest_path_buf, "{s}" ++ std.fs.path.sep_str ++ "manifest.json", .{dir});
    {
        var out: std.Io.Writer.Allocating = .init(a);
        defer out.deinit();
        var js: std.json.Stringify = .{ .writer = &out.writer, .options = .{} };
        js.beginObject() catch return error.ManifestFailed;
        js.objectField("agent_id") catch return error.ManifestFailed;
        js.write(agent.id) catch return error.ManifestFailed;
        js.objectField("version") catch return error.ManifestFailed;
        js.write(agent.version) catch return error.ManifestFailed;
        js.objectField("channel") catch return error.ManifestFailed;
        js.write("npx") catch return error.ManifestFailed;
        js.objectField("package") catch return error.ManifestFailed;
        js.write(npx.package) catch return error.ManifestFailed;
        js.objectField("cmd") catch return error.ManifestFailed;
        js.write(argv[0]) catch return error.ManifestFailed;
        js.objectField("args") catch return error.ManifestFailed;
        js.beginArray() catch return error.ManifestFailed;
        for (argv[1..]) |arg| js.write(arg) catch return error.ManifestFailed;
        js.endArray() catch return error.ManifestFailed;
        js.endObject() catch return error.ManifestFailed;
        try std.Io.Dir.cwd().writeFile(io, .{ .sub_path = manifest_path, .data = out.written() });
    }

    return .{
        .agent_id = try a.dupe(u8, agent.id),
        .version = try a.dupe(u8, agent.version),
        .platform = try a.dupe(u8, "npx"),
        .dir = try a.dupe(u8, dir),
        .argv = argv,
    };
}

/// Instala el binario del agente `agent_id` para este equipo:
/// descarga → SHA-256 vs registro → extrae → resuelve `cmd` → manifiesto.
/// Cualquier fallo borra el directorio a medias (fail-closed). Si el agente
/// no tiene binario para esta plataforma pero sí canal `npx`, instala ese.
pub fn install(
    a: std.mem.Allocator,
    data_dir: []const u8,
    reg: *const Registry,
    agent_id: []const u8,
    prefer_platform: ?[]const u8,
    fetch: updater.FetchFn,
    fetch_ctx: ?*anyopaque,
    extract: ExtractFn,
) !Installed {
    var threaded = std.Io.Threaded.init(a, .{});
    defer threaded.deinit();
    const io = threaded.io();
    const agent = reg.find(agent_id) orelse return error.AgentNotFound;
    const maybe_dist = binaryDistFor(agent, prefer_platform);
    if (maybe_dist == null) {
        const npx = agent.npx orelse return error.NoBinaryForPlatform;
        return installNpx(a, data_dir, agent, npx);
    }
    const dist = maybe_dist.?;
    if (dist.archive.len == 0 or dist.cmd.len == 0 or dist.sha256.len != 64) return error.InvalidRegistry;

    const dir = try std.fs.path.join(a, &.{ data_dir, "agents", "acp", agent.id });
    defer a.free(dir);
    std.Io.Dir.cwd().deleteTree(io, dir) catch {};
    try std.Io.Dir.cwd().createDirPath(io, dir);
    errdefer std.Io.Dir.cwd().deleteTree(io, dir) catch {};

    const resp = try fetch(fetch_ctx, a, dist.archive, .asset, MAX_ARCHIVE_BYTES);
    defer a.free(resp.body);
    if (resp.status != 200) return error.ArchiveHttp;
    const actual_hex = updater.sha256Hex(resp.body);
    var expected: [64]u8 = undefined;
    for (dist.sha256, 0..) |c, i| expected[i] = std.ascii.toLower(c);
    if (!std.mem.eql(u8, &actual_hex, &expected)) return error.Sha256Mismatch;

    // Nombre del archivo = cola de la URL del archive.
    var archive_name_buf: [256]u8 = undefined;
    const archive_name = std.fs.path.basename(dist.archive);
    if (archive_name.len == 0 or archive_name.len >= archive_name_buf.len) return error.InvalidRegistry;
    @memcpy(archive_name_buf[0..archive_name.len], archive_name);
    const archive_path = try std.fs.path.join(a, &.{ dir, archive_name_buf[0..archive_name.len] });
    defer a.free(archive_path);
    try std.Io.Dir.cwd().writeFile(io, .{ .sub_path = archive_path, .data = resp.body });

    try extract(a, archive_path, dir);

    // `cmd` del registro es relativo al directorio de instalación ("./x",
    // "x.exe"); se resuelve a ruta absoluta y se comprueba que existe.
    const cmd_rel = std.mem.trimStart(u8, dist.cmd, "./");
    const exe_path = try std.fs.path.join(a, &.{ dir, cmd_rel });
    defer a.free(exe_path);
    std.Io.Dir.cwd().access(io, exe_path, .{}) catch return error.CmdMissing;

    const argv = try a.alloc([]const u8, 1 + dist.args.len);
    argv[0] = try a.dupe(u8, exe_path);
    for (dist.args, 0..) |arg, i| argv[i + 1] = try a.dupe(u8, arg);

    // Manifiesto: qué se instaló, de dónde y con qué huella — la misma
    // rendición de cuentas que el pin de confianza de plugins (V8).
    var manifest_path_buf: [512]u8 = undefined;
    const manifest_path = try std.fmt.bufPrint(&manifest_path_buf, "{s}" ++ std.fs.path.sep_str ++ "manifest.json", .{dir});
    {
        var out: std.Io.Writer.Allocating = .init(a);
        defer out.deinit();
        var js: std.json.Stringify = .{ .writer = &out.writer, .options = .{} };
        js.beginObject() catch return error.ManifestFailed;
        js.objectField("agent_id") catch return error.ManifestFailed;
        js.write(agent.id) catch return error.ManifestFailed;
        js.objectField("version") catch return error.ManifestFailed;
        js.write(agent.version) catch return error.ManifestFailed;
        js.objectField("platform") catch return error.ManifestFailed;
        js.write(dist.platform) catch return error.ManifestFailed;
        js.objectField("cmd") catch return error.ManifestFailed;
        js.write(exe_path) catch return error.ManifestFailed;
        js.objectField("args") catch return error.ManifestFailed;
        js.beginArray() catch return error.ManifestFailed;
        for (dist.args) |arg| js.write(arg) catch return error.ManifestFailed;
        js.endArray() catch return error.ManifestFailed;
        js.objectField("sha256") catch return error.ManifestFailed;
        js.write(dist.sha256) catch return error.ManifestFailed;
        js.objectField("archive_url") catch return error.ManifestFailed;
        js.write(dist.archive) catch return error.ManifestFailed;
        js.endObject() catch return error.ManifestFailed;
        try std.Io.Dir.cwd().writeFile(io, .{ .sub_path = manifest_path, .data = out.written() });
    }

    return .{
        .agent_id = try a.dupe(u8, agent.id),
        .version = try a.dupe(u8, agent.version),
        .platform = try a.dupe(u8, dist.platform),
        .dir = try a.dupe(u8, dir),
        .argv = argv,
    };
}

/// argv desde un manifiesto escrito por `install` (para lanzar el agente
/// instalado en sesiones posteriores sin reinstalar).
pub fn argvFromManifest(a: std.mem.Allocator, manifest_path: []const u8) ![][]const u8 {
    var threaded = std.Io.Threaded.init(a, .{});
    defer threaded.deinit();
    const text = try std.Io.Dir.cwd().readFileAlloc(threaded.io(), manifest_path, a, .limited(64 * 1024));
    defer a.free(text);
    var parsed = try std.json.parseFromSlice(std.json.Value, a, text, .{});
    defer parsed.deinit();
    const cmd = switch (parsed.value.object.get("cmd") orelse return error.InvalidManifest) {
        .string => |t| t,
        else => return error.InvalidManifest,
    };
    var out = std.ArrayList([]const u8).empty;
    try out.append(a, try a.dupe(u8, cmd));
    if (parsed.value.object.get("args")) |args| {
        if (args == .array) {
            for (args.array.items) |item| {
                if (item == .string) try out.append(a, try a.dupe(u8, item.string));
            }
        }
    }
    return out.toOwnedSlice(a);
}

// ── Pruebas ────────────────────────────────────────────────────────────────

const FIXTURE =
    \\{"version":"1.0.0","agents":[
    \\ {"id":"demo","name":"Demo","version":"1.2.3","description":"agente de prueba",
    \\  "repository":"https://example.com/demo","license":"MIT",
    \\  "distribution":{"binary":{"windows-x86_64":{"archive":"https://example.com/d.zip","cmd":"demo.exe","args":["--acp"],"sha256":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"},
    \\                                   "linux-x86_64":{"archive":"https://example.com/d.tgz","cmd":"./demo","sha256":"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"}},
    \\                "npx":{"package":"demo@1.2.3","args":["--acp"]}}},
    \\ {"id":"sinhuella","name":"SinHuella","version":"0.1","distribution":{"binary":{"windows-x86_64":{"archive":"https://x/y.zip","cmd":"y.exe"}}}},
    \\ {"id":"solo-npx","name":"SoloNpx","version":"0.1","distribution":{"npx":{"package":"n@1"}}}
    \\]}
;

test "acp_registry: parsea agentes, plataformas y omite entradas sin sha256" {
    const a = std.testing.allocator;
    var reg = try parseRegistry(a, FIXTURE);
    defer reg.deinit(a);
    try std.testing.expectEqual(@as(usize, 3), reg.agents.len);
    const demo = reg.find("demo").?;
    try std.testing.expectEqual(@as(usize, 2), demo.binaries.len);
    try std.testing.expect(demo.npx != null);
    try std.testing.expectEqualStrings("demo@1.2.3", demo.npx.?.package);
    // La plataforma sin sha256 no aparece; el agente sigue siendo válido.
    const sin = reg.find("sinhuella").?;
    try std.testing.expectEqual(@as(usize, 0), sin.binaries.len);
    const solo = reg.find("solo-npx").?;
    try std.testing.expect(solo.npx != null);
    try std.testing.expect(reg.find("nope") == null);
}

test "acp_registry: registry corrupto es error, no lista vacia" {
    const a = std.testing.allocator;
    try std.testing.expectError(error.InvalidRegistry, parseRegistry(a, "no json"));
    try std.testing.expectError(error.InvalidRegistry, parseRegistry(a, "{\"agents\":{}}"));
    try std.testing.expectError(error.InvalidRegistry, parseRegistry(a, "{\"agents\":[{\"id\":\"\"}]}"));
}

test "acp_registry: sha256 corto o no-hex invalida solo esa plataforma" {
    const a = std.testing.allocator;
    const bad =
        \\{"agents":[{"id":"x","version":"1","distribution":{"binary":{
        \\ "windows-x86_64":{"archive":"u","cmd":"c","sha256":"zz"},
        \\ "linux-x86_64":{"archive":"u","cmd":"c","sha256":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}
        \\}}}]}
    ;
    var reg = try parseRegistry(a, bad);
    defer reg.deinit(a);
    const x = reg.find("x").?;
    try std.testing.expectEqual(@as(usize, 1), x.binaries.len);
    try std.testing.expectEqualStrings("linux-x86_64", x.binaries[0].platform);
}

// Fetch de prueba: devuelve el "archivo" según la URL.
const TestFetch = struct {
    fn fetch(ctx: ?*anyopaque, a: std.mem.Allocator, url: []const u8, kind: updater.FetchKind, max_bytes: usize) anyerror!updater.Response {
        _ = kind;
        _ = max_bytes;
        const self: *TestState = @ptrCast(@alignCast(ctx.?));
        if (std.mem.eql(u8, url, REGISTRY_URL)) {
            self.registry_hits += 1;
            return .{ .status = 200, .body = try a.dupe(u8, FIXTURE) };
        }
        if (std.mem.indexOf(u8, url, "example.com") != null) {
            self.archive_hits += 1;
            return .{ .status = 200, .body = try a.dupe(u8, self.archive_bytes) };
        }
        return .{ .status = 404, .body = try a.dupe(u8, "") };
    }
};

const TestState = struct {
    archive_bytes: []const u8 = "fake-archive",
    registry_hits: usize = 0,
    archive_hits: usize = 0,
};

fn fakeExtract(_: std.mem.Allocator, _: []const u8, dest: []const u8) !void {
    // Escribe el ejecutable que el `cmd` del registro espera en esta plataforma.
    var threaded = std.Io.Threaded.init(std.testing.allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    const name = if (builtin.os.tag == .windows) "demo.exe" else "demo";
    const exe = try std.fs.path.join(std.testing.allocator, &.{ dest, name });
    defer std.testing.allocator.free(exe);
    try std.Io.Dir.cwd().writeFile(io, .{ .sub_path = exe, .data = "MZ" });
}

fn sha256OfFixture() [64]u8 {
    return updater.sha256Hex("fake-archive");
}

test "acp_registry: install verifica sha256, extrae y escribe manifiesto" {
    const a = std.testing.allocator;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const base = try tmp.dir.realPathFileAlloc(std.testing.io, ".", a);
    defer a.free(base);
    const dir_path = try std.fs.path.join(a, &.{ base, "data" });
    defer a.free(dir_path);

    // Registro de prueba con la huella REAL de "fake-archive".
    const hex = sha256OfFixture();
    var reg_text = std.ArrayList(u8).empty;
    defer reg_text.deinit(a);
    const head = "{\"agents\":[{\"id\":\"demo\",\"version\":\"1.2.3\",\"distribution\":{\"binary\":{\"";
    try reg_text.appendSlice(a, head);
    try reg_text.appendSlice(a, if (builtin.os.tag == .windows) "windows-x86_64" else "linux-x86_64");
    try reg_text.appendSlice(a, "\":{\"archive\":\"https://example.com/d.bin\",\"cmd\":\"");
    try reg_text.appendSlice(a, if (builtin.os.tag == .windows) "demo.exe" else "./demo");
    try reg_text.appendSlice(a, "\",\"sha256\":\"");
    try reg_text.appendSlice(a, hex[0..]);
    try reg_text.appendSlice(a, "\"}}}}]}");

    var reg = try parseRegistry(a, reg_text.items);
    defer reg.deinit(a);

    var state = TestState{};
    var inst = try install(a, dir_path, &reg, "demo", null, TestFetch.fetch, &state, fakeExtract);
    defer inst.deinit(a);
    try std.testing.expectEqual(@as(usize, 1), state.archive_hits);
    try std.testing.expect(std.mem.endsWith(u8, inst.argv[0], if (builtin.os.tag == .windows) "demo.exe" else "demo"));
    // Manifiesto escrito y argvFromManifest lo relee.
    const man = try std.fs.path.join(a, &.{ inst.dir, "manifest.json" });
    defer a.free(man);
    const argv2 = try argvFromManifest(a, man);
    defer {
        for (argv2) |s| a.free(s);
        a.free(argv2);
    }
    try std.testing.expectEqual(@as(usize, 1), argv2.len);
    try std.testing.expectEqualStrings(inst.argv[0], argv2[0]);
}

test "acp_registry: huella que no coincide no instala nada" {
    const a = std.testing.allocator;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const base = try tmp.dir.realPathFileAlloc(std.testing.io, ".", a);
    defer a.free(base);
    const dir_path = try std.fs.path.join(a, &.{ base, "data" });
    defer a.free(dir_path);
    // FIXTURE trae sha256 de ceros para linux y 0123.. para windows — ninguno
    // es el de "fake-archive": el install debe fallar antes de extraer.
    var reg = try parseRegistry(a, FIXTURE);
    defer reg.deinit(a);
    var state = TestState{};
    try std.testing.expectError(error.Sha256Mismatch, install(a, dir_path, &reg, "demo", null, TestFetch.fetch, &state, fakeExtract));
    // Sin sonda npx disponible, el agente solo-npx falla cerrado.
    setNpxProbeForTest(npxProbeNo);
    defer setNpxProbeForTest(null);
    try std.testing.expectError(error.NpxMissing, install(a, dir_path, &reg, "solo-npx", null, TestFetch.fetch, &state, fakeExtract));
    try std.testing.expectError(error.AgentNotFound, install(a, dir_path, &reg, "nope", null, TestFetch.fetch, &state, fakeExtract));
}

fn npxProbeNo(_: std.mem.Allocator) anyerror!bool {
    return false;
}
fn npxProbeYes(_: std.mem.Allocator) anyerror!bool {
    return true;
}

test "acp_registry: canal npx instala manifiesto con argv completo" {
    const a = std.testing.allocator;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const base = try tmp.dir.realPathFileAlloc(std.testing.io, ".", a);
    defer a.free(base);
    const dir_path = try std.fs.path.join(a, &.{ base, "data" });
    defer a.free(dir_path);
    var reg = try parseRegistry(a, FIXTURE);
    defer reg.deinit(a);
    var state = TestState{};
    setNpxProbeForTest(npxProbeYes);
    defer setNpxProbeForTest(null);

    var inst = try install(a, dir_path, &reg, "solo-npx", null, TestFetch.fetch, &state, fakeExtract);
    defer inst.deinit(a);
    try std.testing.expectEqual(@as(usize, 0), state.archive_hits); // npx no descarga archive
    try std.testing.expectEqualStrings("npx", inst.platform);
    const expected0 = if (builtin.os.tag == .windows) "cmd.exe" else "npx";
    try std.testing.expectEqualStrings(expected0, inst.argv[0]);
    // argv contiene "npx","-y","n@1" en orden (tras cmd.exe /d /s /c en Windows).
    const base_i: usize = if (builtin.os.tag == .windows) 4 else 0;
    try std.testing.expectEqualStrings("npx", inst.argv[base_i]);
    try std.testing.expectEqualStrings("-y", inst.argv[base_i + 1]);
    try std.testing.expectEqualStrings("n@1", inst.argv[base_i + 2]);

    // Manifiesto: channel npx y argvFromManifest reconstruye el argv igual.
    const man = try std.fs.path.join(a, &.{ inst.dir, "manifest.json" });
    defer a.free(man);
    const text = try std.Io.Dir.cwd().readFileAlloc(std.testing.io, man, a, .limited(64 * 1024));
    defer a.free(text);
    try std.testing.expect(std.mem.indexOf(u8, text, "\"channel\":\"npx\"") != null);
    const argv2 = try argvFromManifest(a, man);
    defer {
        for (argv2) |s| a.free(s);
        a.free(argv2);
    }
    try std.testing.expectEqual(inst.argv.len, argv2.len);
    for (inst.argv, argv2) |x, y| try std.testing.expectEqualStrings(x, y);
}
