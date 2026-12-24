import { defineConfig } from 'vitest/config'

// Messages follow the language of the computer, so fix it for every test.
export default defineConfig({ test: { env: { ASTROCTL_LANG: 'en' } } })
