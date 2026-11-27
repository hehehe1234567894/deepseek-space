#!/bin/sh
set -eu
umask 077

app_root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
case $(node -p 'process.platform + ":" + process.arch') in
  linux:x64) architecture=x64 ;;
  linux:arm64) architecture=arm64 ;;
  *) printf '%s\n' 'Build on a Linux x64 or arm64 machine for its own architecture.' >&2; exit 1 ;;
esac
if [ "$(node -p 'Number(process.versions.node.split(".")[0])')" -ne 24 ]; then
  printf '%s\n' 'Build the deployment bundle with Node.js 24.' >&2
  exit 1
fi

mkdir -p -- "${1:-$app_root/dist/native}"
output=$(cd -- "${1:-$app_root/dist/native}" && pwd -P)
staging=$(mktemp -d)
artifact_tmp=''
trap 'rm -rf -- "$staging"; if [ -n "$artifact_tmp" ]; then rm -f -- "$artifact_tmp"; fi' EXIT
mkdir -p -- "$staging/app/runtime/bin" "$staging/app/deploy" "$staging/app/src/accounts"

cd -- "$app_root"
npm run build -- --outDir "$staging/app/dist"
cp -- package.json package-lock.json config.example.yaml persona.example.yaml cordis.patch.yml "$staging/app/"
cp -- deploy/bootstrap.mjs "$staging/app/deploy/"
cp -- deploy/run-napcat-local.sh "$staging/app/deploy/"
install -m 755 -- deploy/run "$staging/app/deploy/run"
cp -- src/accounts/text-only-executor.mjs "$staging/app/src/accounts/"
node_binary=$(readlink -f -- "$(command -v node)")
node_prefix=$(dirname -- "$(dirname -- "$node_binary")")
install -m 755 -- "$node_binary" "$staging/app/runtime/bin/node"
node_license=${DSH_SPACE_NODE_LICENSE:-}
if [ -z "$node_license" ]; then
  for candidate in "$node_prefix/LICENSE" "$node_prefix/share/doc/nodejs/LICENSE" "$node_prefix/share/doc/nodejs/copyright"; do
    if [ -f "$candidate" ]; then node_license=$candidate; break; fi
  done
fi
if [ ! -f "$node_license" ]; then
  printf '%s\n' 'Provide the license of the installed Node.js distribution as DSH_SPACE_NODE_LICENSE.' >&2
  exit 1
fi
cp -- "$node_license" "$staging/app/runtime/LICENSE"
(cd -- "$staging/app" && npm ci --omit=dev --no-audit --no-fund)

tar -czf "$staging/runtime.tar.gz" -C "$staging/app" .
payload_size=$(stat -c %s -- "$staging/runtime.tar.gz")
payload_id=$(sha256sum -- "$staging/runtime.tar.gz")
payload_id=${payload_id%% *}
node --input-type=module - deploy/install-native.sh "$payload_size" "$payload_id" >"$staging/installer-payload.h" <<'NODE'
import fs from 'node:fs'
const [file, size, id] = process.argv.slice(2)
console.log('#define INSTALL_SCRIPT ' + JSON.stringify(fs.readFileSync(file, 'utf8')))
console.log('#define PAYLOAD_SIZE ' + JSON.stringify(size))
console.log('#define PAYLOAD_ID ' + JSON.stringify(id))
NODE
cc -O2 -Wall -Wextra -Werror -I "$staging" deploy/native-installer.c -o "$staging/installer"
cat "$staging/runtime.tar.gz" >>"$staging/installer"
artifact="deepseek-space-linux-$architecture"
artifact_tmp=$(mktemp "$output/.$artifact.XXXXXX")
install -m 755 -- "$staging/installer" "$artifact_tmp"
mv -Tf -- "$artifact_tmp" "$output/$artifact"
artifact_tmp=''
(cd -- "$output" && sha256sum -- "$artifact" > "$artifact.sha256")
printf 'Bundle: %s/%s\n' "$output" "$artifact"
