const std = @import("std");
const windows = std.os.windows;
const is_windows = @import("builtin").os.tag == .windows;
/// T9: fuera de Windows el mismo contrato vive en confined_posix.zig (openat
/// componente a componente con O_NOFOLLOW, descriptores retenidos, identidad).
const posix = @import("confined_posix.zig");
pub const Root = if (is_windows) WinRoot else posix.Root;
pub const Mutation = if (is_windows) WinMutation else posix.Mutation;

pub threadlocal var atomic_publish_hook: ?*const fn () error{WriteFailed}!void = null;

fn leafName(relative: []const u8) []const u8 {
    return if (std.mem.lastIndexOfAny(u8, relative, "/\\")) |i| relative[i + 1 ..] else relative;
}

const save_prefix = ".devagents-save-";
const save_suffix = ".tmp";
const save_random_bytes = 16;
/// Glob de Git que casa exactamente los nombres que acepta isSaveTemporaryName.
pub const save_temporary_glob = save_prefix ++ ("[0-9a-f]" ** (2 * save_random_bytes)) ++ save_suffix;

pub fn isSaveTemporaryName(name: []const u8) bool {
    const hex_end = save_prefix.len + 2 * save_random_bytes;
    if (name.len != hex_end + save_suffix.len or !std.mem.startsWith(u8, name, save_prefix) or
        !std.mem.endsWith(u8, name, save_suffix)) return false;
    for (name[save_prefix.len..hex_end]) |ch| {
        if (!std.ascii.isDigit(ch) and (ch < 'a' or ch > 'f')) return false;
    }
    return true;
}

pub const cleanup_max_depth = 16;
pub const cleanup_max_ms = 2000;
pub const CleanupBudget = struct {
    remaining: usize = 4096,
    started: std.Io.Timestamp,
    depth_limited: bool = false,

    pub fn check(self: *const CleanupBudget, io: std.Io) error{CleanupLimit}!void {
        if (self.remaining == 0 or
            self.started.durationTo(std.Io.Clock.awake.now(io)).toMilliseconds() >= cleanup_max_ms) return error.CleanupLimit;
    }

    pub fn descend(self: *CleanupBudget, depth: usize) bool {
        if (depth < cleanup_max_depth) return true;
        self.depth_limited = true;
        return false;
    }
};

pub fn cleanupSaveTemporaries(a: std.mem.Allocator, path: []const u8) void {
    const io = std.Io.Threaded.global_single_threaded.io();
    var budget: CleanupBudget = .{ .started = std.Io.Clock.awake.now(io) };
    cleanupRoot(a, io, path, &budget) catch |err| switch (err) {
        error.FileNotFound => {},
        error.CleanupLimit => std.log.warn("limpieza de temporales detenida por límite de entradas o tiempo", .{}),
        else => std.log.warn("no se pudieron revisar temporales: {s}", .{@errorName(err)}),
    };
    if (budget.depth_limited) std.log.warn("limpieza de temporales limitada a {d} niveles", .{cleanup_max_depth});
}

fn cleanupRoot(a: std.mem.Allocator, io: std.Io, path: []const u8, budget: *CleanupBudget) !void {
    if (is_windows) {
        var root = try Root.init(a, path);
        defer root.deinit();
        try cleanupWindowsDirectory(a, io, root.dir().handle, budget, 0);
    } else {
        try posix.cleanupSaveTemporaries(a, io, path, budget);
    }
}

fn cleanupWindowsDirectory(a: std.mem.Allocator, io: std.Io, dir: windows.HANDLE, budget: *CleanupBudget, depth: usize) anyerror!void {
    var entries = (std.Io.Dir{ .handle = dir }).iterate();
    while (true) {
        try budget.check(io);
        const entry = try entries.next(io) orelse break;
        try budget.check(io);
        budget.remaining -= 1;
        if (std.ascii.eqlIgnoreCase(entry.name, ".git")) continue;
        const directory = entry.kind == .directory;
        if (!directory and (entry.kind != .file or !isSaveTemporaryName(entry.name))) continue;
        if (directory and !budget.descend(depth)) continue;
        validateRelative(entry.name) catch continue;
        const access = READ_ATTRIBUTES | if (directory) TRAVERSE | LIST_DIRECTORY else DELETE_ACCESS;
        const child = openChildSharing(a, dir, entry.name, access, 1, directory, if (directory) 1 else 0) catch continue;
        defer _ = CloseHandle(child);
        _ = attributes(child) catch continue;
        if (directory) {
            cleanupWindowsDirectory(a, io, child, budget, depth + 1) catch |err| {
                if (err == error.CleanupLimit) return err;
                std.log.warn("no se pudieron revisar temporales de una carpeta: {s}", .{@errorName(err)});
            };
        } else {
            rejectHardLinks(child) catch continue;
            discardTemporary(child);
        }
    }
}

pub fn siblingTemporary(a: std.mem.Allocator, relative: []const u8) ![]u8 {
    const leaf_offset = if (std.mem.lastIndexOfAny(u8, relative, "/\\")) |i| i + 1 else 0;
    var random: [save_random_bytes]u8 = undefined;
    if (@import("platform.zig").random(null, &random, random.len, 0) != 0) return error.OpenFailed;
    const hex = std.fmt.bytesToHex(random, .lower);
    return std.fmt.allocPrint(a, "{s}" ++ save_prefix ++ "{s}" ++ save_suffix, .{ relative[0..leaf_offset], &hex });
}

// The name is never trusted as proof about the object read. Open each existing
// component without following reparse points, keep ancestor handles without
// FILE_SHARE_DELETE, and check the final name and attributes on that handle.
extern "kernel32" fn CreateFileW([*:0]const u16, u32, u32, ?*anyopaque, u32, u32, ?windows.HANDLE) callconv(.winapi) windows.HANDLE;
extern "kernel32" fn GetFileInformationByHandleEx(windows.HANDLE, c_int, *anyopaque, u32) callconv(.winapi) c_int;
extern "kernel32" fn GetFinalPathNameByHandleW(windows.HANDLE, [*]u16, u32, u32) callconv(.winapi) u32;
extern "kernel32" fn CloseHandle(windows.HANDLE) callconv(.winapi) c_int;
extern "kernel32" fn GetLastError() callconv(.winapi) u32;

const AttributeTag = extern struct { attributes: u32, tag: u32 };
const StandardInfo = extern struct { allocation_size: i64, end_of_file: i64, number_of_links: u32, delete_pending: u8, directory: u8 };
const Identity = extern struct { volume: u64, file: [16]u8 };
const REPARSE: u32 = 0x400;
const DIRECTORY: u32 = 0x10;
const OPEN_REPARSE_POINT: u32 = 0x00200000;
const BACKUP_SEMANTICS: u32 = 0x02000000;
const READ_ATTRIBUTES: u32 = 0x80;
const TRAVERSE: u32 = 0x20;
const DELETE_ACCESS: u32 = 0x10000;
const LIST_DIRECTORY: u32 = 1;

fn openNoFollowAccess(a: std.mem.Allocator, path: []const u8, access: u32, windows_error: ?*u32) !windows.HANDLE {
    return openNoFollowSharing(a, path, access, 3, windows_error);
}

fn extendedPath(a: std.mem.Allocator, path: []const u8) ![:0]u16 {
    const extended = if (std.mem.startsWith(u8, path, "\\\\"))
        try std.fmt.allocPrint(a, "\\\\?\\UNC\\{s}", .{path[2..]})
    else
        try std.fmt.allocPrint(a, "\\\\?\\{s}", .{path});
    defer a.free(extended);
    return std.unicode.utf8ToUtf16LeAllocZ(a, extended);
}

fn openNoFollowSharing(a: std.mem.Allocator, path: []const u8, access: u32, share: u32, windows_error: ?*u32) !windows.HANDLE {
    const wide = try extendedPath(a, path);
    defer a.free(wide);
    // READ|WRITE sharing permits normal editing; omitting DELETE prevents
    // replacement/rename of every retained component (CreateFileW contract).
    const handle = CreateFileW(wide.ptr, access, share, null, 3, OPEN_REPARSE_POINT | BACKUP_SEMANTICS, null);
    if (handle == windows.INVALID_HANDLE_VALUE) {
        const code = GetLastError();
        if (windows_error) |dest| dest.* = code;
        return switch (code) {
            2, 3 => error.FileNotFound,
            5 => error.AccessDenied,
            32 => error.SharingViolation,
            33 => error.LockViolation,
            206 => error.NameTooLong,
            else => error.OpenFailed,
        };
    }
    return handle;
}

fn openNoFollow(a: std.mem.Allocator, path: []const u8) !windows.HANDLE {
    return openNoFollowAccess(a, path, 0x80000000, null);
}

fn attributes(handle: windows.HANDLE) !u32 {
    var info: AttributeTag = undefined;
    if (GetFileInformationByHandleEx(handle, 9, &info, @sizeOf(AttributeTag)) == 0) return error.OpenFailed;
    if (info.attributes & REPARSE != 0) return error.SandboxDenied;
    return info.attributes;
}

pub fn identity(handle: std.posix.fd_t) !Identity {
    if (!is_windows) {
        const id = try posix.identity(handle);
        return .{ .volume = id.volume, .file = id.file };
    }
    var info: Identity = undefined;
    if (GetFileInformationByHandleEx(handle, 18, &info, @sizeOf(Identity)) == 0) return error.OpenFailed;
    return info;
}

fn rejectHardLinks(handle: windows.HANDLE) error{ OpenFailed, HardLinkDenied }!void {
    // Reject aliases already present before reading/mutating. This is not an
    // atomic ban on new hard links: FileLinkInformation can add one through a
    // metadata handle during a write (documented in docs/SEC-FS-CONFINAMIENTO.md).
    var info: StandardInfo = undefined;
    if (GetFileInformationByHandleEx(handle, 1, &info, @sizeOf(StandardInfo)) == 0) return error.OpenFailed;
    if (info.directory == 0 and info.number_of_links != 1) return error.HardLinkDenied;
}

fn finalName(a: std.mem.Allocator, handle: windows.HANDLE) ![]u8 {
    var wide: [32768]u16 = undefined;
    const len = GetFinalPathNameByHandleW(handle, &wide, wide.len, 0);
    if (len == 0 or len >= wide.len) return error.OpenFailed;
    const name = try std.unicode.utf16LeToUtf8Alloc(a, wide[0..len]);
    defer a.free(name);
    if (std.mem.startsWith(u8, name, "\\\\?\\UNC\\")) return std.fmt.allocPrint(a, "\\\\{s}", .{name[8..]});
    if (!std.mem.startsWith(u8, name, "\\\\?\\")) return error.SandboxDenied;
    return a.dupe(u8, name[4..]);
}

fn samePath(x: []const u8, y: []const u8) bool {
    return std.ascii.eqlIgnoreCase(std.mem.trimEnd(u8, x, "\\"), std.mem.trimEnd(u8, y, "\\"));
}

