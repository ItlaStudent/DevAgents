//! Win32 process jobs shared by agent sessions and credential capture.
const windows = @import("std").os.windows;

extern "kernel32" fn CreateJobObjectW(?*anyopaque, ?[*:0]const u16) callconv(.winapi) ?windows.HANDLE;
extern "kernel32" fn SetInformationJobObject(windows.HANDLE, c_int, *const anyopaque, u32) callconv(.winapi) c_int;
extern "kernel32" fn AssignProcessToJobObject(windows.HANDLE, windows.HANDLE) callconv(.winapi) c_int;
extern "kernel32" fn ResumeThread(windows.HANDLE) callconv(.winapi) u32;
extern "kernel32" fn CloseHandle(windows.HANDLE) callconv(.winapi) c_int;

const BasicLimits = extern struct {
    process_time: i64 = 0,
    job_time: i64 = 0,
    flags: u32 = 0x2000,
    minimum_working_set: usize = 0,
    maximum_working_set: usize = 0,
    active_process_limit: u32 = 0,
    affinity: usize = 0,
    priority_class: u32 = 0,
    scheduling_class: u32 = 0,
};
const ExtendedLimits = extern struct {
    basic: BasicLimits = .{},
    io_counters: [6]u64 = @splat(0),
    process_memory_limit: usize = 0,
    job_memory_limit: usize = 0,
    peak_process_memory: usize = 0,
    peak_job_memory: usize = 0,
};
pub fn create() error{SpawnFailed}!windows.HANDLE {
    const handle = CreateJobObjectW(null, null) orelse return error.SpawnFailed;
    errdefer _ = CloseHandle(handle);
    const limits: ExtendedLimits = .{};
    if (SetInformationJobObject(handle, 9, &limits, @sizeOf(ExtendedLimits)) == 0) return error.SpawnFailed;
    return handle;
}

pub fn attachAndResume(job: windows.HANDLE, process: windows.HANDLE, thread: windows.HANDLE) error{SpawnFailed}!void {
    if (AssignProcessToJobObject(job, process) == 0) return error.SpawnFailed;
    if (ResumeThread(thread) == 0xffffffff) return error.SpawnFailed;
}
