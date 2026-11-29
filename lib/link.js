// SPDX-License-Identifier: GPL-2.0-or-later

import {getMode, modeForProfile, profileForMode} from './modes.js';

export class ModeLink {
    constructor() {
        this.mode = null;
        this.profile = null;
        this.linked = false;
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

        // Offer the latest intent even when it matches the last read. It can
        // supersede a different request queued while a sysfs operation runs.
        return [{type: 'mode', mode, source: 'profile'}];
    }

    selectMode(mode) {
        return this.mode && getMode(mode) ? [{type: 'mode', mode, source: 'menu'}] : [];
    }

    canWriteMode(mode) {
        return this.mode !== null && mode !== (this._modeWrite?.mode ?? this.mode);
    }

    modeWritten(mode, source, at) {
        this._modeWrite = {mode, source, at};
    }

    observeMode(mode, at) {
        // A completed D-Bus call can be followed by a property notification.
        // If it never arrives, stop treating that value as our own.
        this._profileWrites = this._profileWrites.filter(pending =>
            pending.expiresAt === null || pending.expiresAt > at);
        const previous = this.mode;
        const pending = this._modeWrite?.at <= at ? this._modeWrite : null;
        if (pending || !mode)
            this._modeWrite = null;

        this.mode = mode;
        if (!mode)
            return [];
        if (!previous)
            return this.syncProfileWithMode();

        if (pending?.mode === mode) {
            if (pending.source === 'menu')
                return this.syncProfileWithMode();
            const requested = modeForProfile(this.profile);
            if (this.linked && requested && requested !== mode)
                return [{type: 'mode', mode: requested, source: 'profile'}];
            return [];
        }
        if (mode === previous)
            return [];

        return [{type: 'button', mode}, ...this.syncProfileWithMode()];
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
