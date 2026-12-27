import { games, router } from './inventory/guide.js'
import { collect, id, object, rows, runKubectl, str, type Run, type Snapshot } from './inventory/query.js'
import { messages } from './messages/index.js'
import { cachedReleases, imageSource, npmSource, releases, version, type Inventory } from './releases.js'

type Component = keyof Inventory['images']
type Image = { name: string; container: string; component: Component; image: string }
const deployments = new Map<string, [string, Component]>([
  ['astro-api', ['api', 'astro-api']],
  ['astro-router-control', ['control', 'astro-router']],
  ['astro-router-relay', ['relay', 'astro-router']],
])
const servers = new Map<string, Component>([
  ['checker', 'astro-checker'],
  ['game', 'astroneer-game-server'],
])

export function installedImages(snapshot: Snapshot) {
  const images: Image[] = []
  for (const kind of ['deployments', 'statefulsets'] as const) {
    for (const item of snapshot.list(kind)) {
      const { name, namespace } = id(item)
      const template = object(object(item.spec).template)
      const spec = object(template.spec)
      for (const entry of rows(spec.containers)) {
        const container = str(entry.name)
        const expected = deployments.get(name)
        const component =
          kind === 'statefulsets' && namespace === games
            ? servers.get(container)
            : kind === 'deployments' && namespace === router && expected?.[0] === container
              ? expected[1]
              : undefined
        if (component) images.push({ name, container, component, image: str(entry.image) })
      }
    }
  }
  return images
}

function compare(a: string, b: string) {
  const [x, y, z] = a.split('.').map(Number)
  const [i, j, k] = b.split('.').map(Number)
  return x - i || y - j || z - k
}
function state(installed?: string, latest?: string): 'available' | 'unknown' | 'installed' | 'unavailable' {
  if (!latest) return 'unavailable'
  if (!installed || !version.safeParse(installed).success) return 'unknown'
  return compare(installed, latest) < 0 ? 'available' : 'installed'
}

function imageUpdate({ image, ...target }: Image, inventory?: Inventory) {
  const { component } = target
  const history = inventory?.images[component] ?? {}
  const versions = Object.keys(history).sort(compare)
  const latest = versions.at(-1)
  const prefix = 'ghcr.io/astroneer-cluster/' + component
  const suffix = image.startsWith(prefix) ? image.slice(prefix.length) : ''
  // A digest overrides a tag in a Kubernetes image reference.
  const digest = /^(?::[\w.-]+)?@(sha256:[a-f0-9]{64})$/.exec(suffix)?.[1]
  const installed = versions.find((v) => (digest ? history[v] === digest : suffix === ':v' + v))
  const repository = component === 'astroneer-game-server' ? 'astro-game-server' : component
  return {
    ...target,
    installed,
    latest,
    state: state(installed, latest),
    digest: latest && history[latest],
    release: latest && `https://github.com/astroneer-cluster/${repository}/releases/tag/v${latest}`,
  }
}

const text = messages.updates
export async function checkUpdates(running: string, context?: string, get = fetch, run: Run = runKubectl) {
  const snapshots =
    context === undefined
      ? []
      : await Promise.all([
          collect(['deployments'], context, router, run),
          collect(['statefulsets'], context, games, run),
        ])
  const { latest, inventory } = await releases(context !== undefined, get)
  const cli = {
    installed: running,
    latest,
    state: state(running, latest),
    source: npmSource,
    release:
      latest && `https://github.com/astroneer-cluster/astroneeer-cluster/releases/tag/astroctl-v${latest}`,
  }
  const images = snapshots.flatMap(installedImages).map((i) => imageUpdate(i, inventory))
  const errors = snapshots.flatMap((s) => s.errors)
  const data = {
    context,
    cli,
    images,
    errors,
    inventory: context === undefined ? undefined : inventory ? 'available' : 'unavailable',
    source: context === undefined ? undefined : imageSource,
  }
  const lines = [`astroctl  ${running}  ${text[cli.state]}  ${latest ?? '-'}`, npmSource]
  if (cli.state === 'available') lines.push(cli.release!, text.cli, text.installer)
  if (context !== undefined) {
    lines.push('', context, imageSource, ...errors)
    if (!inventory) lines.push(text.unavailable)
    if (!images.length && !errors.length) lines.push(text.empty)
    for (const item of images) {
      lines.push(
        `${item.name}/${item.container}  ${item.installed ?? '-'}  ${text[item.state]}  ${item.latest ?? '-'}`,
      )
    }
    const available = new Map(images.filter((i) => i.state === 'available').map((i) => [i.component, i]))
    if (available.size) {
      for (const item of available.values()) {
        lines.push(item.release!, `ghcr.io/astroneer-cluster/${item.component}@${item.digest}`)
      }
      lines.push(text.images)
    }
  } else lines.push(text.context)
  return { data, text: lines.join('\n') }
}

export async function notice(home: string, running: string, images: Image[], get = fetch) {
  const { latest, inventory } = await cachedReleases(home, get)
  const updates = new Set<string>()
  if (state(running, latest) === 'available') updates.add('astroctl')
  for (const image of images) {
    if (imageUpdate(image, inventory).state === 'available') updates.add(image.component)
  }
  if (updates.size) return text.notice([...updates].join(', '))
}