fn inside(root: []const u8, path: []const u8) bool {
    const base = std.mem.trimEnd(u8, root, "\\");
    return path.len > base.len and std.ascii.eqlIgnoreCase(path[0..base.len], base) and path[base.len] == '\\';
}

fn validateOpened(a: std.mem.Allocator, handle: windows.HANDLE, root: []const u8, expected: []const u8) !u32 {
    const attrs = try attributes(handle);
    const canonical = try finalName(a, handle);
    defer a.free(canonical);
    if (!inside(root, canonical) or !samePath(expected, canonical)) return error.SandboxDenied;
    return attrs;
}

fn validateRootOpened(a: std.mem.Allocator, handle: windows.HANDLE, lexical: []const u8) !void {
    if (try attributes(handle) & DIRECTORY == 0) return error.SandboxDenied;
    const canonical = try finalName(a, handle);
    defer a.free(canonical);
    if (!samePath(lexical, canonical)) return error.SandboxDenied;
}

/// Owned root and retained ancestor handles. Callers keep it alive throughout
/// enumeration/reading, rather than validating a name and resolving it again.
const WinRoot = struct {
    allocator: std.mem.Allocator,
    canonical: []u8,
    handles: std.ArrayList(windows.HANDLE),
    object: Identity,
    windows_error: ?*u32 = null,
    mutation_locked: bool = false,

    pub fn init(a: std.mem.Allocator, path: []const u8) !Root {
        return initDiagnostic(a, path, null);
    }

    pub fn initDiagnostic(a: std.mem.Allocator, path: []const u8, windows_error: ?*u32) !Root {
        return initAccess(a, path, windows_error, READ_ATTRIBUTES | TRAVERSE, 3);
    }

    /// ACL consumers need READ_CONTROL on retained ancestors as well.
    pub fn initSecurity(a: std.mem.Allocator, path: []const u8) !Root {
        return initAccess(a, path, null, 0x20000 | READ_ATTRIBUTES | TRAVERSE, 3);
    }

    /// No WRITE/DELETE sharing: even installing a reparse tag in place must
    /// fail while a mutation retains this chain. Child creation is unaffected.
    pub fn initMutation(a: std.mem.Allocator, path: []const u8) !Root {
        return initAccess(a, path, null, READ_ATTRIBUTES | TRAVERSE, 1);
    }

    fn initAccess(a: std.mem.Allocator, path: []const u8, windows_error: ?*u32, ancestor_access: u32, share: u32) !Root {
        if (windows_error) |dest| dest.* = 0;
        if (!std.fs.path.isAbsoluteWindows(path) or std.mem.indexOfScalar(u8, path, 0) != null) return error.SandboxDenied;
        const lexical = try std.fs.path.resolveWindows(a, &.{path});
        errdefer a.free(lexical);
        var handles = std.ArrayList(windows.HANDLE).empty;
        errdefer {
            for (handles.items) |h| _ = CloseHandle(h);
            handles.deinit(a);
        }
        const prefix_len: usize = if (std.mem.startsWith(u8, lexical, "\\\\")) blk: {
            const server_end = std.mem.indexOfScalarPos(u8, lexical, 2, '\\') orelse return error.SandboxDenied;
            break :blk if (std.mem.indexOfScalarPos(u8, lexical, server_end + 1, '\\')) |share_end| share_end else lexical.len;
        } else 3;
        var end = prefix_len;
        while (true) {
            // Ancestors are retained for identity/attributes, never enumerated.
            // TRAVERSE (FILE_EXECUTE) participates in Windows share checks;
            // READ_ATTRIBUTES alone does NOT pin a directory against rename.
            // No LIST_DIRECTORY permission is needed on these ancestors.
            const handle = try openNoFollowSharing(a, lexical[0..end], if (end == lexical.len and share != 1) 0x80000000 else ancestor_access, share, windows_error);
            errdefer _ = CloseHandle(handle);
            try validateRootOpened(a, handle, lexical[0..end]);
            try handles.append(a, handle);
            if (end == lexical.len) break;
            const start = if (lexical[end] == '\\') end + 1 else end;
            end = std.mem.indexOfScalarPos(u8, lexical, start, '\\') orelse lexical.len;
        }
        return .{ .allocator = a, .canonical = lexical, .handles = handles, .object = try identity(handles.items[handles.items.len - 1]), .windows_error = windows_error, .mutation_locked = share == 1 };
    }

    pub fn validateIdentity(self: *const Root, other: *const Root) !void {
        for (self.handles.items) |h| _ = try attributes(h);
        const now = try identity(self.dir().handle);
        const selected = try identity(other.dir().handle);
        if (now.volume != self.object.volume or !std.mem.eql(u8, &now.file, &self.object.file) or
            selected.volume != self.object.volume or !std.mem.eql(u8, &selected.file, &self.object.file)) return error.RootChanged;
    }

    pub fn deinit(self: *Root) void {
        for (self.handles.items) |handle| _ = CloseHandle(handle);
        self.handles.deinit(self.allocator);
        self.allocator.free(self.canonical);
    }

    pub fn dir(self: *const Root) std.Io.Dir {
        return .{ .handle = self.handles.items[self.handles.items.len - 1] };
    }

    /// The returned file owns the final validated handle. Directory handles are
    /// also supported so recursive snapshots enumerate that same safe object.
    pub fn open(self: *const Root, relative: []const u8) !std.Io.File {
        return self.openAccess(relative, 0x80000000);
    }

    /// Metadata only: the returned handle has no FILE_READ_DATA permission.
    /// Uses the same canonical/reparse/hard-link checks as content reads.
    pub fn openMetadata(self: *const Root, relative: []const u8) !std.Io.File {
        return self.openAccess(relative, 0x80);
    }

    /// Lexical conversion only. The authority is the retained root and the
    /// handles opened below, never this returned name or a prior stat.
    pub fn relativePath(self: *const Root, path: []const u8) ![]u8 {
        const normalized = try self.allocator.dupe(u8, path);
        defer self.allocator.free(normalized);
        std.mem.replaceScalar(u8, normalized, '/', '\\');
        const relative = if (std.fs.path.isAbsoluteWindows(normalized)) blk: {
            if (!inside(self.canonical, normalized)) return error.SandboxDenied;
            break :blk normalized[std.mem.trimEnd(u8, self.canonical, "\\").len + 1 ..];
        } else normalized;
        try validateRelative(relative);
        return self.allocator.dupe(u8, relative);
    }

    pub fn openMutation(self: *const Root, relative: []const u8, mode: MutationMode) !Mutation {
        if (!self.mutation_locked) return error.MutationRequiresLock;
        try validateRelative(relative);
        var result: Mutation = .{ .root = self };
        errdefer result.deinit();
        var temporary_created = false;
        errdefer if (temporary_created) discardTemporary(result.handle());
        var parts = std.mem.splitAny(u8, relative, "/\\");
        var parent = self.dir().handle;
        var expected = try self.allocator.dupe(u8, self.canonical);
        defer self.allocator.free(expected);
        while (parts.next()) |part| {
            const last = parts.peek() == null;
            const directory = !last or mode == .directory or mode == .delete_directory;
            const exclusive = mode == .exclusive or mode == .exclusive_temporary;
            const create = mode == .open_or_create or exclusive or mode == .directory;
            const disposition: u32 = if (last and exclusive) 2 else if (create) 3 else 1;
            const access: u32 = if (!last or mode == .directory)
                READ_ATTRIBUTES | TRAVERSE
            else if (mode == .delete_directory)
                DELETE_ACCESS | READ_ATTRIBUTES | LIST_DIRECTORY
            else if (mode == .delete_file)
                DELETE_ACCESS | READ_ATTRIBUTES
            else if (mode == .exclusive_temporary)
                0x40000000 | 0x40000 | DELETE_ACCESS | READ_ATTRIBUTES
            else if (mode == .edit or mode == .replace)
                0x80000000 | READ_ATTRIBUTES
            else if (mode == .existing) 0xc0000000 | READ_ATTRIBUTES else 0x40000000 | READ_ATTRIBUTES;
            // One component relative to a pinned parent: no pathname prefix
            // can be re-resolved through an attacker-controlled junction.
            if (@import("builtin").is_test) if (mutation_open_hook) |hook| try hook(self, relative, part);
            const h = if (last and (mode == .edit or mode == .replace))
                try openChildSharing(self.allocator, parent, part, access, disposition, directory, 7)
            else
                try openChild(self.allocator, parent, part, access, disposition, directory);
            errdefer _ = CloseHandle(h);
            errdefer if (last and mode == .exclusive_temporary) discardTemporary(h);
            const next = try std.fmt.allocPrint(self.allocator, "{s}" ++ std.fs.path.sep_str ++ "{s}", .{ expected, part });
            self.allocator.free(expected);
            expected = next;
            const attrs = try validateOpened(self.allocator, h, self.canonical, expected);
            if (directory != (attrs & DIRECTORY != 0)) return error.SandboxDenied;
            if (!directory) try rejectHardLinks(h);
            try result.handles.append(self.allocator, h);
            temporary_created = last and mode == .exclusive_temporary;
            parent = h;
        }
        result.object = try identity(result.handle());
        try result.validate();
        return result;
    }

    pub fn writeFile(self: *const Root, relative: []const u8, data: []const u8) !void {
        try self.replaceFile(relative, data, null);
    }

    fn openReplacement(self: *const Root, relative: []const u8) !?Mutation {
        var file = self.openMutation(relative, .replace) catch |err| switch (err) {
            error.FileNotFound => return null,
            error.SharingViolation => return error.FileInUse,
            else => return err,
        };
        errdefer file.deinit();
        file.version = try captureVersion(file.handle(), try fileStamp(file.handle()));
        return file;
    }

    pub fn replaceFile(self: *const Root, relative: []const u8, data: []const u8, existing: ?*Mutation) !void {
        try validateRelative(relative);
        var opened = if (existing == null) try self.openReplacement(relative) else null;
        defer if (opened) |*file| file.deinit();
        const target = existing orelse if (opened) |*file| file else null;
        const sibling = try siblingTemporary(self.allocator, relative);
        defer self.allocator.free(sibling);
        var temporary = try self.openMutation(sibling, .exclusive_temporary);
        defer temporary.deinit();
        errdefer discardTemporary(temporary.handle());
        if (target) |file| try copyAccessControl(file.handle(), temporary.handle());
        try temporary.writeAll(data);
        try temporary.publish(relative, target);
    }

    pub fn createDirPath(self: *const Root, relative: []const u8) !void {
        var directory = try self.openMutation(relative, .directory);
        defer directory.deinit();
    }

    pub fn removeFile(self: *const Root, relative: []const u8) !void {
        var file = try self.openMutation(relative, .delete_file);
        defer file.deinit();
        try file.remove();
    }

    /// Bounded memory regardless of file size; neither endpoint is reopened.
    pub fn copyFile(self: *const Root, source: *const Root, from: []const u8, to: []const u8) !void {
        const input = try source.open(from);
        defer _ = CloseHandle(input.handle);
        if (try attributes(input.handle) & DIRECTORY != 0) return error.SandboxDenied;
        try validateRelative(to);
        var target = try self.openReplacement(to);
        defer if (target) |*file| file.deinit();
        const sibling = try siblingTemporary(self.allocator, to);
        defer self.allocator.free(sibling);
        var output = try self.openMutation(sibling, .exclusive_temporary);
        defer output.deinit();
        errdefer discardTemporary(output.handle());
        if (target) |*file| try copyAccessControl(file.handle(), output.handle());
        var buffer: [65536]u8 = undefined;
        while (true) {
            var count: u32 = 0;
            if (ReadFile(input.handle, &buffer, buffer.len, &count, null) == 0) return error.ReadFailed;
            if (count == 0) break;
            var offset: usize = 0;
            while (offset < count) {
                var written: u32 = 0;
                if (WriteFile(output.handle(), buffer[offset..].ptr, @intCast(count - offset), &written, null) == 0 or written == 0) return error.WriteFailed;
                offset += written;
            }
        }
        try output.publish(to, if (target) |*file| file else null);
    }

    pub fn readFileAlloc(self: *const Root, a: std.mem.Allocator, relative: []const u8, max: usize) ![]u8 {
        const file = try self.open(relative);
        defer _ = CloseHandle(file.handle);
        return readHandleAlloc(file.handle, a, max);
    }

    pub fn removeTree(self: *const Root, io: std.Io, relative: []const u8) !void {
        var tree = try self.openMutation(relative, .delete_directory);
        defer tree.deinit();
        const expected = try std.fmt.allocPrint(self.allocator, "{s}" ++ std.fs.path.sep_str ++ "{s}", .{ self.canonical, relative });
        defer self.allocator.free(expected);
        std.mem.replaceScalar(u8, expected, '/', '\\');
        try removeTreeHandle(self, io, tree.handle(), expected);
    }

    fn openAccess(self: *const Root, relative: []const u8, access: u32) !std.Io.File {
        if (self.windows_error) |dest| dest.* = 0;
        if (relative.len == 0 or std.fs.path.isAbsoluteWindows(relative)) return error.SandboxDenied;
        var checked_parts = std.mem.splitAny(u8, relative, "/\\");
        while (checked_parts.next()) |part| {
            if (part.len == 0 or std.mem.eql(u8, part, ".") or std.mem.eql(u8, part, "..") or std.mem.indexOfAny(u8, part, ":\x00") != null) return error.SandboxDenied;
        }
        var parts = std.mem.splitAny(u8, relative, "/\\");
        var current = try self.allocator.dupe(u8, self.canonical);
        defer self.allocator.free(current);
        var parents = std.ArrayList(windows.HANDLE).empty;
        defer {
            for (parents.items) |h| _ = CloseHandle(h);
            parents.deinit(self.allocator);
        }
        while (parts.next()) |part| {
            const next = try std.fmt.allocPrint(self.allocator, "{s}" ++ std.fs.path.sep_str ++ "{s}", .{ current, part });
            self.allocator.free(current);
            current = next;
            const handle = try openNoFollowAccess(self.allocator, current, if (parts.peek() == null) access else READ_ATTRIBUTES | TRAVERSE, self.windows_error);
            errdefer _ = CloseHandle(handle);
            const attrs = try validateOpened(self.allocator, handle, self.canonical, current);
            if (parts.peek() == null) {
                if (attrs & DIRECTORY == 0) try rejectHardLinks(handle);
                // A directory may have acquired a reparse tag while a deeper
                // component opened. The same final handle is checked as well.
                for (self.handles.items) |h| _ = try attributes(h);
                for (parents.items) |h| _ = try attributes(h);
                return .{ .handle = handle, .flags = .{ .nonblocking = false } };
            }
            if (attrs & DIRECTORY == 0) return error.SandboxDenied;
            try parents.append(self.allocator, handle);
        }
        return error.SandboxDenied;
    }
};

