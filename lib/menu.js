// SPDX-License-Identifier: GPL-2.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {DRIVER_URL} from './driver.js';
import {MODES, wattsKey} from './modes.js';

export const POWER_SAMPLES = 60;

const rpmFormat = new Intl.NumberFormat();

Gio._promisify(Gio.AppInfo, 'launch_default_for_uri_async');

function label(text, styleClass = null, params = {}) {
    return new St.Label({text, style_class: styleClass, ...params});
}

function wrap(actor) {
    actor.clutter_text.set_line_wrap(true);
    actor.clutter_text.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
    actor.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
    return actor;
}

function column(...children) {
    const box = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
    });
    box.add_accessible_state(Atk.StateType.VERTICAL);
    for (const child of children)
        box.add_child(child);
    return box;
}

function displayRow(menu, styleClass) {
    const section = new PopupMenu.PopupMenuSection();
    const row = section.box;
    row.orientation = Clutter.Orientation.HORIZONTAL;
    row.y_expand = false;
    // Keep the menu row spacing and padding supplied by the theme.
    row.add_style_class_name('popup-menu-item');
    row.add_style_class_name('popup-inactive-menu-item');
    row.add_style_class_name(styleClass);
    row.add_accessible_state(Atk.StateType.HORIZONTAL);
    menu.addMenuItem(section);
    return row;
}

function setColor(cr, color, opacity = 1) {
    cr.setSourceRGBA(color.red / 255, color.green / 255,
        color.blue / 255, color.alpha / 255 * opacity);
}

