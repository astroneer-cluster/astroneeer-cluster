import { fileURLToPath } from 'node:url'

// Tests import the source directly. Installed commands always use the packaged snapshot.
export const assets = fileURLToPath(
  new URL(import.meta.url.endsWith('.ts') ? '../../' : '../bundle/', import.meta.url),
)
