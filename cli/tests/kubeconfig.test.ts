import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { kubeconfig } from '../src/kubeconfig.js'

let dir = ''
let own = ''
let k3s = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'astroctl-kube-'))
  own = join(dir, 'config')
  k3s = join(dir, 'k3s.yaml')
  writeFileSync(own, 'own')
  writeFileSync(k3s, 'k3s')
})
afterAll(() => rmSync(dir, { recursive: true }))

const onlyOwn = (path: string) => path === own

it('takes the own file when only root can read the one of K3s', () => {
  expect(kubeconfig({}, own, k3s, onlyOwn)).toBe(own)
  // The kubectl of K3s treats an empty variable like none.
  expect(kubeconfig({ KUBECONFIG: '' }, own, k3s, onlyOwn)).toBe(own)
})

it('changes nothing for a command that works or that has nothing better', () => {
  expect(kubeconfig({ KUBECONFIG: '/other' }, own, k3s, onlyOwn)).toBeUndefined()
  // The user may read the file of K3s, so kubectl goes on with that cluster.
  expect(kubeconfig({}, own, k3s, () => true)).toBeUndefined()
  expect(kubeconfig({}, own, k3s)).toBeUndefined()
  // Without K3s kubectl finds the own file itself.
  expect(kubeconfig({}, own, join(dir, 'none'), onlyOwn)).toBeUndefined()
  expect(kubeconfig({}, join(dir, 'none'), k3s, () => false)).toBeUndefined()
})
