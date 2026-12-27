#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export tmp
mkdir "$tmp"/{builds,cache,bin}
export PATH="$tmp/bin:$PATH"

# Substitute only container paths. Neither the host cache nor Steam is accessible.
sed -e "s|/builds|$tmp/builds|g" -e "s|/cache|$tmp/cache|g" \
    -e "s|/astrotux/libs/depotdownloader|$tmp/bin/depotdownloader|g" \
    -e "s|/usr/local/bin/astro-game-launcher|$tmp/bin/astro-game-launcher|g" \
    deploy/k3s/overlays/shared-builds/prepare.sh > "$tmp/prepare.sh"

cat > "$tmp/bin/depotdownloader" <<'SCRIPT'
#!/usr/bin/env bash
set -eu
umask 077
[[ $* == "-app 728470 -depot 728471 -manifest $6 -os windows -dir ${10} -validate" ]]
echo "$6" >> "$tmp/downloads"
cd "${10}"
mkdir -p Astro/Content
echo binary > AstroServer.exe
echo 1.47.12.0 > build.version
case "$6" in
    11) exit 1 ;;
    12) mkdir Astro/Saved; touch Astro/Saved/.world ;;
    13) ln -s "$tmp" Astro/Saved ;;
esac
sleep 0.05
echo data > 'Astro/Content/game file.pak'
SCRIPT
cat > "$tmp/bin/astro-game-launcher" <<'SCRIPT'
#!/usr/bin/env bash
set -eu
[[ $1 == preflight && -s $2/AstroServer.exe ]]
cat "$2/build.version"
SCRIPT
cat > "$tmp/bin/cp" <<'SCRIPT'
#!/usr/bin/env bash
set -eu
echo copy >> "$tmp/copies"
/bin/cp "$@"
[[ ! -f $tmp/interrupt ]]
SCRIPT
chmod +x "$tmp"/bin/*

version=1.47.12.0
manifest=7449191566742934384
source_dir="$tmp/builds/$version-$manifest"
cache_dir="$tmp/cache/$version-$manifest"
prepare() {
    bash "$tmp/prepare.sh" "$@"
}
reject() {
    if prepare "$@" > "$tmp/out" 2>&1; then
        echo "Unexpected success for $*" >&2
        exit 1
    fi
}
parallel() {
    prepare "$1" "$version" "$manifest" &
    first=$!
    prepare "$1" "$version" "$manifest" &
    second=$!
    wait "$first"
    wait "$second"
}

reject install ../wrong "$manifest"
reject install "$version" ../wrong
reject install "$version" 0
reject install 1.2.3.4.5 "$manifest"
reject other "$version" "$manifest"
reject cache "$version" "$manifest"
[[ ! -e $tmp/downloads && ! -e $cache_dir ]]

parallel install
[[ $(cat "$tmp/downloads") == "$manifest" ]]
[[ -d $source_dir/Astro/Saved && -z $(ls -A "$source_dir/Astro/Saved") ]]
touch "$tmp/interrupt"
reject cache "$version" "$manifest"
[[ ! -e $cache_dir ]]
rm "$tmp/interrupt"
parallel cache
[[ $(wc -l < "$tmp/copies") == 2 ]]
diff -r "$source_dir" "$cache_dir"
# Game processes may run without the preparer's uid or group.
for build in "$source_dir" "$cache_dir"; do
    [[ -z $(find "$build" -type d ! -perm -005 -print -quit) ]]
    [[ -z $(find "$build" -type f ! -perm -004 -print -quit) ]]
done

# Two manifests may report the same game version.
mkdir "$tmp/cache/$version-17"
/bin/cp -R "$cache_dir/." "$tmp/cache/$version-17/"
reject cache "$version" 17
touch "$cache_dir/Astro/Saved/.world"
reject cache "$version" "$manifest"
rm "$cache_dir/Astro/Saved/.world"

# A warm start reads local files only. Never replace a tree a game might be using.
mv "$tmp/builds" "$tmp/offline"
prepare cache "$version" "$manifest"
echo corrupt > "$cache_dir/Astro/Content/game file.pak"
mv "$tmp/offline" "$tmp/builds"
reject cache "$version" "$manifest"
[[ $(cat "$cache_dir/Astro/Content/game file.pak") == corrupt ]]
[[ $(wc -l < "$tmp/copies") == 2 ]]

rm -r "$cache_dir"
echo corrupt > "$source_dir/Astro/Content/game file.pak"
reject cache "$version" "$manifest"
reject install "$version" "$manifest"
[[ ! -e $cache_dir && $(cat "$tmp/downloads") == "$manifest" ]]
for bad in 11 12 13; do
    reject install "$version" "$bad"
    [[ ! -e $tmp/builds/$version-$bad ]]
done
reject install 1.47.13.0 14
[[ ! -e $tmp/builds/1.47.13.0-14 ]]
echo 'Shared build publication and local cache checks passed'
