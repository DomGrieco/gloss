import { fork } from 'node:child_process'
import { join } from 'node:path'

// Electron's Linux process can trap inside a native model load, even when
// the same binding and weights generate successfully in standalone Node.
export function modelProcess(vendor: string, entry: string) {
  return fork(join(import.meta.dirname, entry), [join(vendor, 'models')], {
    ...(process.platform === 'linux' ? { execPath: join(vendor, 'node', 'bin', 'node') } : {}),
    execArgv: [],
    // The host and the Linux child ship different versions of V8. All
    // model messages are JSON and must not depend on a V8 wire version.
    serialization: 'json',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
}
