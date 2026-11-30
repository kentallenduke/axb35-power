// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import * as Driver from './driver.js';
import {Indicator} from './indicator.js';
import {ModeLink} from './link.js';
import {PowerMenu, POWER_SAMPLES} from './menu.js';
import {modeForProfile} from './modes.js';
import {ButtonOsd} from './osd.js';
import {PermissionDialog} from './permissionDialog.js';
import {PowerMode} from './powerMode.js';
import {activeProfile, connectProfiles, setActiveProfile} from './profiles.js';

const MODE_SECONDS = 3;
const POWER_SECONDS = 2;
const UI_SELECTION_PERIOD = 5 * GLib.USEC_PER_SEC;
const MODE_PERIOD = MODE_SECONDS * GLib.USEC_PER_SEC;

export class Controller {
    constructor(extension) {
        this._extension = extension;
        this._indicator = null;
        this._menu = null;
        this._proxy = null;
        this._profileOwner = null;
        this._profileSelection = null;
        this._modeStatus = 'unknown';
        this._missingRelease = null;
        this._missingCheck = null;
        this._modeTimer = 0;
        this._powerTimer = 0;
        this._modeReading = false;
        this._lastModeRead = -Infinity;
        this._powerReading = false;
        this._modeWriting = false;
        this._modeRequest = null;
        this._latestRequest = null;
        this._powerInputs = [];
        this._powerEpoch = 0;
        this._menuVisit = 0;
        this._samples = [];
        this._watts = null;
        this._cpuName = null;
    }

    enable() {
        const extension = this._extension;
        const gettext = extension.gettext.bind(extension);
        this._gettext = gettext;
        this._settings = extension.getSettings();
        this._cancellable = new Gio.Cancellable();
        this._link = new ModeLink();
        const icons = extension.dir.get_child('icons');
        this._icons = {
            chip: new Gio.FileIcon({file: icons.get_child('axb35-power-chip-symbolic.svg')}),
            button: new Gio.FileIcon({file: icons.get_child('axb35-power-button-symbolic.svg')}),
        };
        this._osd = new ButtonOsd(this._settings, gettext, this._icons.button,
            cancellable => Driver.readWatts(this._powerInputs, cancellable));
        this._permission = new PermissionDialog(gettext);
        this._powerMode = new PowerMode(this._settings, gettext, this._icons.button,
            available => this._menu?.setPowerModeAvailable(available),
            profile => {
                this._profileSelection = {profile, at: GLib.get_monotonic_time()};
            }, () => this._syncPowerTimer());

        this._settings.connectObject('changed', (_settings, key) => {
            if (key === 'show-indicator')
                this._syncIndicator();
            else if (key === 'link-power-mode') {
                this._indicator?.setLinked(this._settings.get_boolean(key));
                this._syncProfile();
                this._osd.refresh();
            } else if (key === 'show-power') {
                this._syncPowerTimer();
            } else if (key === 'button-osd' && !this._settings.get_boolean(key)) {
                this._osd.hide();
            } else if (key.endsWith('-watts')) {
                this._updateMode();
                this._osd.refresh();
            }
        }, this);

        this._osd.enable();
        this._powerMode.enable();
        this._syncIndicator();
        this._connectProfiles();
        Driver.readCpuName(this._cancellable).then(name => {
            if (this._cancellable.is_cancelled())
                return;
            this._cpuName = name;
            this._menu?.setCpuName(name);
        });
        Driver.findPowerInputs(this._cancellable).then(inputs => {
            if (this._cancellable.is_cancelled())
                return;
            this._powerInputs = inputs;
            this._syncPowerTimer();
        });
    }

