// SPDX-License-Identifier: GPL-2.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {getMode, padWatts, UNKNOWN_ICON} from './modes.js';

export const Indicator = GObject.registerClass(
class Axb35PowerIndicator extends PanelMenu.Button {
    _init(gettext) {
        super._init(0.5, gettext('APU power'));
        this._gettext = gettext;
        this._lastModeIconName = null;
        this.add_style_class_name('axb35-power-indicator');

        const content = new St.BoxLayout({style_class: 'axb35-power-indicator-content'});
        content.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._wattsLabel = new St.Label({
            style_class: 'axb35-power-watts',
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._modeIcon = new St.Icon({
            icon_name: UNKNOWN_ICON,
            style_class: 'system-status-icon axb35-power-indicator-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        content.add_child(this._wattsLabel);
        content.add_child(this._modeIcon);
        this.add_child(content);
    }

    setLinked(linked) {
        if (linked)
            this.add_style_class_name('axb35-power-linked');
        else
            this.remove_style_class_name('axb35-power-linked');
    }

    update(mode, watts) {
        const _ = this._gettext;
        const info = getMode(mode);
        const modeName = info ? _(info.name) : _('Unknown power limit');
        const iconName = info?.icon ?? UNKNOWN_ICON;
        if (iconName !== this._lastModeIconName) {
            this._modeIcon.icon_name = iconName;
            this._lastModeIconName = iconName;
        }
        this._wattsLabel.visible = watts !== null;
        if (watts !== null)
            this._wattsLabel.text = _('%s W').format(padWatts(watts));

        this.accessible_name = watts === null
            ? _('APU power, %s').format(modeName)
            : _('APU power, %s, %d watts').format(modeName, watts);
    }
});
