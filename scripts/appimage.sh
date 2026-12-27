#!/usr/bin/env bash
set -euo pipefail

[[ $(uname -s) == Linux ]] || { echo 'Build AppImage on Linux' >&2; exit 1; }
case "$(uname -m)" in
  x86_64)
    target=amd64
    digest=2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d
    ;;
  aarch64)
    target=arm64
    digest=00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444
    ;;
  *) echo 'AppImage requires Linux x86_64 or aarch64' >&2; exit 1 ;;
esac

cd "$(dirname "$0")/.."
version=$(node -p "require('./mygo.json').version")
out="$PWD/build/linux-$target"
name="anibt-publish-$version-linux-$target.AppImage"
work=$(mktemp -d "$out/.appimage-XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/AppDir"
install -m755 "$out/anibt-publish" "$work/AppDir/"
install -m644 "$out/anibt-publish.desktop" "$out/anibt-publish.png" "$work/AppDir/"
cd "$work"
ln -s anibt-publish AppDir/AppRun
ln -s anibt-publish.png AppDir/.DirIcon
curl --fail --location --retry 3 --output runtime "https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-$(uname -m)"
printf '%s  runtime\n' "$digest" | sha256sum --check
# The pinned Type 2 runtimes support zlib and zstd only.
mksquashfs AppDir payload -noappend -all-root -comp zstd -no-progress
cat runtime payload > "$name"
chmod 755 "$name"
"./$name" --appimage-extract > /dev/null
test -x squashfs-root/AppRun
cmp AppDir/anibt-publish squashfs-root/AppRun
mv -- "$name" "$out/"
echo "$out/$name"
