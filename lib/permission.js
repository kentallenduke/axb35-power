// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

export const MANUAL_COMMAND = 'sudoedit /etc/udev/rules.d/70-axb35-power.rules';
export const RULE_PATH = '/etc/udev/rules.d/70-axb35-power.rules';
export const MANUAL_RULE = `ACTION=="add", SUBSYSTEM=="ec_su_axb35", KERNEL=="apu", RUN+="/bin/sh -c 'for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do [ -e /sys%p/power_mode ] && break; sleep 0.05; done; chgrp wheel /sys%p/power_mode && chmod 0664 /sys%p/power_mode'"`;

// Keep this identical to helper/axb35-power-permission.
export const PERMISSION_SCRIPT = `#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
set -eu

rule=/etc/udev/rules.d/70-axb35-power.rules
node=/sys/class/ec_su_axb35/apu/power_mode

bad_args() {
    echo "Usage: $0 install {wheel|sudo|admin} | remove" >&2
    exit 2
}

case "\${1-}" in
    install)
        [ "$#" -eq 2 ] || bad_args
        case "$2" in
            wheel|sudo|admin) group=$2 ;;
            *) bad_args ;;
        esac
        ;;
    remove) [ "$#" -eq 1 ] || bad_args ;;
    *) bad_args ;;
esac

if [ "$(id -u)" -ne 0 ]; then
    echo 'This helper must run as root.' >&2
    exit 1
fi

if ! command -v flock >/dev/null 2>&1; then
    echo 'This helper requires flock to change permissions.' >&2
    exit 4
fi

# Hold the lock until both the rule and the live permissions have been handled.
lock_umask=$(umask)
umask 077
exec 9>>/run/axb35-power-permission.lock
umask "$lock_umask"
flock -x 9

case "$1" in
    install)
        mkdir -p /etc/udev/rules.d
        tmp=$(mktemp /etc/udev/rules.d/.70-axb35-power.XXXXXX)
        trap 'rm -f -- "$tmp"' EXIT
        printf '%s\\n' "ACTION==\\"add\\", SUBSYSTEM==\\"ec_su_axb35\\", KERNEL==\\"apu\\", RUN+=\\"/bin/sh -c 'for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do [ -e /sys%p/power_mode ] && break; sleep 0.05; done; chgrp $group /sys%p/power_mode && chmod 0664 /sys%p/power_mode'\\"" > "$tmp"
        chmod 0644 "$tmp"
        mv -fT -- "$tmp" "$rule"
        ;;
    remove)
        rm -f -- "$rule"
        ;;
esac

udevadm control --reload-rules || true
[ -e "$node" ] || exit 3

if [ "$1" = install ]; then
    chgrp "$group" "$node"
    chmod 0664 "$node"
else
    chown root:root "$node"
    chmod 0644 "$node"
fi
`;

export async function adminGroup(cancellable) {
    const proc = Gio.Subprocess.new(['id', '-Gn'],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    const [stdout] = await proc.communicate_utf8_async(null, cancellable);
    if (!proc.get_successful())
        return null;

    const groups = stdout.trim().split(/\s+/);
    return ['wheel', 'sudo', 'admin'].find(group => groups.includes(group)) ?? null;
}

export async function changePermission(action, cancellable, group) {
    const args = ['pkexec', '/bin/sh', '-c', PERMISSION_SCRIPT, 'axb35-power-permission', action];
    if (action === 'install')
        args.push(group);
    const proc = Gio.Subprocess.new(args,
        Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
    await proc.communicate_utf8_async(null, cancellable);
    return proc.get_if_exited() && [0, 3].includes(proc.get_exit_status());
}