pub const MutationMode = enum { existing, edit, replace, open_or_create, exclusive, exclusive_temporary, directory, delete_file, delete_directory };

// Only tests can install this seam. It runs after lexical validation and
// immediately before opening a component, so races need no timing guesses.
var mutation_open_hook: if (@import("builtin").is_test) ?*const fn (*const Root, []const u8, []const u8) anyerror!void else void = if (@import("builtin").is_test) null else {};

fn validateRelative(relative: []const u8) !void {
    if (relative.len == 0 or std.fs.path.isAbsoluteWindows(relative)) return error.SandboxDenied;
    var parts = std.mem.splitAny(u8, relative, "/\\");
    while (parts.next()) |part| {
        if (part.len == 0 or std.mem.eql(u8, part, ".") or std.mem.eql(u8, part, "..") or
            std.mem.indexOfAny(u8, part, ":\x00<>\"|?*") != null or
            part[part.len - 1] == '.' or part[part.len - 1] == ' ') return error.SandboxDenied;
        for (part) |c| if (c < 32) return error.SandboxDenied;
        const base = std.mem.trimEnd(u8, part[0 .. std.mem.indexOfScalar(u8, part, '.') orelse part.len], " ");
        for ([_][]const u8{ "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$" }) |reserved| {
            if (std.ascii.eqlIgnoreCase(base, reserved)) return error.SandboxDenied;
        }
        if (base.len >= 4 and (std.ascii.eqlIgnoreCase(base[0..3], "COM") or std.ascii.eqlIgnoreCase(base[0..3], "LPT"))) {
            const n = base[3..];
            if ((n.len == 1 and n[0] >= '1' and n[0] <= '9') or std.mem.eql(u8, n, "¹") or std.mem.eql(u8, n, "²") or std.mem.eql(u8, n, "³")) return error.SandboxDenied;
        }
    }
}

fn openChild(a: std.mem.Allocator, parent: windows.HANDLE, name: []const u8, access: u32, disposition: u32, directory: ?bool) !windows.HANDLE {
    return openChildSharing(a, parent, name, access, disposition, directory, 1);
}

fn openChildSharing(a: std.mem.Allocator, parent: windows.HANDLE, name: []const u8, access: u32, disposition: u32, directory: ?bool, share: u32) !windows.HANDLE {
    const wide = try std.unicode.utf8ToUtf16LeAllocZ(a, name);
    defer a.free(wide);
    if (wide.len > 255) return error.NameTooLong;
    var unicode = windows.UNICODE_STRING.init(wide);
    const object: windows.OBJECT.ATTRIBUTES = .{ .RootDirectory = parent, .ObjectName = &unicode, .Attributes = .{ .DONT_REPARSE = true } };
    var status_block: windows.IO_STATUS_BLOCK = undefined;
    var handle: windows.HANDLE = undefined;
    // OPEN_IF never truncates: attributes, canonical name and link count are
    // checked on the returned handle BEFORE the first write/set-end-of-file.
    const status = windows.ntdll.NtCreateFile(&handle, @bitCast(access | 0x100000), &object, &status_block, null, @bitCast(@as(u32, 0x80)), @bitCast(share), @enumFromInt(disposition), @bitCast(@as(u32, 0x00200000 | 0x20) | @as(u32, if (directory) |is_dir| (if (is_dir) 1 else 0x40) else 0)), null, 0);
    return switch (status) {
        .SUCCESS => handle,
        .OBJECT_NAME_NOT_FOUND, .OBJECT_PATH_NOT_FOUND => error.FileNotFound,
        .OBJECT_NAME_COLLISION => error.PathAlreadyExists,
        .ACCESS_DENIED => error.AccessDenied,
        .SHARING_VIOLATION => error.SharingViolation,
        @as(windows.NTSTATUS, @enumFromInt(0xc000050b)), .IO_REPARSE_TAG_NOT_HANDLED, .STOPPED_ON_SYMLINK => error.SandboxDenied,
        .FILE_IS_A_DIRECTORY, .NOT_A_DIRECTORY => error.SandboxDenied,
        else => error.OpenFailed,
    };
}

extern "kernel32" fn SetFilePointerEx(windows.HANDLE, i64, ?*i64, u32) callconv(.winapi) c_int;
extern "kernel32" fn SetEndOfFile(windows.HANDLE) callconv(.winapi) c_int;
extern "kernel32" fn FlushFileBuffers(windows.HANDLE) callconv(.winapi) c_int;
extern "kernel32" fn WriteFile(windows.HANDLE, [*]const u8, u32, *u32, ?*anyopaque) callconv(.winapi) c_int;
extern "kernel32" fn ReadFile(windows.HANDLE, [*]u8, u32, *u32, ?*anyopaque) callconv(.winapi) c_int;
extern "kernel32" fn GetFileSizeEx(windows.HANDLE, *i64) callconv(.winapi) c_int;
extern "kernel32" fn SetFileInformationByHandle(windows.HANDLE, c_int, *anyopaque, u32) callconv(.winapi) c_int;
extern "ntdll" fn NtSetInformationFile(windows.HANDLE, *windows.IO_STATUS_BLOCK, *const anyopaque, u32, c_int) callconv(.winapi) windows.NTSTATUS;
extern "kernel32" fn BackupRead(windows.HANDLE, [*]u8, u32, *u32, c_int, c_int, *?*anyopaque) callconv(.winapi) c_int;
extern "kernel32" fn BackupSeek(windows.HANDLE, u32, u32, *u32, *u32, *?*anyopaque) callconv(.winapi) c_int;
extern "kernel32" fn BackupWrite(windows.HANDLE, [*]const u8, u32, *u32, c_int, c_int, *?*anyopaque) callconv(.winapi) c_int;
extern "advapi32" fn GetSecurityInfo(windows.HANDLE, u32, u32, ?*?*anyopaque, ?*?*anyopaque, *?*anyopaque, ?*?*anyopaque, *?*anyopaque) callconv(.winapi) u32;
extern "advapi32" fn SetSecurityInfo(windows.HANDLE, u32, u32, ?*anyopaque, ?*anyopaque, ?*anyopaque, ?*anyopaque) callconv(.winapi) u32;
extern "advapi32" fn GetSecurityDescriptorControl(*anyopaque, *u16, *u32) callconv(.winapi) c_int;

pub const SaveHash = std.crypto.hash.Blake3;
pub const SaveDigest = [SaveHash.digest_length]u8;
const FileStamp = struct { id: Identity, size: u64, mtime: i64 };
const FileVersion = struct { stamp: FileStamp, digest: SaveDigest };
const BasicInfo = extern struct { created: i64, accessed: i64, written: i64, changed: i64, attributes: u32 };