    disable() {
        this._cancellable.cancel();
        this._settings.disconnectObject(this);
        this._proxy?.disconnectObject(this);
        this._proxy = null;
        this._powerMode.disable();
        this._permission.disable();

        if (this._modeTimer)
            GLib.Source.remove(this._modeTimer);
        if (this._powerTimer)
            GLib.Source.remove(this._powerTimer);
        this._modeTimer = this._powerTimer = 0;
        this._modeRequest = null;
        this._latestRequest = null;
        this._samples = [];
        this._osd.disable();
        this._osd = null;
        this._icons = null;
        this._destroyIndicator();
    }

    _syncIndicator() {
        const show = this._settings.get_boolean('show-indicator');
        if (show && !this._indicator) {
            const button = new Indicator(this._gettext);
            const {menu} = button;
            button.setLinked(this._settings.get_boolean('link-power-mode'));
            this._indicator = button;
            this._menu = new PowerMenu(menu, this._settings, this._gettext, this._icons,
                mode => this._dispatch(this._link.selectMode(mode)),
                () => this._powerMode.open());
            this._menu.setCpuName(this._cpuName);
            this._menu.setPowerModeAvailable(this._powerMode.available);
            menu.connectObject('open-state-changed', (_menu, open) => {
                this._menuVisit++;
                if (!open)
                    this._menu.updateSensors(null);
                this._menu.updatePower(this._watts, this._samples);
                this._syncPowerTimer();
            }, this);
            button.connectObject('destroy', () => {
                this._forgetIndicator(menu);
                if (this._latestRequest?.source === 'menu')
                    this._modeRequest = this._latestRequest = null;
                this._syncIndicatorState();
            }, this);
            this._menu.updatePower(this._watts, this._samples);
            Main.panel.addToStatusArea(this._extension.uuid, button, 0, 'right');
        } else if (!show) {
            this._destroyIndicator();
        }

        this._syncIndicatorState();
    }

    _syncIndicatorState() {
        this._syncModeTimer();
        this._syncPowerTimer();
        this._updateMode();
    }

    _destroyIndicator() {
        const button = this._indicator;
        if (!button)
            return;
        button.disconnectObject(this);
        this._forgetIndicator(button.menu);
        button.destroy();
    }

    _forgetIndicator(menu) {
        this._indicator = null;
        this._menu = null;
        this._menuVisit++;
        menu.disconnectObject(this);
    }

    _updateMode() {
        const {mode, linked} = this._link;
        this._syncIndicatorReading();
        this._menu?.updateMode(mode, this._modeStatus, this._missingRelease);
        this._powerMode.update(mode, linked,
            this._indicator !== null && this._settings.get_boolean('link-power-mode'));
    }

    _syncIndicatorReading() {
        const watts = this._settings.get_boolean('show-power') ? this._watts : null;
        this._indicator?.update(this._link.mode, watts);
    }

    async _connectProfiles() {
        try {
            const proxy = await connectProfiles(this._cancellable);
            if (this._cancellable.is_cancelled())
                return;

            this._proxy = proxy;
            proxy.connectObject(
                'g-properties-changed', () => this._syncProfile(),
                'notify::g-name-owner', () => this._syncProfile(), this);
            this._syncProfile();
        } catch {
            // A system without the service still supports the panel indicator.
        }
    }

    _syncProfile() {
        const owner = this._proxy?.g_name_owner ?? null;
        const profile = activeProfile(this._proxy);
        const wanted = profile !== null && this._settings.get_boolean('link-power-mode');
        if (!wanted || owner !== this._profileOwner) {
            this._link.setLinked(false);
            if (this._modeRequest?.source === 'profile')
                this._modeRequest = null;
        }
        if (owner !== this._profileOwner)
            this._profileSelection = null;
        this._profileOwner = owner;

        const wasLinked = this._link.linked;
        this._dispatch(this._link.observeProfile(profile));
        if (wanted)
            this._dispatch(this._link.setLinked(true));
        this._syncModeTimer();
        if (wasLinked !== this._link.linked || !wanted)
            this._updateMode();
    }

