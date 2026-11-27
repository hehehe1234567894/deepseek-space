set -eu
umask 077

payload_size=$1
release_id=$2
shift 2

install_root=${DSH_SPACE_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/deepseek-space}
bin_dir=${DSH_SPACE_BIN_DIR:-$HOME/.local/bin}
start_panel=true
port=${DSH_SPACE_ACCOUNTS_PORT:-3790}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --install-only) start_panel=false; shift ;;
    --port)
      [ "$#" -ge 2 ] || { printf '%s\n' 'Missing port.' >&2; exit 2; }
      port=$2; shift 2 ;;
    --help)
      printf '%s\n' 'Install and open the local account panel: deepseek-space-linux-ARCH [--port PORT]' \
        'Skip starting the panel: deepseek-space-linux-ARCH --install-only'
      exit 0 ;;
    *) printf 'Unknown installer option: %s\n' "$1" >&2; exit 2 ;;
  esac
done
case "$port" in ''|*[!0-9]*) printf '%s\n' 'Invalid port.' >&2; exit 2 ;; esac
if [ "${#port}" -gt 5 ] || [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
  printf '%s\n' 'Invalid port.' >&2
  exit 2
fi

mkdir -p -- "$install_root/releases" "$bin_dir"
install_root=$(cd -- "$install_root" && pwd -P)
bin_dir=$(cd -- "$bin_dir" && pwd -P)
command_path="$bin_dir/deepseek-space"
command_target="$install_root/current/deploy/run"
if [ -e "$command_path" ] || [ -L "$command_path" ]; then
  if [ "$(readlink -- "$command_path" || true)" != "$command_target" ]; then
    printf 'Existing executable at %s. Choose a different DSH_SPACE_BIN_DIR.\n' "$command_path" >&2
    exit 1
  fi
fi
if [ -e "$install_root/current" ] && [ ! -L "$install_root/current" ]; then
  printf 'Existing path at %s/current. Choose a different DSH_SPACE_INSTALL_DIR.\n' "$install_root" >&2
  exit 1
fi

release="$install_root/releases/$release_id"
staging=$(mktemp -d "$install_root/.install-XXXXXX")
trap 'rm -rf -- "$staging"' EXIT
if [ ! -x "$release/deploy/run" ]; then
  mkdir -- "$staging/release"
  tail -c "$payload_size" -- "$0" | tar -xzf - -C "$staging/release" --no-same-owner
  if ! mv -T -- "$staging/release" "$release"; then
    [ -x "$release/deploy/run" ]
  fi
fi
"$release/deploy/run" --init-only
"$release/deploy/run" accounts setup-qq --if-unconfigured
ln -s -- "$release" "$staging/current"
mv -Tf -- "$staging/current" "$install_root/current"
if [ ! -L "$command_path" ]; then
  ln -s -- "$command_target" "$command_path"
fi
printf 'Installed: %s\nState: %s\n' "$command_path" "${DSH_SPACE_STATE_DIR:-$install_root/state}"

if [ "$start_panel" = true ]; then
  rm -rf -- "$staging"
  trap - EXIT
  exec "$command_path" accounts web --port "$port"
fi