export class PowerMenu {
    constructor(menu, settings, gettext, icons, selectMode, openPowerMode) {
        this._menu = menu;
        this._settings = settings;
        this._gettext = gettext;
        this._samples = [];
        this._limit = null;
        this._rows = new Map();

        const {box} = menu;
        box.add_style_class_name('axb35-power-menu');
        const stSettings = St.Settings.get();
        const syncHighContrast = () => {
            if (stSettings.high_contrast)
                box.add_style_class_name('axb35-power-high-contrast');
            else
                box.remove_style_class_name('axb35-power-high-contrast');
        };
        stSettings.connectObject('notify::high-contrast', syncHighContrast, box);
        syncHighContrast();

        const header = displayRow(menu, 'axb35-power-header');
        header.add_child(new St.Icon({
            gicon: icons.chip,
            style_class: 'popup-menu-icon axb35-power-header-icon',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._headerSubtitle = label(gettext('Package draw'), 'axb35-power-muted');
        header.add_child(column(label(gettext('APU power'), 'axb35-power-mode-title'),
            this._headerSubtitle));

        const reading = displayRow(menu, 'axb35-power-reading');
        this._number = label('—', 'axb35-power-reading-number');
        reading.add_child(this._number);
        reading.add_child(label(gettext('W'), 'axb35-power-reading-unit', {
            y_align: Clutter.ActorAlign.END,
        }));
        this._limitValue = label('—', 'axb35-power-mode-watts axb35-power-muted', {
            x_align: Clutter.ActorAlign.END,
        });
        const limit = column(label(gettext('limit'), 'axb35-power-muted', {x_align: Clutter.ActorAlign.END}),
            this._limitValue);
        limit.add_style_class_name('axb35-power-limit');
        limit.y_align = Clutter.ActorAlign.END;
        reading.add_child(limit);

        const graph = displayRow(menu, 'axb35-power-graph-row');
        this._graph = new St.DrawingArea({
            style_class: 'axb35-power-graph',
            accessible_name: gettext('Wattage over the last 2 minutes'),
            x_expand: true,
        });
        this._graph.connect('repaint', area => this._drawGraph(area));
        const caption = new St.BoxLayout({style_class: 'axb35-power-graph-caption'});
        caption.add_accessible_state(Atk.StateType.HORIZONTAL);
        caption.add_child(label(gettext('2 min ago'), 'axb35-power-muted'));
        this._peak = wrap(label('', 'axb35-power-muted', {
            x_expand: true, x_align: Clutter.ActorAlign.CENTER,
        }));
        caption.add_child(this._peak);
        caption.add_child(label(gettext('now'), 'axb35-power-muted'));
        const graphBox = column(this._graph, caption);
        graphBox.add_style_class_name('axb35-power-graph-box');
        graph.add_child(graphBox);

        this._status = displayRow(menu, 'axb35-power-status');
        this._statusText = wrap(label('', 'axb35-power-muted'));
        this._status.add_child(column(
            label(gettext('Power limit unavailable'), 'axb35-power-mode-title'), this._statusText));
        this._status.hide();

        for (const mode of MODES) {
            const row = new PopupMenu.PopupBaseMenuItem({style_class: 'axb35-power-mode'});
            row.add_accessible_state(Atk.StateType.HORIZONTAL);
            row.add_child(new St.Icon({
                icon_name: mode.icon,
                style_class: 'popup-menu-icon axb35-power-mode-icon',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const title = label(gettext(mode.name), 'axb35-power-mode-title');
            row.add_child(column(title, label(gettext(mode.subtitle),
                'axb35-power-mode-subtitle axb35-power-muted')));
            row.label_actor = title;
            const watts = label('', 'axb35-power-mode-watts axb35-power-muted', {
                y_align: Clutter.ActorAlign.CENTER,
            });
            row.add_child(watts);
            row.connect('activate', () => selectMode(mode.id));
            menu.addMenuItem(row);
            this._rows.set(mode.id, {row, watts});
        }

        const hint = displayRow(menu, 'axb35-power-hint');
        hint.add_child(new St.Icon({
            gicon: icons.button,
            style_class: 'axb35-power-hint-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        hint.add_child(wrap(label(gettext('The P-MODE button on the front changes this too.'),
            'axb35-power-muted')));
        this._driverItem = new PopupMenu.PopupMenuItem(gettext('Driver instructions'));
        this._driverItem.connect('activate', async () => {
            try {
                await Gio.AppInfo.launch_default_for_uri_async(
                    DRIVER_URL, global.create_app_launch_context(0, -1), null);
            } catch (error) {
                console.error(`AXB35 Power: ${error.message}`);
            }
        });
        this._driverItem.hide();
        menu.addMenuItem(this._driverItem);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._sensors = displayRow(menu, 'axb35-power-sensors');
        this._sensorText = label('', 'axb35-power-muted');
        this._sensors.add_child(this._sensorText);
        this._sensors.hide();

        this._powerModeItem = new PopupMenu.PopupMenuItem(gettext('Power Mode settings'), {
            style_class: 'axb35-power-settings',
        });
        this._powerModeItem.label.x_expand = true;
        this._powerModeItem.add_child(new St.Icon({
            icon_name: 'go-next-symbolic',
            style_class: 'popup-menu-icon axb35-power-settings-chevron',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._powerModeItem.connect('activate', () => {
            this._menu.close({animate: false});
            openPowerMode();
        });
        this._powerModeItem.hide();
        menu.addMenuItem(this._powerModeItem);
    }

    setPowerModeAvailable(available) {
        this._powerModeItem.visible = available;
    }

    setCpuName(name) {
        const _ = this._gettext;
        this._headerSubtitle.text = name ? _('%s · package draw').format(name) : _('Package draw');
    }

    updateMode(mode, status, missingRelease) {
        const _ = this._gettext;
        this._limit = mode ? this._settings.get_int(wattsKey(mode)) : null;
        this._limitValue.text = this._limit === null ? '—' : _('%d W').format(this._limit);

        for (const [id, {row, watts}] of this._rows) {
            const active = id === mode;
            row.setOrnament(active ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            if (active)
                row.add_style_class_name('axb35-power-mode-active');
            else
                row.remove_style_class_name('axb35-power-mode-active');
            row.setSensitive(status === 'ready');
            row.opacity = status === 'ready' ? 255 : 97;
            watts.text = _('%d W').format(this._settings.get_int(wattsKey(id)));
        }

        this._status.visible = status === 'missing' || status === 'error';
        this._driverItem.visible = status === 'missing';
        if (status === 'missing' && missingRelease) {
            this._statusText.text =
                _("The ec_su_axb35 driver isn't installed for kernel %s.").format(missingRelease);
        } else if (status === 'missing') {
            this._statusText.text = _("The ec_su_axb35 driver isn't loaded.");
        } else if (status === 'error') {
            this._statusText.text = _("The embedded controller didn't answer.");
        }
        this._updateGraph();
    }

    updatePower(watts, samples) {
        this._samples = samples;
        this._number.text = watts === null ? '—' : String(watts);
        this._updateGraph();
    }

    _updateGraph() {
        const _ = this._gettext;
        const peak = Math.max(-Infinity, ...this._samples.filter(sample => sample !== null));
        if (peak === -Infinity)
            this._peak.text = _('peak —');
        else if (this._limit === null)
            this._peak.text = _('peak %d W').format(peak);
        else
            this._peak.text = _('peak %d W · dashed line = %d W').format(peak, this._limit);
        if (this._menu.isOpen)
            this._graph.queue_repaint();
    }

    updateSensors(sensors) {
        const _ = this._gettext;
        const readings = [];
        const {temperature = null, rpm = null} = sensors ?? {};
        if (temperature !== null)
            readings.push(_('APU %d °C').format(temperature));
        if (rpm !== null)
            readings.push(_('fans %s rpm').format(rpmFormat.format(rpm)));
        this._sensorText.text = readings.join(' · ');
        this._sensors.visible = readings.length > 0;
    }

    _drawGraph(area) {
        const [width, height] = area.get_surface_size();
        const cr = area.get_context();
        try {
            const theme = area.get_theme_node();
            const traceColor = theme.get_foreground_color();
            const [hasLimitColor, limitColor] = theme.lookup_color('-axb35-limit-color', false);
            const guideColor = hasLimitColor ? limitColor : theme.get_parent().get_foreground_color();
            const guideOpacity = hasLimitColor ? 1 : 0.5;
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const lineWidth = 2 * scale;
            const top = lineWidth;
            const bottom = height - lineWidth / 2;
            const left = lineWidth / 2;
            const right = width - left;
            if (right <= left || bottom <= top)
                return;

            const middle = Math.round((top + bottom - scale) / 2) + scale / 2;
            cr.moveTo(0, middle);
            cr.lineTo(width, middle);
            cr.setLineWidth(scale);
            setColor(cr, guideColor, guideOpacity / 4);
            cr.stroke();

            const peak = Math.max(1, ...this._samples);
            const limit = this._limit ?? peak;
            const xStep = (right - left) / (POWER_SAMPLES - 1);
            const start = right - xStep * (this._samples.length - 1);

            // Gaps in the samples represent ticks when the sensor could not be read.
            let segment = [];
            const drawSegment = () => {
                if (!segment.length)
                    return;
                const [firstX, firstY] = segment[0];
                if (segment.length === 1)
                    segment.unshift([Math.max(left, firstX - Math.min(xStep, lineWidth)), firstY]);
                const [startX, startY] = segment[0];
                const [lastX] = segment.at(-1);
                const trace = () => {
                    cr.moveTo(startX, startY);
                    for (const [x, y] of segment.slice(1))
                        cr.lineTo(x, y);
                };
                trace();
                cr.lineTo(lastX, bottom);
                cr.lineTo(startX, bottom);
                cr.closePath();
                setColor(cr, traceColor, 0.18);
                cr.fill();

                trace();
                setColor(cr, traceColor);
                cr.setLineWidth(lineWidth);
                cr.stroke();
                segment = [];
            };
            for (const [i, watts] of this._samples.entries()) {
                if (watts === null)
                    drawSegment();
                else
                    segment.push([start + i * xStep, bottom - (bottom - top) * Math.min(watts / limit, 1)]);
            }
            drawSegment();

            if (this._limit !== null) {
                cr.moveTo(0, top);
                cr.lineTo(width, top);
                cr.setDash([4 * scale, 4 * scale], 0);
                cr.setLineWidth(scale);
                setColor(cr, guideColor, guideOpacity);
                cr.stroke();
            }
        } finally {
            cr.$dispose();
        }
    }
}
