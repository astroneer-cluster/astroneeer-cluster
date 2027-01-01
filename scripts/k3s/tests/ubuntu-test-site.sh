#!/usr/bin/env bash
# Shared synthetic site for the disposable GitHub runner and host tests.
# The caller supplies a private temporary directory in tmp.
: "${tmp:?}"
if [ "${live_playit:-no}" = no ]; then PLAYIT_KEY_1=$(openssl rand -hex 32); fi
mkdir "$tmp/runs"
install() (  # changes for this run
  export TMPDIR=$tmp/runs
  export PLAYIT_KEY_1 API_HOST=astro.cycle.test SERVER_COUNT=2
  export SERVER_1_ID=base SERVER_1_NAME=Base SERVER_1_PASSWORD=secret SERVER_1_IP=192.0.2.55 SERVER_1_PORT=35769 SERVER_1_ORIGIN=10.43.0.77
  export SERVER_2_ID=moon SERVER_2_IP=192.0.2.55 SERVER_2_PORT=35770 SERVER_2_ORIGIN=10.43.0.77
  # shellcheck source=scripts/k3s/ubuntu-setup.sh
  source scripts/k3s/ubuntu-setup.sh
  if [ "${live_playit:-no}" = yes ]; then
    SERVER_COUNT=1
    unset SERVER_1_IP SERVER_1_PORT SERVER_1_ORIGIN
    SERVER_1_PASSWORD=$(openssl rand -hex 12)
  else
    # The first agent is pinned in the rendered overlay. Keep it scaled to zero
    # before the installer applies the site, including on subsequent runs.
    eval "fixture_$(declare -f stage_site)"
    stage_site() {
      fixture_stage_site
      node - "$RUN/site.json" "$PLAYIT" <<'JS'
const fs = require('node:fs')
const path = process.argv[2]
const site = JSON.parse(fs.readFileSync(path))
const agent = site.items.find(item => item.kind === 'Deployment' && item.metadata.name === 'playit-agent')
if (process.argv[3] === 'no') {
  if (agent) throw new Error('Unexpected Playit agent in direct mode')
  process.exit(0)
}
if (!agent) throw new Error('Missing Playit agent in Playit mode')
agent.spec.replicas = 0
fs.writeFileSync(path, JSON.stringify(site))
JS
    }
    k() { [[ $* == *'rollout status deploy/playit-agent '* ]] || kubectl --context "$CTX" "$@"; }
  fi
  # The package on npm is tested when it has the content of this checkout. Before a release the checkout takes its place.
  eval "published_$(declare -f install_astroctl)"
  install_astroctl() {
    if [ -x /usr/local/bin/astroctl ]; then return; fi
    local package=$tmp/mirolab-astroctl-$ASTROCTL_VERSION.tgz
    export npm_config_cache="$tmp/npm"
    npm ci --ignore-scripts --no-fund --no-audit --loglevel=error
    npm run build
    npm pack --ignore-scripts --pack-destination "$tmp"
    unset npm_config_cache
    if curl -fsS -o "$tmp/npm.tgz" "https://registry.npmjs.org/@mirolab/astroctl/-/astroctl-$ASTROCTL_VERSION.tgz" &&
      [ "$(tar -xzOf "$tmp/npm.tgz" | sha256sum)" = "$(tar -xzOf "$package" | sha256sum)" ]; then
      echo "Installing astroctl $ASTROCTL_VERSION from npm."
      published_install_astroctl
    else
      echo 'npm does not have this astroctl. Installing the package of this checkout.'
      sudo env PATH="$PATH" npm install -g "$package" --no-fund --no-audit --loglevel=error
    fi
  }
  eval "${1:-}"
  main --yes --no-start
)