fn basicInfo(handle: windows.HANDLE) !BasicInfo {
    var info: BasicInfo = undefined;
    if (GetFileInformationByHandleEx(handle, 0, &info, @sizeOf(BasicInfo)) == 0) return error.OpenFailed;
    return info;
}

fn fileStamp(handle: windows.HANDLE) !FileStamp {
    var size: i64 = 0;
    if (GetFileSizeEx(handle, &size) == 0 or size < 0) return error.OpenFailed;
    return .{ .id = try identity(handle), .size = @intCast(size), .mtime = (try basicInfo(handle)).written };
}

fn captureVersion(handle: windows.HANDLE, before: FileStamp) !FileVersion {
    if (SetFilePointerEx(handle, 0, null, 0) == 0) return error.ReadFailed;
    var hash = SaveHash.init(.{});
    var buffer: [16 * 1024]u8 = undefined;
    var remaining = before.size;
    while (remaining != 0) {
        var count: u32 = 0;
        if (ReadFile(handle, &buffer, @intCast(@min(remaining, buffer.len)), &count, null) == 0) return error.ReadFailed;
        if (count == 0) return error.FileChanged;
        hash.update(buffer[0..count]);
        remaining -= count;
    }
    if (!std.meta.eql(before, try fileStamp(handle))) return error.FileChanged;
    var digest: SaveDigest = undefined;
    hash.final(&digest);
    return .{ .stamp = before, .digest = digest };
}

fn copyAccessControl(from: windows.HANDLE, to: windows.HANDLE) !void {
    const file_object = 1;
    const dacl_information = 4;
    var dacl: ?*anyopaque = null;
    var descriptor: ?*anyopaque = null;
    if (GetSecurityInfo(from, file_object, dacl_information, null, null, &dacl, null, &descriptor) != 0) return error.MetadataCopyFailed;
    defer _ = @import("dpapi.zig").LocalFree(descriptor);
    var control: u16 = 0;
    var revision: u32 = 0;
    if (GetSecurityDescriptorControl(descriptor orelse return error.MetadataCopyFailed, &control, &revision) == 0) return error.MetadataCopyFailed;
    const inheritance: u32 = if (control & 0x1000 != 0) 0x80000000 else 0x20000000;
    if (SetSecurityInfo(to, file_object, dacl_information | inheritance, null, null, dacl, null) != 0) return error.MetadataCopyFailed;
}

fn copyBackupStreams(from: windows.HANDLE, to: windows.HANDLE) !void {
    var read_context: ?*anyopaque = null;
    var write_context: ?*anyopaque = null;
    var bytes: u32 = 0;
    var header: [20]u8 = undefined; // Serialized WIN32_STREAM_ID without cStreamName.
    defer _ = BackupRead(from, &header, 0, &bytes, 1, 0, &read_context);
    defer _ = BackupWrite(to, &header, 0, &bytes, 1, 0, &write_context);
    var buffer: [16 * 1024]u8 = undefined;
    while (true) {
        if (BackupRead(from, &header, header.len, &bytes, 0, 0, &read_context) == 0) return error.MetadataCopyFailed;
        if (bytes == 0) break;
        if (bytes != header.len) return error.MetadataCopyFailed;
        const stream = std.mem.readInt(u32, header[0..4], .little);
        const size = std.mem.readInt(u64, header[8..16], .little);
        const name_size = std.mem.readInt(u32, header[16..20], .little);
        if (stream == 1) { // BACKUP_DATA, the unnamed stream being replaced.
            if (name_size != 0) return error.MetadataCopyFailed;
            if (size == 0) continue;
            var low: u32 = 0;
            var high: u32 = 0;
            if (BackupSeek(from, @truncate(size), @truncate(size >> 32), &low, &high, &read_context) == 0 or
                (@as(u64, high) << 32 | low) != size) return error.MetadataCopyFailed;
            continue;
        }
        // Restore ordinary named streams and extended attributes. Files using
        // other backup record types must keep the original if we cannot copy them.
        if (stream != 2 and stream != 4) return error.MetadataCopyFailed;
        if (BackupWrite(to, &header, header.len, &bytes, 0, 0, &write_context) == 0 or bytes != header.len) return error.MetadataCopyFailed;
        var remaining = std.math.add(u64, size, name_size) catch return error.MetadataCopyFailed;
        while (remaining != 0) {
            const chunk: u32 = @intCast(@min(remaining, buffer.len));
            if (BackupRead(from, &buffer, chunk, &bytes, 0, 0, &read_context) == 0 or bytes != chunk) return error.MetadataCopyFailed;
            if (BackupWrite(to, &buffer, chunk, &bytes, 0, 0, &write_context) == 0 or bytes != chunk) return error.MetadataCopyFailed;
            remaining -= chunk;
        }
    }
}

fn discardTemporary(handle: windows.HANDLE) void {
    var delete_file: u32 = 1;
    if (SetFileInformationByHandle(handle, 4, &delete_file, @sizeOf(u32)) == 0)
        std.log.warn("no se pudo borrar el temporal confinado: win32={d}", .{GetLastError()});
}

/// Owns the final object AND all its parents until the mutation has finished.
/// Root must outlive this value.
const WinMutation = struct {
    root: *const Root,
    handles: std.ArrayList(windows.HANDLE) = .empty,
    object: Identity = undefined,
    version: ?FileVersion = null,

    pub fn handle(self: *const Mutation) windows.HANDLE {
        return self.handles.items[self.handles.items.len - 1];
    }

    pub fn deinit(self: *Mutation) void {
        var i = self.handles.items.len;
        while (i > 0) {
            i -= 1;
            _ = CloseHandle(self.handles.items[i]);
        }
        self.handles.deinit(self.root.allocator);
    }

    fn closeLeaf(self: *Mutation) void {
        _ = CloseHandle(self.handles.pop().?);
    }

    fn validate(self: *const Mutation) !void {
        for (self.root.handles.items) |h| _ = try attributes(h);
        for (self.handles.items) |h| _ = try attributes(h);
        try rejectHardLinks(self.handle());
        const now = try identity(self.handle());
        if (now.volume != self.object.volume or !std.mem.eql(u8, &now.file, &self.object.file)) return error.RootChanged;
    }

    pub fn readAlloc(self: *Mutation, a: std.mem.Allocator, max: usize) ![]u8 {
        try self.validate();
        const before = try fileStamp(self.handle());
        const data = try readHandleAlloc(self.handle(), a, max);
        errdefer a.free(data);
        if (before.size != data.len or !std.meta.eql(before, try fileStamp(self.handle()))) return error.FileChanged;
        var digest: SaveDigest = undefined;
        SaveHash.hash(data, &digest, .{});
        self.version = .{ .stamp = before, .digest = digest };
        return data;
    }

    pub fn writeAll(self: *const Mutation, data: []const u8) !void {
        try self.validate();
        if (SetFilePointerEx(self.handle(), 0, null, 0) == 0) return error.WriteFailed;
        if (SetEndOfFile(self.handle()) == 0) return error.WriteFailed;
        var offset: usize = 0;
        while (offset < data.len) {
            var count: u32 = 0;
            if (WriteFile(self.handle(), data.ptr + offset, @intCast(@min(data.len - offset, std.math.maxInt(u32))), &count, null) == 0 or count == 0) return error.WriteFailed;
            offset += count;
        }
        if (SetEndOfFile(self.handle()) == 0) return error.WriteFailed;
    }

    fn publish(self: *Mutation, relative: []const u8, target: ?*Mutation) !void {
        try self.validate();
        if (target) |file| {
            // ReplaceFileW tries to reopen the parent for write and fails (1175)
            // with our no-share-write directory handles. Copy by handle instead.
            const old = try basicInfo(file.handle());
            const ordinary_attributes = 0x31a7;
            if (old.attributes & ~@as(u32, ordinary_attributes) != 0) return error.MetadataCopyFailed;
            if (old.attributes & 1 != 0) return error.AccessDenied;
            try copyBackupStreams(file.handle(), self.handle());
            var info: BasicInfo = .{ .created = old.created, .accessed = old.accessed, .written = 0, .changed = 0, .attributes = old.attributes };
            if (SetFileInformationByHandle(self.handle(), 0, &info, @sizeOf(BasicInfo)) == 0) return error.MetadataCopyFailed;
        }
        if (FlushFileBuffers(self.handle()) == 0) return error.WriteFailed;

        const leaf = leafName(relative);
        const RenameInfo = extern struct {
            flags: u32 = 0,
            root_directory: ?windows.HANDLE = null,
            name_len: u32 = 0,
            name: [256]u16 = undefined,
        };
        var info: RenameInfo = .{};
        const len = try std.unicode.utf8ToUtf16Le(&info.name, leaf);
        if (len >= info.name.len) return error.NameTooLong;
        info.name[len] = 0;
        info.name_len = @intCast(len * @sizeOf(u16));
        const bytes = @offsetOf(RenameInfo, "name") + info.name_len + @sizeOf(u16);
        if (@import("builtin").is_test) if (atomic_publish_hook) |hook| try hook();
        if (target) |file| {
            const a = self.root.allocator;
            const parent = if (self.handles.items.len == 1) self.root.dir().handle else self.handles.items[self.handles.items.len - 2];
            const current = openChildSharing(a, parent, leaf, 0x80000000 | DELETE_ACCESS | READ_ATTRIBUTES, 1, false, 7) catch |err| switch (err) {
                error.FileNotFound => return error.FileChanged,
                error.SharingViolation => return error.FileInUse,
                else => return err,
            };
            defer _ = CloseHandle(current);
            _ = try attributes(current);
            try rejectHardLinks(current);
            const expected = file.version orelse return error.FileChanged;
            const stamp = try fileStamp(current);
            if (!std.meta.eql(expected.stamp.id, stamp.id) or expected.stamp.size != stamp.size) return error.FileChanged;
            const now = try captureVersion(current, stamp);
            if (!std.mem.eql(u8, &expected.digest, &now.digest)) return error.FileChanged;
            if ((try basicInfo(current)).attributes & 1 != 0) return error.AccessDenied;
            file.closeLeaf();
            info.flags = 1 | 2; // FILE_RENAME_REPLACE_IF_EXISTS | FILE_RENAME_POSIX_SEMANTICS
        }
        var status_block: windows.IO_STATUS_BLOCK = undefined;
        const status = NtSetInformationFile(self.handle(), &status_block, &info, @intCast(bytes), 65); // FileRenameInformationEx
        if (status != .SUCCESS) {
            if (status == .OBJECT_NAME_COLLISION) return error.FileChanged;
            if (status == .SHARING_VIOLATION) return error.FileInUse;
            std.log.warn("no se pudo reemplazar el archivo confinado: {s}", .{@tagName(status)});
            return error.WriteFailed;
        }
    }

    pub fn remove(self: *const Mutation) !void {
        try self.validate();
        var remove_file: u32 = 1;
        if (SetFileInformationByHandle(self.handle(), 4, &remove_file, @sizeOf(u32)) == 0) return error.DeleteFailed;
    }
};

