// SPDX-License-Identifier: GPL-2.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {MODES, wattsKey} from './modes.js';

const FADE_MS = 200;
const HOLD_MS = 2000;
const POWER_SECONDS = 2;
const OSD_MODES = MODES.toReversed();

function row(styleClass, ...children) {
    const box = new St.BoxLayout({style_class: styleClass});
    box.add_accessible_state(Atk.StateType.HORIZONTAL);
    for (const child of children)
        box.add_child(child);
    return box;
}

function textColumn(title, subtitle) {
    const box = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    box.add_accessible_state(Atk.StateType.VERTICAL);
    box.add_child(title);
    box.add_child(subtitle);
    return box;
}

export class ButtonOsd {
    constructor(settings, gettext, icons, readWatts) {
        this._settings = settings;
        this._gettext = gettext;
        this._icons = icons;
        this._readWatts = readWatts;
        this._cards = null;
        this._mode = null;
        this._watts = null;
        this._hideTimer = 0;
        this._powerTimer = 0;
        this._sharedPowerPolling = false;
        this._powerCancellable = null;
        this._reading = null;
        this._holdsUnredirect = false;
    }

    enable() {
        Main.layoutManager.connectObject('monitors-changed', () => {
            if (this._cards) {
                this._destroyCards();
                this._cards = Main.layoutManager.monitors.map(monitor => this._createCard(monitor.index));
                if (this._hideTimer)
                    this._present();
                else
                    this._syncVisibility();
            }
        }, this);
        global.display.connectObject('in-fullscreen-changed', () => {
            for (const entry of this._cards ?? []) {
                if (Main.layoutManager.monitors[entry.index]?.inFullscreen)
                    this._hideCard(entry);
            }
            this._syncVisibility();
        }, this);
    }

    disable() {
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        this._destroyCards();
        this._syncVisibility();
    }

