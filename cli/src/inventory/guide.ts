import { messages } from '../messages/index.js'

export const router = 'astro-router'
export const games = 'astro-servers'

const { guide } = messages
const roles = new Map([
  ['default', guide.default],
  ['kube-system', guide.system],
  ['kube-public', guide.public],
  ['kube-node-lease', guide.lease],
  [router, guide.router],
  [games, guide.games],
])

export function namespaceRole(name: string) {
  return roles.get(name) ?? guide.other
}

export const { limits } = guide

export function explain() {
  const namespaces = Array.from(roles, ([name, description]) => ({ name, description }))
  const { paths, steps } = guide
  return {
    data: { source: 'guide', namespaces, paths, limits, steps },
    text: [
      guide.title,
      ...namespaces.map(({ name, description }) => `  ${name}  ${description}`),
      '\n' + guide.pathsTitle,
      ...paths.map((path) => '  ' + path),
      '\n' + guide.limitsTitle,
      ...limits,
      '\n' + guide.stepsTitle,
      ...steps,
    ].join('\n'),
    ok: true,
  }
}
