// SPDX-License-Identifier: GPL-2.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {getMode, modeForProfile, wattsKey} from './modes.js';

const ANDROMEDA = 'andromeda@kent';
const HIGH_CONTRAST_CLASS = 'axb35-power-high-contrast';
const MENU_CLASS = 'axb35-power-qs-menu';
const subtitles = ['Up to %d W, quietest', 'Up to %d W', 'Up to %d W, fans louder'];

// Keep the guard tripped across enable/disable cycles in the same Shell session.
let stockIconConflict = false;

function andromedaOwnsStockIcon() {
    const state = Main.extensionManager.lookup(ANDROMEDA)?.state;
    return state === ExtensionState.ACTIVATING ||
        state === ExtensionState.ACTIVE ||
        state === ExtensionState.DEACTIVATING;
}

export class PowerMode {
    constructor(settings, gettext, buttonIcon, onAvailability, onProfileSelected, onMenuOpenChanged) {
        this._settings = settings;
        this._gettext = gettext;
        this._buttonIcon = buttonIcon;
        this._onAvailability = onAvailability;
        this._onProfileSelected = onProfileSelected;
        this._onMenuOpenChanged = onMenuOpenChanged;
        this._enabled = false;
        this._decorate = false;
        this._mode = null;
        this._watts = null;
        this._hideStock = false;
        this._retry = 0;
        this._toggle = null;
        this._headerSubtitle = null;
        this._headerIdle = 0;
        this._stockIcon = null;
        this._stockIconVisibleId = 0;
        this._stockIconIdle = 0;
        this._iconRehides = [];
        this._profileLabels = new Map();
    }