fn readHandleAlloc(handle: windows.HANDLE, a: std.mem.Allocator, max: usize) ![]u8 {
    var size: i64 = 0;
    if (GetFileSizeEx(handle, &size) == 0 or size < 0) return error.ReadFailed;
    if (size > max) return error.FileTooLarge;
    const data = try a.alloc(u8, @intCast(size));
    errdefer a.free(data);
    if (SetFilePointerEx(handle, 0, null, 0) == 0) return error.ReadFailed;
    var offset: usize = 0;
    while (offset < data.len) {
        var count: u32 = 0;
        if (ReadFile(handle, data.ptr + offset, @intCast(@min(data.len - offset, std.math.maxInt(u32))), &count, null) == 0 or count == 0) return error.ReadFailed;
        offset += count;
    }
    return data;
}

fn removeTreeHandle(root: *const Root, io: std.Io, handle: windows.HANDLE, expected: []const u8) anyerror!void {
    const attrs = try validateOpened(root.allocator, handle, root.canonical, expected);
    try rejectHardLinks(handle);
    if (attrs & DIRECTORY != 0) {
        var iterator = (std.Io.Dir{ .handle = handle }).iterate();
        while (try iterator.next(io)) |entry| {
            try validateRelative(entry.name);
            const child = try openChild(root.allocator, handle, entry.name, DELETE_ACCESS | READ_ATTRIBUTES | LIST_DIRECTORY, 1, null);
            defer _ = CloseHandle(child);
            const name = try std.fmt.allocPrint(root.allocator, "{s}" ++ std.fs.path.sep_str ++ "{s}", .{ expected, entry.name });
            defer root.allocator.free(name);
            try removeTreeHandle(root, io, child, name);
        }
    }
    var remove_file: u32 = 1;
    if (SetFileInformationByHandle(handle, 4, &remove_file, @sizeOf(u32)) == 0) return error.DeleteFailed;
}

/// Materialize a selected root using the nearest existing, pinned ancestor.
/// Transfer its handles: even a newly created root is never reopened by name.
pub fn createRoot(a: std.mem.Allocator, path: []const u8) !Root {
    if (!is_windows) return posix.createRoot(a, path);
    if (!std.fs.path.isAbsoluteWindows(path)) return error.SandboxDenied;
    const normalized = try std.fs.path.resolveWindows(a, &.{path});
    defer a.free(normalized);
    var ancestor: []const u8 = normalized;
    while (true) {
        var root = Root.initMutation(a, ancestor) catch |err| switch (err) {
            error.FileNotFound => {
                ancestor = std.fs.path.dirnameWindows(ancestor) orelse return err;
                continue;
            },
            else => return err,
        };
        if (ancestor.len == normalized.len) return root;
        errdefer root.deinit();
        const relative = try root.relativePath(normalized);
        defer a.free(relative);
        var created = try root.openMutation(relative, .directory);
        defer created.deinit();
        const object = try identity(created.handle());
        const canonical = try a.dupe(u8, normalized);
        errdefer a.free(canonical);
        try root.handles.appendSlice(a, created.handles.items);
        created.handles.clearRetainingCapacity();
        a.free(root.canonical);
        root.canonical = canonical;
        root.object = object;
        return root;
    }
}

/// Existing root only; returns an owned canonical path. Reparse roots and
/// aliases introduced anywhere in the selected path are denied explicitly.
pub fn strictRoot(a: std.mem.Allocator, path: []const u8) ![]u8 {
    if (!is_windows) return posix.strictRoot(a, path);
    var root = try Root.init(a, path);
    defer root.deinit();
    return a.dupe(u8, root.canonical);
}

/// A directory that may not exist yet. Its closest existing ancestor must
/// pass the same no-reparse and canonical/lexical identity checks as a root.
/// Callers that create it retain Root.init(ancestor) while doing the mutation.
pub fn strictNewPath(a: std.mem.Allocator, path: []const u8) ![]u8 {
    if (!is_windows) return posix.strictNewPath(a, path);
    if (!std.fs.path.isAbsoluteWindows(path) or std.mem.indexOfScalar(u8, path, 0) != null) return error.SandboxDenied;
    const lexical = try std.fs.path.resolveWindows(a, &.{path});
    errdefer a.free(lexical);
    var ancestor: []const u8 = lexical;
    while (true) {
        var root = Root.init(a, ancestor) catch |e| switch (e) {
            error.FileNotFound => {
                ancestor = std.fs.path.dirnameWindows(ancestor) orelse return error.FileNotFound;
                continue;
            },
            else => return e,
        };
        defer root.deinit();
        return lexical;
    }
}

test "E5.20 E-127 ronda2: strictRoot y handles rechazan entradas y destino ajeno" {
    if (!is_windows) return @import("platform.zig").skip("T9: semantica Win32 (reparse, junction, ADS, 8.3, nombres finales); equivalente POSIX en confined_posix.zig");
    const a = std.testing.allocator;
    var threaded = std.Io.Threaded.init(a, .{});
    defer threaded.deinit();
    const io = threaded.io();
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.createDirPath(io, "root");
    const root_path = try tmp.dir.realPathFileAlloc(io, "root", a);
    defer a.free(root_path);
    const owned = try strictRoot(a, root_path);
    defer a.free(owned);
    try std.testing.expect(samePath(root_path, owned));
    var root = try Root.init(a, root_path);
    defer root.deinit();
    var failing = std.testing.FailingAllocator.init(a, .{ .fail_index = 0 });
    const no_memory = failing.allocator();
    try std.testing.expectError(error.OutOfMemory, Root.init(no_memory, root_path));
    try std.testing.expectError(error.OutOfMemory, strictRoot(no_memory, root_path));
    try std.testing.expectError(error.OutOfMemory, strictNewPath(no_memory, root_path));
    const saved_allocator = root.allocator;
    root.allocator = no_memory;
    const no_memory_open = root.open("file");
    root.allocator = saved_allocator;
    try std.testing.expectError(error.OutOfMemory, no_memory_open);
    for ([_][]const u8{ "", "../outside", "file:stream", "a//b", "C:\\outside", "./file" }) |invalid| {
        try std.testing.expectError(error.SandboxDenied, root.open(invalid));
    }
    try std.testing.expectError(error.FileNotFound, root.open("missing"));
    try std.testing.expectError(error.SandboxDenied, strictRoot(a, "relative"));
    try std.testing.expectError(error.SandboxDenied, strictRoot(a, "C:\\bad\x00path"));
    try std.testing.expectError(error.FileNotFound, strictRoot(a, "Z:\\missing-e520-root"));
    try std.testing.expectError(error.SandboxDenied, strictNewPath(a, "relative"));
    try std.testing.expectError(error.SandboxDenied, strictNewPath(a, "C:\\bad\x00path"));
    try std.testing.expectError(error.FileNotFound, strictNewPath(a, "Z:\\missing-e520-root"));
    const future = try std.fmt.allocPrint(a, "{s}" ++ std.fs.path.sep_str ++ "new" ++ std.fs.path.sep_str ++ "directory", .{root_path});
    defer a.free(future);
    const future_canonical = try strictNewPath(a, future);
    defer a.free(future_canonical);
    try std.testing.expectEqualStrings(future, future_canonical);

    const parent = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(parent);
    const outside = try std.fmt.allocPrint(a, "{s}" ++ std.fs.path.sep_str ++ "outside.txt", .{parent});
    defer a.free(outside);
    var created = try tmp.dir.createFile(io, "outside.txt", .{});
    created.close(io);
    const handle = try openNoFollow(a, outside);
    defer _ = CloseHandle(handle);
    // Guardia directa del MISMO handle: abrir un archivo externo no lo vuelve
    // seguro aunque el nombre esperado fuese proporcionado por el llamador.
    try std.testing.expectError(error.SandboxDenied, validateOpened(a, handle, root.canonical, outside));
    try std.testing.expect(!inside("C:\\root", "C:\\root-other\\x"));
}

test "SEC-FS mutation retains the file and parents through truncation and deletion" {
    if (!is_windows) return @import("platform.zig").skip("T9: semantica Win32 (reparse, junction, ADS, 8.3, nombres finales); equivalente POSIX en confined_posix.zig");
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const path = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(path);
    var root = try Root.initMutation(a, path);
    defer root.deinit();
    try root.writeFile("parent/child.txt", "long original content");
    {
        var file = try root.openMutation("parent/child.txt", .existing);
        defer file.deinit();
        const before = try file.readAlloc(a, 128);
        defer a.free(before);
        try std.testing.expectEqualStrings("long original content", before);
        const Rename = struct {
            extern "kernel32" fn MoveFileExW([*:0]const u16, [*:0]const u16, u32) callconv(.winapi) c_int;
        };
        const from = try std.fmt.allocPrint(a, "{s}" ++ std.fs.path.sep_str ++ "parent", .{path});
        defer a.free(from);
        const to = try std.fmt.allocPrint(a, "{s}" ++ std.fs.path.sep_str ++ "moved", .{path});
        defer a.free(to);
        const from_w = try std.unicode.utf8ToUtf16LeAllocZ(a, from);
        defer a.free(from_w);
        const to_w = try std.unicode.utf8ToUtf16LeAllocZ(a, to);
        defer a.free(to_w);
        try std.testing.expectEqual(@as(c_int, 0), Rename.MoveFileExW(from_w, to_w, 0));
        const code = GetLastError();
        try std.testing.expect(code == 32 or code == 5);
        try file.writeAll("new");
        const after = try file.readAlloc(a, 128);
        defer a.free(after);
        try std.testing.expectEqualStrings("new", after);
    }
    try root.removeFile("parent/child.txt");
    try std.testing.expectError(error.FileNotFound, root.open("parent/child.txt"));
    try root.writeFile("parent/deep/new.txt", "remove tree");
    try root.removeTree(io, "parent");
    try std.testing.expectError(error.FileNotFound, root.open("parent"));
}