    _syncModeTimer() {
        const wanted = this._indicator !== null || this._link.linked;
        if (wanted && !this._modeTimer) {
            this._modeTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, MODE_SECONDS, () => {
                this._pollMode();
                return GLib.SOURCE_CONTINUE;
            });
            const now = GLib.get_monotonic_time();
            if (now - this._lastModeRead >= MODE_PERIOD)
                this._pollMode();
            // The first timeout_add_seconds callback can be coalesced early.
            const source = GLib.MainContext.default().find_source_by_id(this._modeTimer);
            source.set_ready_time(Math.max(now, this._lastModeRead) + MODE_PERIOD);
        } else if (!wanted && this._modeTimer) {
            GLib.Source.remove(this._modeTimer);
            this._modeTimer = 0;
            this._link.resetMode();
            this._modeStatus = 'unknown';
            this._missingCheck = null;
            this._missingRelease = null;
            this._modeRequest = null;
            this._latestRequest = null;
        }
    }

    async _pollMode() {
        if (this._modeReading || this._modeWriting)
            return;

        this._modeReading = true;
        this._lastModeRead = GLib.get_monotonic_time();
        try {
            const {mode, status} = await Driver.readMode(this._cancellable);
            if (this._cancellable.is_cancelled() || !this._modeTimer)
                return;

            const changed = status !== this._modeStatus || mode !== this._link.mode;
            if (status !== this._modeStatus) {
                this._modeStatus = status;
                this._missingRelease = null;
                this._missingCheck = status === 'missing' ? {} : null;
                if (this._missingCheck)
                    this._checkModule(this._missingCheck);
                if (status === 'missing')
                    this._menu?.updateSensors(null);
            }
            const current = this._isCurrentRequest(this._latestRequest) ? this._latestRequest : null;
            const queued = current === this._modeRequest ? current : null;
            this._dispatch(this._link.observeMode(mode, this._lastModeRead, {current, queued}));
            if (changed)
                this._updateMode();
        } catch (error) {
            if (!this._cancellable.is_cancelled())
                console.error(`AXB35 Power: ${error.message}`);
        } finally {
            this._modeReading = false;
            this._startModeWrite();
        }
    }

    async _checkModule(check) {
        const release = await Driver.missingModuleRelease(this._cancellable);
        if (!this._cancellable.is_cancelled() && check === this._missingCheck && release) {
            this._missingRelease = release;
            this._menu?.updateMode(null, 'missing', release);
        }
    }

    _syncPowerTimer() {
        const menuOpen = this._indicator?.menu.isOpen ?? false;
        const barWatts = this._indicator && this._settings.get_boolean('show-power');
        const wattsVisible = barWatts || this._powerMode.menuOpen;
        const wanted = menuOpen || (wattsVisible && this._powerInputs.length > 0);

        if (wanted && !this._powerTimer) {
            this._powerTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POWER_SECONDS, () => {
                this._pollPower();
                return GLib.SOURCE_CONTINUE;
            });
            this._pollPower();
        } else if (!wanted && this._powerTimer) {
            GLib.Source.remove(this._powerTimer);
            this._powerTimer = 0;
            this._powerEpoch++;
            this._samples = [];
            this._watts = null;
            this._menu?.updatePower(null, this._samples);
            this._powerMode.updateWatts(null);
        }
        this._osd.setSharedPowerPolling(Boolean(this._powerTimer));
        this._syncIndicatorReading();
    }

    async _pollPower() {
        if (this._powerReading)
            return;
        this._powerReading = true;
        const epoch = this._powerEpoch;
        const visit = this._menuVisit;
        const inputs = this._powerInputs;

        const sample = async () => {
            if (!inputs.length)
                return;
            const watts = await Driver.readWatts(inputs, this._cancellable);
            if (this._cancellable.is_cancelled() || epoch !== this._powerEpoch)
                return;

            this._watts = watts;
            this._samples.push(watts);
            if (this._samples.length > POWER_SAMPLES)
                this._samples.shift();
            this._syncIndicatorReading();
            this._menu?.updatePower(watts, this._samples);
            this._powerMode.updateWatts(watts);
            this._osd.updateWatts(watts);
        };
        const sensors = async () => {
            if (!this._indicator?.menu.isOpen || this._modeStatus === 'missing')
                return;
            const readings = await Driver.readSensors(this._cancellable);
            if (!this._cancellable.is_cancelled() &&
                visit === this._menuVisit && this._modeStatus !== 'missing')
                this._menu?.updateSensors(readings);
        };

        try {
            await Promise.all([sample(), sensors()]);
        } finally {
            this._powerReading = false;
            if (!this._cancellable.is_cancelled() && this._powerTimer && epoch !== this._powerEpoch)
                this._pollPower();
        }
    }

    _dispatch(effects) {
        for (const effect of effects) {
            if (effect.type === 'button') {
                this._modeRequest = this._latestRequest = null;
                this._osd.show(effect.mode);
            } else if (effect.type === 'profile') {
                setActiveProfile(this._proxy, effect.profile, this._cancellable).then(() => {
                    this._link.profileWriteFinished(effect, GLib.get_monotonic_time() + MODE_PERIOD);
                }).catch(() => this._link.profileWriteFailed(effect));
            } else {
                const selection = this._profileSelection;
                const fromTile = !effect.retry && effect.source === 'profile' &&
                    modeForProfile(selection?.profile) === effect.mode &&
                    GLib.get_monotonic_time() - selection.at <= UI_SELECTION_PERIOD;
                if (fromTile)
                    this._profileSelection = null;
                const offerPermission = !effect.retry && (effect.source === 'menu' || fromTile);
                this._modeRequest = this._latestRequest = {...effect, offerPermission};
                this._startModeWrite();
            }
        }
    }

    async _startModeWrite() {
        if (this._cancellable.is_cancelled() || this._modeReading || this._modeWriting || !this._link.mode)
            return;
        const request = this._modeRequest;
        this._modeRequest = null;
        if (!this._isCurrentRequest(request))
            return;
        const effects = this._link.prepareModeWrite(request);
        if (effects !== null) {
            if (request.mode === this._link.mode)
                this._latestRequest = null;
            this._dispatch(effects);
            return;
        }

        this._modeWriting = true;
        let denied = false;
        let written = false;
        let needsReadback = request.retry;
        try {
            const access = await Driver.modeAccess(this._cancellable);
            if (!access.present || !this._isCurrentRequest(request))
                return;
            if (access.writable) {
                await Driver.writeMode(request.mode, this._cancellable);
                written = true;
            } else {
                denied = true;
            }
        } catch (error) {
            denied = Driver.isIoError(error, Gio.IOErrorEnum.PERMISSION_DENIED);
            needsReadback ||= !denied;
        } finally {
            // A failed attempt still needs verification while its request applies.
            if (!this._cancellable.is_cancelled() && this._modeTimer &&
                (written || (needsReadback && this._isCurrentRequest(request)))) {
                this._link.modeWritten(request);
            }
            this._modeWriting = false;
            this._startModeWrite();
        }

        // Keep polling while the modal and authorization prompt are open.
        if (!denied || !request.offerPermission || !this._isCurrentRequest(request) ||
            (request.source === 'profile' && !this._powerMode.available))
            return;

        const granted = await this._permission.ask(this._cancellable);
        if (!this._isCurrentRequest(request))
            return;
        if (granted) {
            this._modeRequest = this._latestRequest = {...request, offerPermission: false};
            this._startModeWrite();
        } else if (request.source === 'profile') {
            // Stock Power Mode picked the profile before the EC permission check.
            this._dispatch(this._link.syncProfileWithMode());
        }
    }

    _isCurrentRequest(request) {
        return request !== null && !this._cancellable.is_cancelled() && this._latestRequest === request &&
            (request.source === 'menu' ||
            (this._link.linked && modeForProfile(this._link.profile) === request.mode));
    }
}
