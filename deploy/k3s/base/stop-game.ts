// The pinned upstream launcher is a direct child of Bash. Pin its identity
// before inspecting /proc so a PID reused during shutdown cannot be signalled.
const launcher = 'python3\0AstroTuxLauncher.py\0start\0'
export function stop(parent: number) {
  const libc = Deno.dlopen('libc.so.6', {
    pidfd_open: { parameters: ['i32', 'u32'], result: 'i32' },
    pidfd_send_signal: { parameters: ['i32', 'i32', 'pointer', 'u32'], result: 'i32' },
    close: { parameters: ['i32'], result: 'i32' },
    __errno_location: { parameters: [], result: 'pointer' },
  })
  const calls = libc.symbols
  const errno = new Deno.UnsafePointerView(calls.__errno_location()!)
  const gone = () => errno.getInt32() === 3 // ESRCH
  let selected = -1
  try {
    const children = Deno.readTextFileSync('/proc/' + parent + '/task/' + parent + '/children')
    for (const child of children.trim().split(/\s+/).filter(Boolean)) {
      const fd = calls.pidfd_open(Number(child), 0)
      if (fd < 0) {
        if (gone()) continue
        throw Error('Cannot pin child process')
      }
      try {
        const root = '/proc/' + child + '/'
        if (Deno.readTextFileSync(root + 'cmdline') !== launcher) continue
        if (
          !Deno.readTextFileSync(root + 'status')
            .split('\n')
            .includes('PPid:\t' + parent)
        )
          continue
        if (selected !== -1) throw Error('Multiple launcher children')
        selected = fd
      } catch (error) {
        if (!(error instanceof Deno.errors.NotFound)) throw error
      } finally {
        if (fd !== selected) calls.close(fd)
      }
    }
    if (selected !== -1 && calls.pidfd_send_signal(selected, 2, null, 0) < 0 && !gone())
      throw Error('Cannot interrupt launcher')
  } finally {
    if (selected !== -1) calls.close(selected)
    libc.close()
  }
}
if (import.meta.main) stop(1)