test "SEC-FS deterministic junction swap before component open writes zero bytes outside" {
    if (!is_windows) return @import("platform.zig").skip("T9: semantica Win32 (reparse, junction, ADS, 8.3, nombres finales); equivalente POSIX en confined_posix.zig");
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.createDirPath(io, "work/switch");
    try tmp.dir.createDirPath(io, "outside");
    try tmp.dir.writeFile(io, .{ .sub_path = "outside/target.txt", .data = "sentinel" });
    const path = try tmp.dir.realPathFileAlloc(io, "work", a);
    defer a.free(path);
    var root = try Root.initMutation(a, path);
    defer root.deinit();
    const Swap = struct {
        fn before(r: *const Root, _: []const u8, component: []const u8) !void {
            if (!std.mem.eql(u8, component, "switch")) return;
            mutation_open_hook = null;
            const link = try std.fmt.allocPrint(r.allocator, "{s}" ++ std.fs.path.sep_str ++ "switch", .{r.canonical});
            defer r.allocator.free(link);
            const outside = try std.fmt.allocPrint(r.allocator, "{s}" ++ std.fs.path.sep_str ++ "outside", .{std.fs.path.dirnameWindows(r.canonical).?});
            defer r.allocator.free(outside);
            const Remove = struct {
                extern "kernel32" fn RemoveDirectoryW([*:0]const u16) callconv(.winapi) c_int;
            };
            const link_w = try std.unicode.utf8ToUtf16LeAllocZ(r.allocator, link);
            defer r.allocator.free(link_w);
            try std.testing.expect(Remove.RemoveDirectoryW(link_w) != 0);
            var mk = try @import("providers").github.runCmdCaptureWin32(r.allocator, &.{ "cmd.exe", "/d", "/c", "mklink", "/J", link, outside }, null);
            defer mk.deinit(r.allocator);
            try std.testing.expectEqual(@as(u32, 0), mk.exit_code);
        }
    };
    mutation_open_hook = Swap.before;
    defer mutation_open_hook = null;
    defer tmp.dir.deleteDir(io, "work/switch") catch |e| std.debug.print("SEC-FS junction cleanup: {s}\n", .{@errorName(e)});
    try std.testing.expectError(error.SandboxDenied, root.writeFile("switch/target.txt", "corrupted"));
    try std.testing.expect(mutation_open_hook == null);
    try std.testing.expectError(error.SandboxDenied, root.writeFile("switch/new.txt", "escaped"));
    try std.testing.expectError(error.SandboxDenied, root.createDirPath("switch/newdir/deep"));
    try std.testing.expectError(error.SandboxDenied, root.removeFile("switch/target.txt"));
    try std.testing.expectError(error.SandboxDenied, root.removeTree(io, "switch"));
    const outside = try tmp.dir.readFileAlloc(io, "outside/target.txt", a, .limited(128));
    defer a.free(outside);
    try std.testing.expectEqualStrings("sentinel", outside);
    try std.testing.expectError(error.FileNotFound, tmp.dir.openFile(io, "outside/new.txt", .{}));
    try std.testing.expectError(error.FileNotFound, tmp.dir.openDir(io, "outside/newdir", .{}));
}

test "SEC-FS ADS devices aliases extended namespace and long Unicode paths" {
    if (!is_windows) return @import("platform.zig").skip("T9: semantica Win32 (reparse, junction, ADS, 8.3, nombres finales); equivalente POSIX en confined_posix.zig");
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const path = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(path);
    var root = try Root.initMutation(a, path);
    defer root.deinit();
    for ([_][]const u8{ "file:stream", "CON", "NUL.txt", "aux", "COM1", "LPT9.txt", "COM¹", "CON .txt", "dir/../outside", "a//b", "file.", "file ", "\\\\?\\C:\\evil" }) |invalid| {
        try std.testing.expectError(error.SandboxDenied, root.writeFile(invalid, "evil"));
    }
    const extended = try std.fmt.allocPrint(a, "\\\\?\\{s}\\x", .{path});
    defer a.free(extended);
    try std.testing.expectError(error.SandboxDenied, root.relativePath(extended));
    const absolute_slash = try std.fmt.allocPrint(a, "{s}/Mixed/Unicode-ñ.txt", .{path});
    defer a.free(absolute_slash);
    std.mem.replaceScalar(u8, absolute_slash, '\\', '/');
    const relative = try root.relativePath(absolute_slash);
    defer a.free(relative);
    try root.writeFile(relative, "slash");
    const lower = try root.readFileAlloc(a, "mixed/Unicode-ñ.txt", 128);
    defer a.free(lower);
    try std.testing.expectEqualStrings("slash", lower);
    const new_root_slash = try std.fmt.allocPrint(a, "{s}/new/selected", .{path});
    defer a.free(new_root_slash);
    std.mem.replaceScalar(u8, new_root_slash, '\\', '/');
    var selected = try createRoot(a, new_root_slash);
    defer selected.deinit();
    try selected.writeFile("works.txt", "retained");
    const long = "directorio-largo-para-superar-max-path/" ** 8 ++ "música-日本語.txt";
    try root.writeFile(long, "Unicode sin truncar");
    const content = try root.readFileAlloc(a, long, 128);
    defer a.free(content);
    try std.testing.expectEqualStrings("Unicode sin truncar", content);
}

// Reparse point de archivo que cualquier usuario puede crear: no exige
// SeCreateSymbolicLinkPrivilege ni modo desarrollador. Se usa una etiqueta sin
// asignar con el bit Microsoft (0x80000000) y sin bits de name-surrogate/latencia.
// En esta maquina (Windows 11 26200) NTFS rechaza con ERROR_IO_REPARSE_DATA_INVALID
// (4392) los REPARSE_GUID_DATA_BUFFER de etiqueta ajena, de ahi el buffer generico.
const SENTINEL_REPARSE_TAG: u32 = 0x80001D0A;
const FSCTL_SET_REPARSE_POINT: u32 = 0x000900A4;
const FSCTL_GET_REPARSE_POINT: u32 = 0x000900A8;
const FSCTL_DELETE_REPARSE_POINT: u32 = 0x000900AC;
const REPARSE_HEADER: usize = 8; // tag u32, longitud u16, reservado u16
const GENERIC_READ_WRITE: u32 = 0xc0000000;

const DeviceControl = struct {
    extern "kernel32" fn DeviceIoControl(windows.HANDLE, u32, ?*const anyopaque, u32, ?*anyopaque, u32, ?*u32, ?*anyopaque) callconv(.winapi) c_int;
};

fn reparseBuffer(payload: []const u8) [REPARSE_HEADER + 4]u8 {
    std.debug.assert(payload.len <= 4);
    var buffer: [REPARSE_HEADER + 4]u8 = [_]u8{0} ** (REPARSE_HEADER + 4);
    std.mem.writeInt(u32, buffer[0..4], SENTINEL_REPARSE_TAG, .little);
    std.mem.writeInt(u16, buffer[4..6], @intCast(payload.len), .little);
    @memcpy(buffer[REPARSE_HEADER..][0..payload.len], payload);
    return buffer;
}

/// Marca un archivo existente con un reparse point sin privilegios.
fn markReparse(a: std.mem.Allocator, path: []const u8) !void {
    const handle = try openNoFollowAccess(a, path, GENERIC_READ_WRITE, null);
    defer _ = CloseHandle(handle);
    const buffer = reparseBuffer("SEC!");
    var returned: u32 = 0;
    if (DeviceControl.DeviceIoControl(handle, FSCTL_SET_REPARSE_POINT, &buffer, buffer.len, null, 0, &returned, null) == 0) {
        std.debug.print("SEC-FS symlink: FSCTL_SET_REPARSE_POINT fallo ({d})\n", .{GetLastError()});
        return error.TestUnexpectedResult;
    }
}

fn clearReparse(a: std.mem.Allocator, path: []const u8) void {
    const handle = openNoFollowAccess(a, path, GENERIC_READ_WRITE, null) catch return;
    defer _ = CloseHandle(handle);
    const buffer = reparseBuffer("");
    var returned: u32 = 0;
    _ = DeviceControl.DeviceIoControl(handle, FSCTL_DELETE_REPARSE_POINT, &buffer, REPARSE_HEADER, null, 0, &returned, null);
}

/// El reparse point sigue presente con la misma etiqueta y datos (no se toco).
fn expectReparseIntact(a: std.mem.Allocator, path: []const u8) !void {
    const handle = try openNoFollowAccess(a, path, 0x80000000, null);
    defer _ = CloseHandle(handle);
    try std.testing.expectError(error.SandboxDenied, attributes(handle));
    var out: [1024]u8 = undefined;
    var returned: u32 = 0;
    try std.testing.expect(DeviceControl.DeviceIoControl(handle, FSCTL_GET_REPARSE_POINT, null, 0, &out, out.len, &returned, null) != 0);
    const expected = reparseBuffer("SEC!");
    try std.testing.expectEqualSlices(u8, &expected, out[0..returned]);
}

test "SEC-FS file symlink never truncates its external target" {
    if (!is_windows) return @import("platform.zig").skip("T9: semantica Win32 (reparse, junction, ADS, 8.3, nombres finales); equivalente POSIX en confined_posix.zig");
    const Link = struct {
        extern "kernel32" fn CreateSymbolicLinkW([*:0]const u16, [*:0]const u16, u32) callconv(.winapi) u8;
    };
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.createDirPath(io, "work");
    try tmp.dir.writeFile(io, .{ .sub_path = "outside.txt", .data = "sentinel" });
    const path = try tmp.dir.realPathFileAlloc(io, "work", a);
    defer a.free(path);
    const link = try std.fmt.allocPrint(a, "{s}" ++ std.fs.path.sep_str ++ "link.txt", .{path});
    defer a.free(link);
    const target = try tmp.dir.realPathFileAlloc(io, "outside.txt", a);
    defer a.free(target);
    const link_w = try std.unicode.utf8ToUtf16LeAllocZ(a, link);
    defer a.free(link_w);
    const target_w = try std.unicode.utf8ToUtf16LeAllocZ(a, target);
    defer a.free(target_w);
    var fallback = false;
    if (Link.CreateSymbolicLinkW(link_w, target_w, 2) == 0) {
        if (GetLastError() != 1314) return error.TestUnexpectedResult;
        // Sin privilegio de symlink: mismo escenario con un reparse point de
        // archivo que cualquier usuario puede crear. Ejercita el mismo rechazo
        // generico por atributo REPARSE del handle abierto sin seguirlo.
        fallback = true;
        try tmp.dir.writeFile(io, .{ .sub_path = "work/link.txt", .data = "marcador-intacto" });
        try markReparse(a, link);
    }
    defer if (fallback) clearReparse(a, link);
    std.debug.print("{s}\n", .{if (fallback) "SEC-FS symlink: respaldo reparse (etiqueta 0x80001D0A)" else "SEC-FS symlink: privilegiado"});
    var root = try Root.initMutation(a, path);
    defer root.deinit();
    try std.testing.expectError(error.SandboxDenied, root.writeFile("link.txt", "evil"));
    try std.testing.expectError(error.SandboxDenied, root.openMutation("link.txt", .existing));
    const bytes = try tmp.dir.readFileAlloc(io, "outside.txt", a, .limited(128));
    defer a.free(bytes);
    try std.testing.expectEqualStrings("sentinel", bytes);
    if (fallback) {
        try expectReparseIntact(a, link);
        clearReparse(a, link);
        const marked = try tmp.dir.readFileAlloc(io, "work/link.txt", a, .limited(128));
        defer a.free(marked);
        try std.testing.expectEqualStrings("marcador-intacto", marked);
    }
}