    enable() {
        this._enabled = true;
        Main.extensionManager.connectObject('extension-state-changed', (_manager, info) => {
            if (info.uuid !== ANDROMEDA)
                return;

            if (andromedaOwnsStockIcon()) {
                this._syncStockIcon();
            } else if (!this._stockIconIdle) {
                // Let Andromeda finish removing its visibility handler.
                this._stockIconIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._stockIconIdle = 0;
                    this._syncStockIcon();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }, this);

        if (this._findToggle())
            return;

        const deadline = GLib.get_monotonic_time() + 10 * GLib.USEC_PER_SEC;
        this._retry = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            if (!this._findToggle() && GLib.get_monotonic_time() < deadline)
                return GLib.SOURCE_CONTINUE;
            this._retry = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        this._enabled = false;
        if (this._headerIdle)
            GLib.Source.remove(this._headerIdle);
        this._headerIdle = 0;
        this._setHeaderSubtitle('');
        Main.extensionManager.disconnectObject(this);
        if (this._retry)
            GLib.Source.remove(this._retry);
        this._retry = 0;
        if (this._stockIconIdle)
            GLib.Source.remove(this._stockIconIdle);
        this._stockIconIdle = 0;
        this._syncStockIcon();

        const toggle = this._toggle;
        if (toggle) {
            toggle._profileSection.box.remove_style_class_name(HIGH_CONTRAST_CLASS);
            if (this._decorate)
                this._setMenuDecoration(false);
            this._disconnectToggle();
            // The stock constructor can have a proxy before it has Profiles.
            if (toggle._proxy?.Profiles)
                this._originalSyncProfiles.call(toggle);
            else if (this._decorate)
                this._clearProfiles(toggle);
            this._originalSync.call(toggle);
        }
        this._stockIcon?.disconnectObject(this);
        this._stockIcon = null;
    }

    get available() {
        return this._toggle?.visible ?? false;
    }

    get menuOpen() {
        return this._enabled && this._decorate && (this._toggle?.menu?.isOpen ?? false);
    }

    open() {
        if (!this.available)
            return;
        Main.panel.statusArea.quickSettings.menu.open();
        this._toggle.menu.open();
    }

    update(mode, linked, hideStock) {
        const wasDecorated = this._decorate;
        this._mode = mode;
        this._decorate = linked && mode !== null;
        this._hideStock = hideStock;
        this._syncStockIcon();

        const toggle = this._toggle;
        if (!toggle)
            return;
        if (this._decorate !== wasDecorated) {
            this._setMenuDecoration(this._decorate);
            if (toggle._proxy?.Profiles)
                toggle._syncProfiles();
            else if (wasDecorated)
                this._clearProfiles(toggle);
        } else if (this._decorate) {
            this._updateProfileLabels();
        }
        if (this._decorate || wasDecorated)
            toggle._sync();
    }

    updateWatts(watts) {
        this._watts = watts;
        if (this.menuOpen)
            this._queueHeaderSync();
    }

    _findToggle() {
        const stock = Main.panel.statusArea.quickSettings?._powerProfiles;
        const toggle = stock?._powerProfilesToggle;
        if (!toggle)
            return false;

        this._toggle = toggle;
        this._headerSubtitle = toggle.menu._headerSubtitle;
        this._headerSubtitle?.connectObject('destroy', () => {
            this._headerSubtitle = null;
        }, this);
        this._stockIcon = stock._indicator;
        this._stockIcon?.connectObject('destroy', () => {
            this._stockIcon = null;
            this._stockIconVisibleId = 0;
        }, this);
        this._originalSync = toggle._sync;
        this._originalSyncProfiles = toggle._syncProfiles;
        const originalSync = this._originalSync;
        const originalSyncProfiles = this._originalSyncProfiles;
        const feature = this;
        const onDestroy = () => {
            this._disconnectToggle();
            this._onAvailability(false);
            this._onMenuOpenChanged();
        };

        toggle._sync = function (...args) {
            const result = originalSync.apply(this, args);
            if (feature._enabled && feature._decorate && this.visible && this.subtitle) {
                const _ = feature._gettext;
                const watts = feature._settings.get_int(wattsKey(feature._mode));
                this.subtitle = _('%s · %d W').format(this.subtitle, watts);
            }
            return result;
        };
        toggle._syncProfiles = function (...args) {
            const result = originalSyncProfiles.apply(this, args);
            if (feature._enabled) {
                feature._profileLabels.clear();
                if (feature._decorate)
                    feature._decorateProfiles(this);
            }
            return result;
        };
        toggle.connectObject(
            'destroy', onDestroy,
            'notify::visible', () => this._onAvailability(this.available),
            'clicked', () => {
                if (this._enabled && this._decorate) {
                    const profile = toggle.checked
                        ? 'balanced'
                        : global.settings.get_string('last-selected-power-profile');
                    this._onProfileSelected(profile);
                }
            }, this);
        toggle.menu.connectObject(
            'destroy', onDestroy,
            'open-state-changed', () => {
                if (this._enabled && this._decorate) {
                    this._queueHeaderSync();
                    this._onMenuOpenChanged();
                }
            }, this);
        const box = toggle._profileSection.box;
        const stSettings = St.Settings.get();
        const syncHighContrast = () => {
            if (stSettings.high_contrast)
                box.add_style_class_name(HIGH_CONTRAST_CLASS);
            else
                box.remove_style_class_name(HIGH_CONTRAST_CLASS);
        };
        stSettings.connectObject('notify::high-contrast', syncHighContrast, this);
        syncHighContrast();
        if (this._decorate) {
            this._setMenuDecoration(true);
            if (toggle._proxy?.Profiles)
                toggle._syncProfiles();
            toggle._sync();
        }
        this._syncStockIcon();
        this._onAvailability(this.available);
        return true;
    }

    _disconnectToggle() {
        const toggle = this._toggle;
        this._toggle = null;
        this._profileLabels.clear();
        this._headerSubtitle?.disconnectObject(this);
        this._headerSubtitle = null;
        St.Settings.get().disconnectObject(this);
        toggle.disconnectObject(this);
        toggle.menu.disconnectObject(this);
        delete toggle._syncProfiles;
        delete toggle._sync;
    }

    _setMenuDecoration(decorated) {
        const {menu} = this._toggle;
        if (decorated)
            menu.box.add_style_class_name(MENU_CLASS);
        else
            menu.box.remove_style_class_name(MENU_CLASS);
        this._queueHeaderSync();
        if (this._enabled && menu.isOpen)
            this._onMenuOpenChanged();
    }

    _queueHeaderSync() {
        if (!this._enabled || this._headerIdle)
            return;
        // Closing Quick Settings can emit open-state-changed during unmap.
        this._headerIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._headerIdle = 0;
            const menu = this._toggle?.menu;
            if (this._enabled && this._headerSubtitle && menu?._headerSubtitle === this._headerSubtitle) {
                const text = this._decorate && menu.isOpen && this._watts !== null
                    ? this._gettext('APU drawing %d W now').format(this._watts) : '';
                this._setHeaderSubtitle(text);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _setHeaderSubtitle(text) {
        const subtitle = this._headerSubtitle;
        if (subtitle && (subtitle.text !== text || subtitle.visible !== !!text))
            subtitle.set({text, visible: !!text});
    }

    _clearProfiles(toggle) {
        // When the service disappears, the stock rebuild cannot read Profiles.
        toggle._profileSection.removeAll();
        toggle._profileItems.clear();
        toggle.menuEnabled = false;
        this._profileLabels.clear();
    }

    _decorateProfiles(toggle) {
        for (const [profile, item] of toggle._profileItems) {
            const mode = modeForProfile(profile);
            if (!mode)
                continue;

            const stack = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            });
            stack.add_accessible_state(Atk.StateType.VERTICAL);
            const subtitle = new St.Label({style_class: 'axb35-power-qs-subtitle axb35-power-muted'});
            item.insert_child_below(stack, item.label);
            item.remove_child(item.label);
            stack.add_child(item.label);
            stack.add_child(subtitle);
            const watts = new St.Label({
                style_class: 'axb35-power-qs-watts axb35-power-muted',
                y_align: Clutter.ActorAlign.CENTER,
            });
            item.insert_child_above(watts, stack);
            item.connect('activate', () => {
                if (this._enabled && this._decorate)
                    this._onProfileSelected(profile);
            });
            this._profileLabels.set(mode, {subtitle, watts});
        }

        const hint = new PopupMenu.PopupMenuItem(
            this._gettext('Follows the P-MODE button on the front of the PC.'),
            {reactive: false, can_focus: false, style_class: 'axb35-power-qs-hint'});
        hint.add_accessible_state(Atk.StateType.HORIZONTAL);
        hint.insert_child_below(new St.Icon({
            gicon: this._buttonIcon,
            style_class: 'axb35-power-qs-hint-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }), hint.label);
        hint.label.add_style_class_name('axb35-power-muted');
        hint.label.clutter_text.set_line_wrap(true);
        hint.label.clutter_text.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
        hint.label.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
        toggle._profileSection.addMenuItem(hint);
        this._updateProfileLabels();
    }

    _updateProfileLabels() {
        const _ = this._gettext;
        for (const [mode, {subtitle, watts}] of this._profileLabels) {
            const limit = this._settings.get_int(wattsKey(mode));
            subtitle.text = _(subtitles[getMode(mode).level]).format(limit);
            watts.text = _('%d W').format(limit);
        }
    }

    _syncStockIcon() {
        const icon = this._stockIcon;
        if (!icon)
            return;

        const andromeda = andromedaOwnsStockIcon();
        const hide = this._enabled && this._toggle && this._hideStock && !andromeda && !stockIconConflict;
        if (this._stockIconVisibleId) {
            if (!hide)
                this._releaseStockIcon(true);
            return;
        }
        if (!hide || this._stockIconIdle)
            return;

        this._stockIconVisibleId = icon.connect('notify::visible', () => {
            if (!this._stockIconVisibleId || !icon.visible || andromedaOwnsStockIcon())
                return;

            const now = GLib.get_monotonic_time();
            this._iconRehides = this._iconRehides.filter(at => now - at < GLib.USEC_PER_SEC);
            if (this._iconRehides.length >= 5) {
                stockIconConflict = true;
                this._releaseStockIcon(false);
                console.warn('AXB35 Power: repeated stock Power Mode icon visibility changes; giving up control for this session.');
                return;
            }

            this._iconRehides.push(now);
            icon.visible = false;
        });
        if (icon.visible)
            icon.visible = false;
    }

    _releaseStockIcon(restore) {
        this._stockIcon.disconnect(this._stockIconVisibleId);
        this._stockIconVisibleId = 0;
        if (restore && this._toggle)
            this._stockIcon.visible = this._toggle.checked;
    }
}
