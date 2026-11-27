#!/bin/sh
set -eu
umask 077

rootfs=${1:?Provide the verified NapCat root filesystem directory.}
state=${2:?Provide the private NapCat state directory.}
test -f "$rootfs/app/load.cjs"
test -f "$state/config/webui.json"
test -f "$state/config/onebot11.json"
test -d "$state/home"
dns=$(readlink -f /etc/resolv.conf)

exec >> "$state/service.log" 2>&1
exec flock -n -E 0 "$state/service.lock" unshare -Ur -- bwrap \
    --die-with-parent --unshare-pid --unshare-ipc --unshare-uts \
    --ro-bind "$rootfs" / --bind "$rootfs/app" /app \
    --bind "$state/config" /app/napcat/config --bind "$state/home" /root \
    --ro-bind "$dns" /etc/resolv.conf --proc /proc --dev /dev --tmpfs /tmp \
    --chdir /app --clearenv --setenv HOME /root \
    --setenv PATH /usr/local/bin:/usr/bin:/bin --setenv LANG C.UTF-8 \
    --setenv NAPCAT_DISABLE_BYPASS 1 \
    /usr/local/bin/node /app/load.cjs
