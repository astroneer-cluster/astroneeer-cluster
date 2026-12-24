import { messages } from './messages/index.js'

// Only these isolated exercises are executable. Never resolve user-supplied paths.
export const exercises = [
  'verify-management',
  'verify-registration',
  'verify-lifecycle',
  'verify-relay',
  'verify-live-worlds',
  'verify-world-reattachment-hold',
  'verify-provisioning',
  'verify-provisioning-access',
  'verify-provisioning-failures',
  'verify-provisioning-recovery',
  'provisioning-response-gate',
]
export async function lab(name: string, args: string[]) {
  if (!exercises.includes(name)) throw Error(messages.cli.exercise)
  const program = await import('./exercises/' + name + '.js')
  await program.main(args)
}
