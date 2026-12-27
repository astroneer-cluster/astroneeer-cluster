import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

export async function forwardedIngress<T>(
  command: string[],
  callback: (port: number) => Promise<T>,
): Promise<T> {
  const child = spawn(
    command[0],
    [
      ...command.slice(1),
      '-n',
      'kube-system',
      'port-forward',
      '--address=127.0.0.1',
      'service/traefik',
      ':443',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
  )
  const lines = createInterface({ input: child.stdout })
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const fail = () => reject(Error('Ingress forwarding failed'))
      const timer = setTimeout(fail, 20000)
      child.once('error', fail)
      child.once('close', () => {
        clearTimeout(timer)
        fail()
      })
      lines.once('line', (line) => {
        clearTimeout(timer)
        const match = /^Forwarding from 127\.0\.0\.1:(\d+)\s/.exec(line)
        if (!match) return fail()
        resolve(Number(match[1]))
      })
    })
    return await callback(port)
  } finally {
    lines.close()
    child.kill()
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    await closed
    clearTimeout(timer)
  }
}