    show(mode) {
        if (!this._settings.get_boolean('button-osd'))
            return;

        this._cards ??= Main.layoutManager.monitors.map(monitor => this._createCard(monitor.index));
        this._mode = mode;
        this._clearHideTimer();
        this._hideTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOLD_MS, () => {
            this._hideTimer = 0;
            this._fadeOut();
            return GLib.SOURCE_REMOVE;
        });
        this._present();
    }

    hide() {
        for (const entry of this._cards ?? [])
            this._hideCard(entry);
        this._syncVisibility();
    }

    setSharedPowerPolling(polling) {
        if (polling === this._sharedPowerPolling)
            return;
        this._sharedPowerPolling = polling;
        this._syncVisibility();
    }

    updateWatts(watts) {
        if (watts === this._watts)
            return;
        this._watts = watts;
        for (const entry of this._cards ?? []) {
            if (entry.container.visible)
                this._updateDraw(entry);
        }
    }

    refresh() {
        if (!this._mode)
            return;

        const _ = this._gettext;
        const linked = this._settings.get_boolean('link-power-mode');
        for (const mode of OSD_MODES) {
            const name = linked && mode.id === 'quiet' ? _('Power Saver') : _(mode.name);
            const watts = this._settings.get_int(wattsKey(mode.id));
            const active = mode.id === this._mode;
            for (const entry of this._cards) {
                const actors = entry.modes.get(mode.id);
                actors.title.text = name;
                actors.watts.text = _('%d W').format(watts);
                if (active) {
                    actors.box.add_style_class_name('axb35-power-mode-active');
                    entry.card.accessible_name = _('Power Mode: %s, up to %d W').format(name, watts);
                } else {
                    actors.box.remove_style_class_name('axb35-power-mode-active');
                }
            }
        }
    }

    _createCard(index) {
        const _ = this._gettext;
        const container = new St.Widget({
            style_class: 'axb35-power-osd-container',
            layout_manager: new Clutter.BinLayout(),
            reactive: false,
            visible: false,
        });
        container.add_accessible_state(Atk.StateType.HORIZONTAL);
        container.add_constraint(new Layout.MonitorConstraint({index, work_area: true}));
        const card = new St.BoxLayout({
            style_class: 'axb35-power-osd',
            orientation: Clutter.Orientation.VERTICAL,
            // BinLayout centers a child that doesn't expand, whatever its align.
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
            accessible_role: Atk.Role.NOTIFICATION,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
        });
        card.add_accessible_state(Atk.StateType.VERTICAL);
        container.add_child(card);

        // Keep the line's height before the first reading, so the card never grows while shown.
        const draw = new St.Label({style_class: 'axb35-power-muted', text: ' ', opacity: 0});
        card.add_child(row('axb35-power-osd-header', new St.Icon({
            gicon: this._icons.chip,
            style_class: 'axb35-power-header-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }), textColumn(new St.Label({
            text: _('Power Mode'), style_class: 'axb35-power-mode-title',
        }), draw)));
        card.add_child(new St.Label({
            text: _('Power limit · P-MODE').toLocaleUpperCase(),
            style_class: 'axb35-power-osd-label',
        }));

        const modes = new Map();
        for (const mode of OSD_MODES) {
            const icon = new St.Icon({
                icon_name: mode.icon,
                style_class: 'axb35-power-mode-icon',
                y_align: Clutter.ActorAlign.CENTER,
            });
            const title = new St.Label({style_class: 'axb35-power-mode-title'});
            const subtitle = new St.Label({
                text: _(mode.subtitle), style_class: 'axb35-power-mode-subtitle axb35-power-muted',
            });
            const watts = new St.Label({
                style_class: 'axb35-power-mode-watts axb35-power-muted',
                y_align: Clutter.ActorAlign.CENTER,
            });
            const box = row('axb35-power-osd-mode', icon, textColumn(title, subtitle), watts);
            card.add_child(box);
            modes.set(mode.id, {box, title, watts});
        }

        card.add_child(row('axb35-power-hint', new St.Icon({
            gicon: this._icons.button,
            style_class: 'axb35-power-hint-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }), new St.Label({
            text: _('Follows the P-MODE button on the front.'),
            style_class: 'axb35-power-muted',
        })));
        Main.layoutManager.uiGroup.add_child(container);
        return {index, container, card, draw, modes};
    }

    _present() {
        this.refresh();
        for (const entry of this._cards) {
            if (Main.layoutManager.monitors[entry.index].inFullscreen) {
                this._hideCard(entry);
                continue;
            }
            const {container, card} = entry;
            this._updateDraw(entry);
            card.remove_transition('opacity');
            if (!container.visible) {
                card.opacity = 0;
                container.show();
                container.get_parent().set_child_above_sibling(container, null);
            }
            if (card.opacity < 255) {
                card.ease({
                    opacity: 255,
                    duration: FADE_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            }
        }
        this._syncVisibility();
    }

    _fadeOut() {
        for (const {container, card} of this._cards) {
            if (!container.visible)
                continue;
            card.ease({
                opacity: 0,
                duration: FADE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    container.hide();
                    this._syncVisibility();
                },
            });
        }
    }

    _updateDraw({draw}) {
        const known = this._watts !== null;
        draw.opacity = known ? 255 : 0;
        draw.text = known ? this._gettext('APU drawing %d W now').format(this._watts) : ' ';
    }

    _hideCard({container, card}) {
        card.remove_transition('opacity');
        container.hide();
    }

    _clearHideTimer() {
        if (this._hideTimer)
            GLib.Source.remove(this._hideTimer);
        this._hideTimer = 0;
    }

    _destroyCards() {
        for (const entry of this._cards ?? []) {
            this._hideCard(entry);
            entry.container.destroy();
        }
        this._cards = null;
    }

    _syncVisibility() {
        const visible = this._cards?.some(({container}) => container.visible) ?? false;
        if (!visible) {
            this._mode = null;
            this._clearHideTimer();
            if (!this._sharedPowerPolling)
                this._watts = null;
        }

        // Leave direct scanout available to a fullscreen monitor alongside the cards.
        const holdUnredirect = visible && !Main.layoutManager.monitors.some(monitor => monitor.inFullscreen);
        if (holdUnredirect !== this._holdsUnredirect) {
            if (holdUnredirect)
                global.compositor.disable_unredirect();
            else
                global.compositor.enable_unredirect();
            this._holdsUnredirect = holdUnredirect;
        }

        if (!visible || this._sharedPowerPolling) {
            if (this._powerTimer)
                GLib.Source.remove(this._powerTimer);
            this._powerTimer = 0;
            this._powerCancellable?.cancel();
            this._powerCancellable = null;
        } else if (!this._powerTimer) {
            this._powerCancellable = new Gio.Cancellable();
            this._powerTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POWER_SECONDS, () => {
                this._pollWatts();
                return GLib.SOURCE_CONTINUE;
            });
            // The first seconds-based timeout can coalesce past the end of a short display.
            const source = GLib.MainContext.default().find_source_by_id(this._powerTimer);
            source.set_ready_time(GLib.get_monotonic_time() + POWER_SECONDS * GLib.USEC_PER_SEC);
            this._pollWatts();
        }
    }

    async _pollWatts() {
        const cancellable = this._powerCancellable;
        if (!cancellable || this._reading === cancellable)
            return;
        this._reading = cancellable;
        try {
            const watts = await this._readWatts(cancellable);
            if (!cancellable.is_cancelled())
                this.updateWatts(watts);
        } finally {
            if (this._reading === cancellable)
                this._reading = null;
        }
    }
}
