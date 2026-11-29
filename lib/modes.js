// SPDX-License-Identifier: GPL-2.0-or-later

export const MODES = Object.freeze([
    Object.freeze({
        id: 'quiet', name: 'Quiet', profile: 'power-saver', level: 0,
        icon: 'power-profile-power-saver-symbolic',
    }),
    Object.freeze({
        id: 'balanced', name: 'Balanced', profile: 'balanced', level: 1,
        icon: 'power-profile-balanced-symbolic',
    }),
    Object.freeze({
        id: 'performance', name: 'Performance', profile: 'performance', level: 2,
        icon: 'power-profile-performance-symbolic',
    }),
]);

export const UNKNOWN_ICON = 'dialog-question-symbolic';

export function getMode(id) {
    return MODES.find(mode => mode.id === id) ?? null;
}

export function modeForProfile(profile) {
    return MODES.find(mode => mode.profile === profile)?.id ?? null;
}

export function profileForMode(mode) {
    return getMode(mode)?.profile ?? null;
}

export function wattsKey(mode) {
    return `${mode}-watts`;
}

export function padWatts(watts) {
    return String(watts).padStart(3, '\u2007');
}
