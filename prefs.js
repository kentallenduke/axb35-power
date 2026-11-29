// SPDX-License-Identifier: GPL-2.0-or-later

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {modeAccess} from './lib/driver.js';
import {MODES, wattsKey} from './lib/modes.js';
import {adminGroup, changePermission, MANUAL_COMMAND, MANUAL_RULE, RULE_PATH} from './lib/permission.js';
import {activeProfile, connectProfiles} from './lib/profiles.js';

const ruleFile = Gio.File.new_for_path(RULE_PATH);

function addSwitch(group, settings, key, title, subtitle) {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(row);
    return row;
}

export default class Axb35PowerPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const _ = this.gettext.bind(this);
        const settings = this.getSettings();
        const shellSettings = new Gio.Settings({schema_id: 'org.gnome.shell'});
        const cancellable = new Gio.Cancellable();
        let proxy = null;
        let profilesReady = false;
        let driverAction = 'install';

        const page = new Adw.PreferencesPage();
        const top = new Adw.PreferencesGroup({title: _('Top bar')});
        addSwitch(top, settings, 'show-indicator',
            _('Show in the top bar'), _('Off: change modes from Power Mode in Quick Settings'));
        const power = addSwitch(top, settings, 'show-power',
            _('Show wattage'), _('Reads the APU every 2 s while shown'));
        settings.bind('show-indicator', power, 'sensitive', Gio.SettingsBindFlags.GET);

        const profiles = new Adw.PreferencesGroup({title: _('Power Mode')});
        addSwitch(profiles, settings, 'link-power-mode', _('Change with Power Mode'),
            _('Power Saver, Balanced and Performance also set Quiet, Balanced and Performance. The front button changes Power Mode.'));
        addSwitch(profiles, settings, 'button-osd', _('Show a message for the front button'), '');

        const limits = new Adw.PreferencesGroup({
            title: _('Limits'),
            description: _('What each position means on your board. These are the GMKtec EVO-X2 values; other AXB35-02 boards can differ.'),
        });
        for (const mode of MODES) {
            const row = Adw.SpinRow.new_with_range(10, 250, 5);
            row.title = _(mode.name);
            row.add_suffix(new Gtk.Label({label: _('W'), valign: Gtk.Align.CENTER}));
            settings.bind(wattsKey(mode.id), row, 'value', Gio.SettingsBindFlags.DEFAULT);
            limits.add(row);
        }

        const status = new Adw.PreferencesGroup({title: _('Status')});
        const unavailable = new Adw.ActionRow({
            title: _("Without the top bar icon or Power Mode, there's no way to change the mode."),
            title_lines: 0,
            visible: false,
        });
        unavailable.add_prefix(new Gtk.Image({icon_name: 'dialog-warning-symbolic'}));
        const driver = new Adw.ActionRow({title: _('Driver')});
        const permission = new Adw.ActionRow({title: _('Change without a password')});
        const button = new Gtk.Button({label: _('Allow…'), valign: Gtk.Align.CENTER, sensitive: false});
        permission.add_suffix(button);
        const andromeda = new Adw.ActionRow({
            title: _('Andromeda'),
            subtitle: _("Uses Andromeda's top bar and menu style"),
        });

        for (const row of [unavailable, driver, permission, andromeda])
            status.add(row);
        for (const group of [top, profiles, limits, status])
            page.add(group);
        window.add(page);

        const updateWarning = () => {
            unavailable.visible = profilesReady && !settings.get_boolean('show-indicator') &&
                (activeProfile(proxy) === null || !settings.get_boolean('link-power-mode'));
        };
        const updateAndromeda = () => {
            andromeda.visible = shellSettings.get_strv('enabled-extensions').includes('andromeda@kent');
        };
        const refreshDriver = async () => {
            if (cancellable.is_cancelled())
                return;
            const [access, rule] = await Promise.allSettled([
                modeAccess(cancellable),
                ruleFile.query_info_async('standard::type', Gio.FileQueryInfoFlags.NONE, 0, cancellable),
            ]);
            if (cancellable.is_cancelled())
                return;

            const present = access.status === 'fulfilled' && access.value.present;
            const writable = access.status === 'fulfilled' && access.value.writable;
            const installed = rule.status === 'fulfilled';
            driver.subtitle = present ? _('ec_su_axb35 · loaded') : _('ec_su_axb35 · not loaded');
            permission.subtitle = writable ? _('Allowed') : installed ? _('udev rule installed') : '';
            driverAction = writable || (!present && installed) ? 'remove' : 'install';
            button.label = driverAction === 'remove' ? _('Remove') : _('Allow…');
            button.sensitive = true;
        };

        const setPermission = async () => {
            if (cancellable.is_cancelled())
                return;
            button.sensitive = false;
            try {
                const group = driverAction === 'install' ? await adminGroup(cancellable) : null;
                if (cancellable.is_cancelled())
                    return;
                if (driverAction === 'install' && !group) {
                    const dialog = new Adw.AlertDialog({
                        heading: _('Automatic setup is unavailable'),
                        body: _('Automatic setup needs a wheel, sudo or admin group membership. See the README for manual setup.') +
                            '\n\n' + MANUAL_COMMAND,
                        extra_child: new Gtk.Label({
                            label: MANUAL_RULE,
                            selectable: true,
                            wrap: true,
                            wrap_mode: Pango.WrapMode.WORD_CHAR,
                            xalign: 0,
                        }),
                    });
                    dialog.add_response('close', _('Close'));
                    dialog.close_response = 'close';
                    dialog.present(window);
                } else {
                    await changePermission(driverAction, cancellable, group);
                }
            } catch {
                // The subprocess can finish after the preferences window closes.
            } finally {
                await refreshDriver();
            }
        };

        const indicatorChanged = settings.connect('changed::show-indicator', updateWarning);
        const linkChanged = settings.connect('changed::link-power-mode', updateWarning);
        const andromedaChanged = shellSettings.connect('changed::enabled-extensions', updateAndromeda);
        let propertiesChanged = 0;
        let ownerChanged = 0;
        window.connect('close-request', () => {
            if (cancellable.is_cancelled())
                return false;
            cancellable.cancel();
            settings.disconnect(indicatorChanged);
            settings.disconnect(linkChanged);
            shellSettings.disconnect(andromedaChanged);
            if (proxy) {
                proxy.disconnect(propertiesChanged);
                proxy.disconnect(ownerChanged);
                proxy = null;
            }
            return false;
        });

        button.connect('clicked', setPermission);
        updateAndromeda();
        refreshDriver();
        connectProfiles(cancellable).then(connection => {
            if (cancellable.is_cancelled())
                return;

            proxy = connection;
            propertiesChanged = proxy.connect('g-properties-changed', updateWarning);
            ownerChanged = proxy.connect('notify::g-name-owner', updateWarning);
            profilesReady = true;
            updateWarning();
        }).catch(() => {
            if (!cancellable.is_cancelled()) {
                profilesReady = true;
                updateWarning();
            }
        });
    }
}
