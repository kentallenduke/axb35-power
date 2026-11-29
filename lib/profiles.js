// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.DBusProxy, 'new_for_bus');
Gio._promisify(Gio.DBusProxy.prototype, 'call');

const service = 'org.freedesktop.UPower.PowerProfiles';

export function connectProfiles(cancellable) {
    return Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.NONE,
        null, service, '/org/freedesktop/UPower/PowerProfiles', service, cancellable);
}

export function activeProfile(proxy) {
    return proxy?.g_name_owner
        ? proxy.get_cached_property('ActiveProfile')?.unpack() ?? null
        : null;
}

export function setActiveProfile(proxy, profile, cancellable) {
    const value = new GLib.Variant('(ssv)', [
        service, 'ActiveProfile', new GLib.Variant('s', profile),
    ]);
    return proxy.call('org.freedesktop.DBus.Properties.Set', value,
        Gio.DBusCallFlags.NO_AUTO_START, -1, cancellable);
}
