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
  if (!exercises.includes(name)) throw Error('지원하지 않는 격리 환경 검증 명령입니다.')
  const program = await import('./exercises/' + name + '.js')
  await program.main(args)
}
