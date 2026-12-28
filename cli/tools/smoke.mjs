import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const tmp = mkdtempSync(join(tmpdir(), 'astroctl-installed-'))
try {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  const archive = resolve(process.argv[2] ?? 'mirolab-astroctl-' + pkg.version + '.tgz')
  const npm = (...args) =>
    execFileSync(process.execPath, [process.env.npm_execpath, ...args], { encoding: 'utf8', cwd: tmp })
  const plan = JSON.parse(npm('pack', archive, '--dry-run', '--json', '--ignore-scripts'))[0]
  assert.equal(plan.name, '@mirolab/astroctl')
  assert.equal(plan.version, pkg.version)
  const agent = [
    'instructions.md',
    'astroneer-monitor.md',
    'astroneer-manage.md',
    'astroneer-setup.md',
    'astroneer-cluster.md',
    'askpass.sh',
  ].map((f) => 'cli/agent/' + f)
  // The user manual has the same pages in every language.
  const manual = ['en', 'ko', 'ja'].flatMap((language) =>
    ['README', 'assistant', 'install', 'operate', 'settings', 'cluster', 'astroctl', 'troubleshooting'].map(
      (page) => `manual/${language}/${page}.md`,
    ),
  )
  for (const required of ['LICENSE', 'README.md', 'dist/index.js', 'manual/README.md', ...manual, ...agent])
    assert.ok(plan.files.some((item) => item.path === required))
  const assets = JSON.parse(readFileSync('cli/assets.json', 'utf8')).map((name) => 'bundle/' + name)
  assert.deepEqual(
    plan.files
      .map((f) => f.path)
      .filter((p) => p.startsWith('bundle/'))
      .sort(),
    assets.sort(),
  )
  for (const { path } of plan.files) {
    if (assets.includes(path) || agent.includes(path) || manual.includes(path)) continue
    assert.match(path, /^(dist\/[a-z0-9_/-]+\.js|README\.md|LICENSE|package\.json|manual\/README\.md)$/i)
  }
  npm('install', '--no-fund', '--no-audit', '--ignore-scripts', '--prefix', tmp, archive)
  const binary =
    process.platform === 'win32'
      ? join(tmp, 'node_modules/@mirolab/astroctl/dist/index.js')
      : join(tmp, 'node_modules/.bin/astroctl')
  const run = (...args) =>
    execFileSync(
      process.platform === 'win32' ? process.execPath : binary,
      process.platform === 'win32' ? [binary, ...args] : args,
      { cwd: tmp, env: { ...process.env, ASTRONEER_HOME: join(tmp, 'home') }, encoding: 'utf8' },
    ).trim()
  assert.equal(run('--version'), pkg.version)
  assert.equal(JSON.parse(run('cluster', 'explain', '--json')).source, 'guide')
  assert.equal(JSON.parse(run('init', '--json')).home, join(tmp, 'home'))
  assert.match(
    readFileSync(join(tmp, 'home/.claude/skills/astroneer-monitor/SKILL.md'), 'utf8'),
    /^---\nname: /,
  )
  assert.equal(JSON.parse(run('cluster', 'install', '--json')).created, true)
  assert.equal(JSON.parse(run('cluster', 'install', '--json')).created, false)
  for (const root of [join(tmp, 'node_modules/@mirolab/astroctl/bundle'), join(tmp, 'home/cluster')]) {
    const helper = join(root, 'scripts/k3s/shared-builds.sh')
    const claim = join(root, 'deploy/k3s/overlays/shared-builds/claim.yaml')
    assert.match(readFileSync(claim, 'utf8'), /name: astro-game-builds/)
    if (process.platform !== 'linux') continue
    const preview = JSON.parse(
      execFileSync('bash', [helper, '--context', 'offline', 'install', '1.47.12.0', '7449191566742934384'], {
        cwd: tmp,
        encoding: 'utf8',
      }),
    )
    const [config, job] = preview.items
    assert.match(config.data['launcher.toml'], /AutoUpdateServer = false/)
    assert.equal(
      config.data['prepare.sh'],
      readFileSync(join(root, 'deploy/k3s/overlays/shared-builds/prepare.sh'), 'utf8'),
    )
    const digest = JSON.parse(readFileSync('cli/updates.json', 'utf8')).images['astroneer-game-server']['0.1.0']
    assert.equal(
      job.spec.template.spec.containers[0].image,
      'ghcr.io/astroneer-cluster/astroneer-game-server@' + digest,
    )
  }
  assert.match(run('lab', 'verify-management', '--help'), /--operator/)
  assert.match(run('auth', 'login', '--help'), /--token-file/)
  assert.match(run('acl', 'add', '--help'), /--expires-at/)
  assert.match(run('acl', 'mode', '--help'), /--apply/)
  console.log(
    `Verified ${plan.name}@${plan.version} · ${plan.files.length} packaged files · ${plan.integrity}`,
  )
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