test "SEC-FS preexisting external hardlink rejects write and copy without truncation" {
    if (!is_windows) return @import("platform.zig").skip("T9: semantica Win32 (reparse, junction, ADS, 8.3, nombres finales); equivalente POSIX en confined_posix.zig");
    const Link = struct {
        extern "kernel32" fn CreateHardLinkW([*:0]const u16, [*:0]const u16, ?*anyopaque) callconv(.winapi) c_int;
    };
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.createDirPath(io, "work");
    try tmp.dir.writeFile(io, .{ .sub_path = "outside.txt", .data = "external sentinel must remain byte-for-byte intact" });
    try tmp.dir.writeFile(io, .{ .sub_path = "work/source.txt", .data = "replacement" });
    const path = try tmp.dir.realPathFileAlloc(io, "work", a);
    defer a.free(path);
    const target = try tmp.dir.realPathFileAlloc(io, "outside.txt", a);
    defer a.free(target);
    const link = try std.fmt.allocPrint(a, "{s}" ++ std.fs.path.sep_str ++ "alias.txt", .{path});
    defer a.free(link);
    const target_w = try std.unicode.utf8ToUtf16LeAllocZ(a, target);
    defer a.free(target_w);
    const link_w = try std.unicode.utf8ToUtf16LeAllocZ(a, link);
    defer a.free(link_w);
    try std.testing.expect(Link.CreateHardLinkW(link_w, target_w, null) != 0);
    var root = try Root.initMutation(a, path);
    defer root.deinit();
    try std.testing.expectError(error.HardLinkDenied, root.writeFile("alias.txt", "evil"));
    try std.testing.expectError(error.HardLinkDenied, root.openMutation("alias.txt", .existing));
    try std.testing.expectError(error.HardLinkDenied, root.copyFile(&root, "source.txt", "alias.txt"));
    const bytes = try tmp.dir.readFileAlloc(io, "outside.txt", a, .limited(128));
    defer a.free(bytes);
    try std.testing.expectEqualStrings("external sentinel must remain byte-for-byte intact", bytes);
}

test "SEC-FS actual 8.3 alias cannot select a different canonical name" {
    if (!is_windows) return @import("platform.zig").skip("T9: semantica Win32 (reparse, junction, ADS, 8.3, nombres finales); equivalente POSIX en confined_posix.zig");
    const Short = struct {
        extern "kernel32" fn GetShortPathNameW([*:0]const u16, [*]u16, u32) callconv(.winapi) u32;
    };
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.writeFile(io, .{ .sub_path = "LongFilenameForAlias.txt", .data = "sentinel" });
    const path = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(path);
    const full = try tmp.dir.realPathFileAlloc(io, "LongFilenameForAlias.txt", a);
    defer a.free(full);
    const wide = try std.unicode.utf8ToUtf16LeAllocZ(a, full);
    defer a.free(wide);
    var short: [32768]u16 = undefined;
    const n = Short.GetShortPathNameW(wide, &short, short.len);
    try std.testing.expect(n > 0 and n < short.len);
    const short_utf8 = try std.unicode.utf16LeToUtf8Alloc(a, short[0..n]);
    defer a.free(short_utf8);
    const basename = std.fs.path.basenameWindows(short_utf8);
    if (std.ascii.eqlIgnoreCase(basename, "LongFilenameForAlias.txt")) {
        std.debug.print("SKIPPED 8.3 alias: volume did not create a short name\n", .{});
        return @import("platform.zig").skip("T9: el volumen no genera nombres cortos 8.3 (NtfsDisable8dot3NameCreation); no hay alias que probar");
    }
    var root = try Root.initMutation(a, path);
    defer root.deinit();
    try std.testing.expectError(error.SandboxDenied, root.writeFile(basename, "evil"));
    const bytes = try root.readFileAlloc(a, "LongFilenameForAlias.txt", 128);
    defer a.free(bytes);
    try std.testing.expectEqualStrings("sentinel", bytes);
}

test "E5.20 E-127 ronda2: handle retenido bloquea reemplazo de raiz" {
    if (!is_windows) return @import("platform.zig").skip("T9: semantica Win32 (reparse, junction, ADS, 8.3, nombres finales); equivalente POSIX en confined_posix.zig");
    const a = std.testing.allocator;
    var threaded = std.Io.Threaded.init(a, .{});
    defer threaded.deinit();
    const io = threaded.io();
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.createDirPath(io, "root");
    const path = try tmp.dir.realPathFileAlloc(io, "root", a);
    defer a.free(path);
    var root = try Root.init(a, path);
    defer root.deinit();
    if (tmp.dir.rename("root", tmp.dir, "replaced", io)) |_| {
        return error.TestUnexpectedResult;
    } else |e| {
        try std.testing.expect(e == error.AccessDenied or e == error.FileBusy);
    }
    var iter = root.dir().iterate();
    try std.testing.expect((try iter.next(io)) == null);
}

test "E5.20 E-127 ronda2: atributos del handle y raiz junction con ancestro alias" {
    if (!is_windows) return @import("platform.zig").skip("T9: semantica Win32 (reparse, junction, ADS, 8.3, nombres finales); equivalente POSIX en confined_posix.zig");
    const a = std.testing.allocator;
    var threaded = std.Io.Threaded.init(a, .{});
    defer threaded.deinit();
    const io = threaded.io();
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.createDirPath(io, "outside/child");
    const parent = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(parent);
    const outside = try tmp.dir.realPathFileAlloc(io, "outside", a);
    defer a.free(outside);
    const link = try std.fmt.allocPrint(a, "{s}" ++ std.fs.path.sep_str ++ "alias", .{parent});
    defer a.free(link);
    var mk = try @import("providers").github.runCmdCaptureWin32(a, &.{ "cmd.exe", "/d", "/c", "mklink", "/J", link, outside }, null);
    defer mk.deinit(a);
    try std.testing.expectEqual(@as(u32, 0), mk.exit_code);
    defer tmp.dir.deleteDir(io, "alias") catch |e| std.debug.print("confined root junction cleanup: {s}\n", .{@errorName(e)});
    const handle = try openNoFollow(a, link);
    defer _ = CloseHandle(handle);
    // Controles directos: retirar OPEN_REPARSE_POINT o el rechazo de atributos
    // debe poner esta asercion en rojo aunque siga viva la guarda canonica.
    try std.testing.expectError(error.SandboxDenied, attributes(handle));
    try std.testing.expectError(error.SandboxDenied, Root.init(a, link));
    try std.testing.expectError(error.SandboxDenied, strictRoot(a, link));
    const ancestor_alias = try std.fmt.allocPrint(a, "{s}" ++ std.fs.path.sep_str ++ "child", .{link});
    defer a.free(ancestor_alias);
    try std.testing.expectError(error.SandboxDenied, Root.init(a, ancestor_alias));
    const new_alias_child = try std.fmt.allocPrint(a, "{s}" ++ std.fs.path.sep_str ++ "missing" ++ std.fs.path.sep_str ++ "directory", .{link});
    defer a.free(new_alias_child);
    try std.testing.expectError(error.SandboxDenied, strictNewPath(a, new_alias_child));
    const regular_handle = try openNoFollow(a, outside);
    defer _ = CloseHandle(regular_handle);
    // Misma raiz canonica, nombre lexico distinto: no aceptar un alias que
    // ocultase un reparse cuando ambos toplevels coinciden.
    try std.testing.expectError(error.SandboxDenied, validateOpened(a, regular_handle, parent, link));
    try std.testing.expectError(error.SandboxDenied, validateRootOpened(a, regular_handle, link));
}

test "G4f project writes replace the entry and discard a failed staged write" {
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{ .iterate = true });
    defer tmp.cleanup();
    try tmp.dir.writeFile(io, .{ .sub_path = "target.txt", .data = "original content" });
    const path = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(path);
    var root = try Root.initMutation(a, path);
    defer root.deinit();
    const old_identity = blk: {
        const old = try root.open("target.txt");
        defer old.close(io);
        break :blk try identity(old.handle);
    };
    try root.writeFile("target.txt", "replacement");
    const new = try root.open("target.txt");
    const new_identity = blk: {
        defer new.close(io);
        break :blk try identity(new.handle);
    };
    try std.testing.expect(!std.mem.eql(u8, &old_identity.file, &new_identity.file));

    const Injection = struct {
        fn fail() error{WriteFailed}!void {
            return error.WriteFailed;
        }
    };
    atomic_publish_hook = Injection.fail;
    defer atomic_publish_hook = null;
    try std.testing.expectError(error.WriteFailed, root.writeFile("target.txt", "partial"));
    try std.testing.expectError(error.WriteFailed, root.writeFile("new.txt", "partial"));
    const content = try root.readFileAlloc(a, "target.txt", 128);
    defer a.free(content);
    try std.testing.expectEqualStrings("replacement", content);
    var entries = tmp.dir.iterate();
    try std.testing.expectEqualStrings("target.txt", (try entries.next(io)).?.name);
    try std.testing.expect((try entries.next(io)) == null);
}

test "G4g preserves a save made after the edit was read" {
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{ .iterate = true });
    defer tmp.cleanup();
    try tmp.dir.writeFile(io, .{ .sub_path = "target.txt", .data = "old\r\nline\n" });
    const path = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(path);
    var root = try Root.initMutation(a, path);
    defer root.deinit();
    var edit = try root.openMutation("target.txt", .edit);
    defer edit.deinit();
    const original = try edit.readAlloc(a, 128);
    defer a.free(original);
    try std.testing.expectEqualStrings("old\r\nline\n", original);

    const Editor = struct {
        threadlocal var dir: std.Io.Dir = undefined;
        fn save() error{WriteFailed}!void {
            dir.writeFile(std.testing.io, .{ .sub_path = "target.txt", .data = "editor saved\n" }) catch return error.WriteFailed;
        }
    };
    Editor.dir = tmp.dir;
    atomic_publish_hook = Editor.save;
    defer atomic_publish_hook = null;
    try std.testing.expectError(error.FileChanged, root.replaceFile("target.txt", "new\r\nline\n", &edit));
    const saved = try root.readFileAlloc(a, "target.txt", 128);
    defer a.free(saved);
    try std.testing.expectEqualStrings("editor saved\n", saved);
    var entries = tmp.dir.iterate();
    try std.testing.expectEqualStrings("target.txt", (try entries.next(io)).?.name);
    try std.testing.expect((try entries.next(io)) == null);
}

