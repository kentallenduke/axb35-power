// SPDX-License-Identifier: GPL-2.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {getMode, wattsKey} from './modes.js';

const FADE_MS = 200;
const HOLD_MS = 2000;
const POWER_SECONDS = 2;

function lookupAlignment(node, name, fallback) {
    const [found, value] = node.lookup_double(name, false);
    const alignment = found ? value : fallback;
    if (alignment < 0.25)
        return Clutter.ActorAlign.START;
    if (alignment < 0.75)
        return Clutter.ActorAlign.CENTER;
    return Clutter.ActorAlign.END;
}

const OsdPill = GObject.registerClass(class OsdPill extends St.BoxLayout {
    resetWidth() {
        this._shownWidth = 0;
        this.queue_relayout();
    }

    vfunc_get_preferred_width(forHeight) {
        const [minimum, natural] = super.vfunc_get_preferred_width(forHeight);
        // Keep the widest size requested during this display, including changes of mode.
        this._shownWidth = Math.max(this._shownWidth ?? 0, natural);
        return [minimum, this._shownWidth];
    }
});

export class ButtonOsd {
    constructor(settings, gettext, buttonIcon, readWatts) {
        this._settings = settings;
        this._gettext = gettext;
        this._buttonIcon = buttonIcon;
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
        const selected = getMode(mode);
        if (!selected || !this._settings.get_boolean('button-osd'))
            return;

        this._cards ??= Main.layoutManager.monitors.map(monitor => this._createCard(monitor.index));
        this._mode = selected;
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
        if (!this._mode)
            return;
        const limit = this._settings.get_int(wattsKey(this._mode.id));
        for (const {container, subtitle} of this._cards) {
            if (container.visible)
                this._updateSubtitle(subtitle, limit);
        }
    }

    refresh() {
        if (!this._mode)
            return;

        const _ = this._gettext;
        const {id, name, icon: iconName} = this._mode;
        const titleText = id === 'quiet' && this._settings.get_boolean('link-power-mode')
            ? _('Power Saver') : _(name);
        const limit = this._settings.get_int(wattsKey(id));
        const accessibleName = _('Power Mode: %s, up to %d W').format(titleText, limit);
        for (const {card, icon, title, subtitle} of this._cards) {
            icon.icon_name = iconName;
            title.text = titleText;
            // Measure the full line with three tabular digits for the limit and reading.
            subtitle.width = -1;
            this._updateSubtitle(subtitle, 888, 888);
            subtitle.width = Math.ceil(subtitle.get_preferred_width(-1)[1]);
            this._updateSubtitle(subtitle, limit);
            card.accessible_name = accessibleName;
        }
    }

    _createCard(index) {
        const container = new St.Widget({
            style_class: 'axb35-power-osd-container',
            layout_manager: new Clutter.BinLayout(),
            reactive: false,
            visible: false,
        });
        container.add_accessible_state(Atk.StateType.HORIZONTAL);
        container.add_constraint(new Layout.MonitorConstraint({index, work_area: true}));
        const card = new OsdPill({
            style_class: 'axb35-power-osd',
            orientation: Clutter.Orientation.HORIZONTAL,
            // BinLayout centers a child that doesn't expand, whatever its align.
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
            accessible_role: Atk.Role.NOTIFICATION,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
        });
        card.add_accessible_state(Atk.StateType.HORIZONTAL);
        container.add_child(card);

        const icon = new St.Icon({
            style_class: 'axb35-power-osd-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const title = new St.Label({style_class: 'axb35-power-osd-title'});
        const subtitle = new St.Label({
            style_class: 'axb35-power-osd-subtitle axb35-power-muted',
        });
        const textColumn = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        textColumn.add_accessible_state(Atk.StateType.VERTICAL);
        textColumn.add_child(title);
        textColumn.add_child(subtitle);
        card.add_child(icon);
        card.add_child(textColumn);
        card.add_child(new St.Icon({
            gicon: this._buttonIcon,
            style_class: 'axb35-power-osd-button',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        Main.layoutManager.uiGroup.add_child(container);
        return {index, container, card, icon, title, subtitle};
    }

    _present() {
        this.refresh();
        for (const entry of this._cards) {
            if (Main.layoutManager.monitors[entry.index].inFullscreen) {
                this._hideCard(entry);
                continue;
            }
            const {container, card} = entry;
            card.remove_transition('opacity');
            if (!container.visible) {
                card.opacity = 0;
                container.show();
                card.resetWidth();
                container.get_parent().set_child_above_sibling(container, null);
            }
            const node = container.get_theme_node();
            card.x_align = lookupAlignment(node, '-axb35-osd-x-align', 0.5);
            card.y_align = lookupAlignment(node, '-axb35-osd-y-align', 1);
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

    _updateSubtitle(subtitle, limit, watts = this._watts) {
        const _ = this._gettext;
        subtitle.text = watts === null
            ? _('%d W limit').format(limit)
            : _('%d W limit · APU %d W now').format(limit, watts);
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
