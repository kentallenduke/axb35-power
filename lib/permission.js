// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

export const MANUAL_COMMAND = 'sudoedit /etc/udev/rules.d/70-axb35-power.rules';
export const RULE_PATH = '/etc/udev/rules.d/70-axb35-power.rules';

export async function adminGroup(cancellable) {
    const proc = Gio.Subprocess.new(['id', '-Gn'],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    const [stdout] = await proc.communicate_utf8_async(null, cancellable);
    if (!proc.get_successful())
        return null;

    const groups = stdout.trim().split(/\s+/);
    return ['wheel', 'sudo', 'admin'].find(group => groups.includes(group)) ?? null;
}

export async function changePermission(extensionPath, action, cancellable, group) {
    const path = GLib.build_filenamev([extensionPath, 'helper', 'axb35-power-permission']);
    const args = ['pkexec', path, action];
    if (action === 'install')
        args.push(group);
    const proc = Gio.Subprocess.new(args,
        Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
    await proc.communicate_utf8_async(null, cancellable);
    return proc.get_if_exited() && [0, 3].includes(proc.get_exit_status());
}
