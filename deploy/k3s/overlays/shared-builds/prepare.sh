#!/usr/bin/env bash
# The installer owns /builds. Init containers only write to the node's /cache.
set -euo pipefail
umask 022
export LC_ALL=C

fail() {
    echo "Game build preparation failed: $*" >&2
    exit 1
}

[[ $# == 3 ]] || fail 'expected install|cache VERSION MANIFEST'
mode=$1
version=$2
manifest=$3
[[ $version =~ ^[0-9]{1,9}(\.[0-9]{1,9}){1,3}$ ]] || fail 'invalid version'
[[ $manifest =~ ^[1-9][0-9]{0,19}$ ]] || fail 'invalid Steam manifest'
key="$version-$manifest"
case $mode in
    install) root=/builds ;;
    cache) root=/cache ;;
    *) fail 'invalid mode' ;;
esac

# Hash the complete sorted file list, including names and the requested build
# identity. A warm cache must pass the same checks without reading NFS.
fingerprint() {
    (
        cd "$1"
        echo "$key"
        find . -type f ! -path './.astro-digest' -print0 |
            sort -z | xargs -0 -r sha256sum
    ) | sha256sum
}

check_tree() {
    local dir=$1 special saved actual
    [[ -d $dir && ! -L $dir ]] || fail "invalid directory $dir"
    special=$(find "$dir" ! -type f ! -type d -print -quit)
    [[ -z $special ]] || fail "unexpected link or special file in $dir"
    saved=$(find "$dir/Astro/Saved" -mindepth 1 -print -quit)
    [[ -d $dir/Astro/Saved && -z $saved ]] || fail "expected an empty Astro/Saved in $dir"
    actual=$(/usr/local/bin/astro-game-launcher preflight "$dir")
    [[ $actual == "$version" ]] || fail "expected version $version, found $actual"
}

verify() {
    local digest
    check_tree "$1"
    digest=$(fingerprint "$1")
    [[ -f $1/.astro-digest && $(< "$1/.astro-digest") == "$digest" ]] ||
        fail "integrity check failed for $1"
}

target="$root/$key"
exec 9>> "$root/.$key.lock"
flock -x 9
if [[ -e $target || -L $target ]]; then
    verify "$target"
    echo "Reused $target"
    exit 0
fi

stage=$(mktemp -d "$root/.$key.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
if [[ $mode == install ]]; then
    /astrotux/libs/depotdownloader -app 728470 -depot 728471 -manifest "$manifest" \
        -os windows -dir "$stage" -validate
    [[ ! -L $stage/Astro && ! -L $stage/Astro/Saved ]] || fail 'invalid Saved mount'
    mkdir -p "$stage/Astro/Saved"
    check_tree "$stage"
    fingerprint "$stage" > "$stage/.astro-digest"
else
    source_dir="/builds/$key"
    [[ -d $source_dir && ! -L $source_dir ]] || fail "missing published build $key"
    cp -R "$source_dir/." "$stage/"
    verify "$stage"
fi
chmod -R a+rX "$stage"
mv -T --no-clobber "$stage" "$target"
[[ ! -d $stage ]] || fail "refusing to replace $target"
trap - EXIT
echo "Published $target"