test "G4g handles destination sharing while publishing a staged write" {
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{ .iterate = true });
    defer tmp.cleanup();
    try tmp.dir.writeFile(io, .{ .sub_path = "target.txt", .data = "original" });
    const path = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(path);
    var root = try Root.initMutation(a, path);
    defer root.deinit();
    const expected = if (is_windows) blk: {
        const target = try std.fs.path.join(a, &.{ path, "target.txt" });
        defer a.free(target);
        const locked = try openNoFollowAccess(a, target, 0x80000000, null);
        defer _ = CloseHandle(locked);
        try std.testing.expectError(error.FileInUse, root.writeFile("target.txt", "replacement"));
        break :blk "original";
    } else blk: {
        const reader = try root.open("target.txt");
        defer reader.close(io);
        try root.writeFile("target.txt", "replacement");
        break :blk "replacement";
    };
    const saved = try root.readFileAlloc(a, "target.txt", 128);
    defer a.free(saved);
    try std.testing.expectEqualStrings(expected, saved);
    var entries = tmp.dir.iterate();
    try std.testing.expectEqualStrings("target.txt", (try entries.next(io)).?.name);
    try std.testing.expect((try entries.next(io)) == null);
}

test "G4h digest detects a same-size save with the original mtime" {
    try testSaveDigest("other", false);
}

test "G4h digest permits a timestamp-only update" {
    try testSaveDigest(null, true);
}

fn testSaveDigest(concurrent_bytes: ?[]const u8, change_mtime: bool) !void {
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{ .iterate = true });
    defer tmp.cleanup();
    const Editor = struct {
        threadlocal var dir: std.Io.Dir = undefined;
        threadlocal var bytes: ?[]const u8 = null;
        threadlocal var timestamp: std.Io.Timestamp = undefined;

        fn setTimestamp() !void {
            const file = try dir.openFile(std.testing.io, "target.txt", .{ .mode = .read_write });
            defer file.close(std.testing.io);
            try file.setTimestamps(std.testing.io, .{ .modify_timestamp = .{ .new = timestamp } });
            const current = try file.stat(std.testing.io);
            try std.testing.expectEqual(timestamp.nanoseconds, current.mtime.nanoseconds);
            try std.testing.expectEqual(@as(u64, 5), current.size);
        }

        fn save() error{WriteFailed}!void {
            if (bytes) |data| dir.writeFile(std.testing.io, .{ .sub_path = "target.txt", .data = data }) catch return error.WriteFailed;
            setTimestamp() catch return error.WriteFailed;
        }
    };
    Editor.dir = tmp.dir;
    Editor.bytes = concurrent_bytes;
    Editor.timestamp = .fromNanoseconds(1_700_000_000 * std.time.ns_per_s);
    try tmp.dir.writeFile(io, .{ .sub_path = "target.txt", .data = "first" });
    try Editor.setTimestamp();
    const path = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(path);
    var root = try Root.initMutation(a, path);
    defer root.deinit();
    var edit = try root.openMutation("target.txt", .edit);
    defer edit.deinit();
    const original = try edit.readAlloc(a, 128);
    defer a.free(original);
    try std.testing.expectEqualStrings("first", original);
    if (change_mtime) Editor.timestamp.nanoseconds += 2 * std.time.ns_per_s;
    atomic_publish_hook = Editor.save;
    defer atomic_publish_hook = null;
    if (concurrent_bytes != null) {
        try std.testing.expectError(error.FileChanged, root.replaceFile("target.txt", "final", &edit));
    } else {
        try root.replaceFile("target.txt", "final", &edit);
    }
    const saved = try root.readFileAlloc(a, "target.txt", 128);
    defer a.free(saved);
    try std.testing.expectEqualStrings(concurrent_bytes orelse "final", saved);
    var entries = tmp.dir.iterate();
    try std.testing.expectEqualStrings("target.txt", (try entries.next(io)).?.name);
    try std.testing.expect((try entries.next(io)) == null);
}

test "G4h rejects editing a read-only file without leaving a temporary" {
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{ .iterate = true });
    defer tmp.cleanup();
    try tmp.dir.writeFile(io, .{ .sub_path = "target.txt", .data = "original" });
    const path = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(path);
    var root = try Root.initMutation(a, path);
    defer root.deinit();
    {
        var original = try root.openMutation("target.txt", .existing);
        defer original.deinit();
        if (is_windows) {
            var info: BasicInfo = .{ .created = 0, .accessed = 0, .written = 0, .changed = 0, .attributes = 1 };
            try std.testing.expect(SetFileInformationByHandle(original.handle(), 0, &info, @sizeOf(BasicInfo)) != 0);
        } else {
            try std.testing.expectEqual(@as(c_int, 0), std.c.fchmod(original.handle(), 0o444));
        }
    }
    var edit = try root.openMutation("target.txt", .edit);
    defer edit.deinit();
    const original = try edit.readAlloc(a, 128);
    defer a.free(original);
    try std.testing.expectError(error.AccessDenied, root.replaceFile("target.txt", "replacement", &edit));
    const saved = try root.readFileAlloc(a, "target.txt", 128);
    defer a.free(saved);
    try std.testing.expectEqualStrings("original", saved);
    var entries = tmp.dir.iterate();
    try std.testing.expectEqualStrings("target.txt", (try entries.next(io)).?.name);
    try std.testing.expect((try entries.next(io)) == null);
}

test "G4g replacement preserves file metadata" {
    if (is_windows) try testWindowsMetadata() else try posix.testMetadata();
}

fn testWindowsMetadata() !void {
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.writeFile(io, .{ .sub_path = "target.txt", .data = "original" });
    const path = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(path);
    const target = try std.fs.path.join(a, &.{ path, "target.txt" });
    defer a.free(target);
    const stream_path = try std.fmt.allocPrint(a, "{s}:note", .{target});
    defer a.free(stream_path);
    const wide = try extendedPath(a, stream_path);
    defer a.free(wide);
    {
        const stream = CreateFileW(wide, 0x40000000, 0, null, 1, 0, null);
        try std.testing.expect(stream != windows.INVALID_HANDLE_VALUE);
        defer _ = CloseHandle(stream);
        var count: u32 = 0;
        try std.testing.expect(WriteFile(stream, "stream", 6, &count, null) != 0);
        try std.testing.expectEqual(@as(u32, 6), count);
    }
    const Security = struct {
        fn getDacl(h: windows.HANDLE, dacl: *?*anyopaque) !*anyopaque {
            var descriptor: ?*anyopaque = null;
            try std.testing.expectEqual(@as(u32, 0), GetSecurityInfo(h, 1, 4, null, null, dacl, null, &descriptor));
            return descriptor orelse error.TestUnexpectedResult;
        }
    };
    const created = blk: {
        const old = try openNoFollowAccess(a, target, 0xc0040000, null);
        defer _ = CloseHandle(old);
        var dacl: ?*anyopaque = null;
        const descriptor = try Security.getDacl(old, &dacl);
        defer _ = @import("dpapi.zig").LocalFree(descriptor);
        try std.testing.expectEqual(@as(u32, 0), SetSecurityInfo(old, 1, 0x80000004, null, null, dacl, null));
        var info: BasicInfo = .{ .created = 0, .accessed = 0, .written = 0, .changed = 0, .attributes = 2 };
        try std.testing.expect(SetFileInformationByHandle(old, 0, &info, @sizeOf(BasicInfo)) != 0);
        break :blk (try basicInfo(old)).created;
    };
    var root = try Root.initMutation(a, path);
    defer root.deinit();
    try root.writeFile("target.txt", "replacement\r\n");
    const saved = try root.readFileAlloc(a, "target.txt", 128);
    defer a.free(saved);
    try std.testing.expectEqualStrings("replacement\r\n", saved);
    const new = try openNoFollow(a, target);
    defer _ = CloseHandle(new);
    const info = try basicInfo(new);
    try std.testing.expect(info.attributes & 2 != 0);
    try std.testing.expectEqual(created, info.created);
    var dacl: ?*anyopaque = null;
    const descriptor = try Security.getDacl(new, &dacl);
    defer _ = @import("dpapi.zig").LocalFree(descriptor);
    var control: u16 = 0;
    var revision: u32 = 0;
    try std.testing.expect(GetSecurityDescriptorControl(descriptor, &control, &revision) != 0);
    try std.testing.expect(control & 0x1000 != 0);
    const stream = try openNoFollow(a, stream_path);
    defer _ = CloseHandle(stream);
    const data = try readHandleAlloc(stream, a, 128);
    defer a.free(data);
    try std.testing.expectEqualStrings("stream", data);
}

test "G4g cleanup removes nested orphan temps but keeps a live save" {
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{ .iterate = true });
    defer tmp.cleanup();
    try tmp.dir.createDir(io, "nested", .default_dir);
    const orphan = try siblingTemporary(a, "nested/target.txt");
    defer a.free(orphan);
    const active = try siblingTemporary(a, "nested/target.txt");
    defer a.free(active);
    try tmp.dir.writeFile(io, .{ .sub_path = orphan, .data = "orphan" });
    try tmp.dir.writeFile(io, .{ .sub_path = "nested/keep.tmp", .data = "ordinary" });
    const path = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(path);
    var root = try Root.initMutation(a, path);
    defer root.deinit();
    var live = try root.openMutation(active, .exclusive_temporary);
    defer live.deinit();
    try live.writeAll("live");
    cleanupSaveTemporaries(a, path);
    try std.testing.expectError(error.FileNotFound, tmp.dir.access(io, orphan, .{}));
    try tmp.dir.access(io, active, .{});
    try tmp.dir.access(io, "nested/keep.tmp", .{});
}

test "G4h cleanup preserves lookalikes outside the generator format" {
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{ .iterate = true });
    defer tmp.cleanup();
    const names = .{
        ".devagents-save-notas.tmp",
        ".devagents-save-0123456789abcdef0123456789abcdef0.tmp",
        ".devagents-save-0123456789abcdef0123456789abcde.tmp",
        ".devagents-save-0123456789Abcdef0123456789abcdef.tmp",
        ".devagents-save-0123456789gbcdef0123456789abcdef.tmp",
    };
    inline for (names) |name| try tmp.dir.writeFile(io, .{ .sub_path = name, .data = "usuario" });
    const path = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(path);
    cleanupSaveTemporaries(a, path);
    inline for (names) |name| try tmp.dir.access(io, name, .{});
}

test "G4h cleanup stops before deleting when the deadline or entry budget is exhausted" {
    const a = std.testing.allocator;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{ .iterate = true });
    defer tmp.cleanup();
    const orphan = try siblingTemporary(a, "target.txt");
    defer a.free(orphan);
    try tmp.dir.writeFile(io, .{ .sub_path = orphan, .data = "orphan" });
    const path = try tmp.dir.realPathFileAlloc(io, ".", a);
    defer a.free(path);
    const now = std.Io.Clock.awake.now(io);
    var elapsed: CleanupBudget = .{ .started = .fromNanoseconds(now.nanoseconds - cleanup_max_ms * std.time.ns_per_ms) };
    try std.testing.expectError(error.CleanupLimit, cleanupRoot(a, io, path, &elapsed));
    var exhausted: CleanupBudget = .{ .started = now, .remaining = 0 };
    try std.testing.expectError(error.CleanupLimit, cleanupRoot(a, io, path, &exhausted));
    try tmp.dir.access(io, orphan, .{});
}
