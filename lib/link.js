// SPDX-License-Identifier: GPL-2.0-or-later

import {getMode, modeForProfile, profileForMode} from './modes.js';

export class ModeLink {
    constructor() {
        this.mode = null;
        this.profile = null;
        this.linked = false;
        this._lastMode = null;
        this._modeWrite = null;
        this._profileWrites = [];
    }

    setLinked(linked) {
        if (linked === this.linked)
            return [];

        this.linked = linked;
        this._profileWrites = [];
        return this.syncProfileWithMode();
    }

    observeProfile(profile) {
        if (profile === this.profile)
            return [];

        this.profile = profile;
        const index = this._profileWrites.findIndex(({write}) => write.profile === profile);
        if (index !== -1) {
            this._profileWrites.splice(index, 1);
            return [];
        }

        const mode = modeForProfile(profile);
        if (!this.linked || !this.mode || !mode)
            return [];

        return [{type: 'mode', mode, source: 'profile'}];
    }

    selectMode(mode) {
        return this.mode && getMode(mode) ? [{type: 'mode', mode, source: 'menu'}] : [];
    }

    // Return null when the request needs a sysfs write, or effects if it doesn't.
    prepareModeWrite(request) {
        if (request.mode === this.mode)
            return this.syncProfileWithMode();
        if (request.mode === this._modeWrite?.mode) {
            this._modeWrite = request;
            return [];
        }
        return null;
    }

    modeWritten(request) {
        this._modeWrite = request;
    }

    resetMode() {
        this.mode = null;
        this._lastMode = null;
        this._modeWrite = null;
    }

    observeMode(mode, at, {current = null, queued = null} = {}) {
        // A completed D-Bus call can be followed by a property notification.
        // If it never arrives, stop treating that value as our own.
        this._profileWrites = this._profileWrites.filter(pending =>
            pending.expiresAt === null || pending.expiresAt > at);
        const recovering = this.mode === null;
        this.mode = mode;
        if (!mode)
            return [];

        const previous = this._lastMode;
        this._lastMode = mode;
        const written = this._modeWrite;
        this._modeWrite = null;
        // A superseded write can still explain the readback, but only the
        // current selection can be retried.
        if (previous && mode !== previous && mode !== written?.mode && mode !== queued?.mode)
            return [{type: 'button', mode}, ...this.syncProfileWithMode()];
        if (queued || (written && current && written !== current))
            return [];
        if (written && written === current && mode !== written.mode && !written.retry)
            return [{type: 'mode', mode: written.mode, source: written.source, retry: true}];
        return recovering || written ? this.syncProfileWithMode() : [];
    }

    profileWriteFailed(write) {
        this._profileWrites = this._profileWrites.filter(pending => pending.write !== write);
    }

    profileWriteFinished(write, expiresAt) {
        const pending = this._profileWrites.find(entry => entry.write === write);
        if (pending)
            pending.expiresAt = expiresAt;
    }

    syncProfileWithMode() {
        const profile = profileForMode(this.mode);
        const expected = this._profileWrites.at(-1)?.write.profile ?? this.profile;
        if (!this.linked || !profile || profile === expected)
            return [];

        const write = {type: 'profile', profile};
        this._profileWrites.push({write, expiresAt: null});
        return [write];
    }
}
