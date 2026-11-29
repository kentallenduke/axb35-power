// SPDX-License-Identifier: GPL-2.0-or-later

export const MODES = Object.freeze([
    Object.freeze({
        id: 'quiet', name: 'Quiet', subtitle: 'Fans stay low', profile: 'power-saver', level: 0,
        icon: 'power-profile-power-saver-symbolic',
    }),
    Object.freeze({
        id: 'balanced', name: 'Balanced', subtitle: 'Everyday use', profile: 'balanced', level: 1,
        icon: 'power-profile-balanced-symbolic',
    }),
    Object.freeze({
        id: 'performance', name: 'Performance', subtitle: 'Games, local AI, builds',
        profile: 'performance', level: 2,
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

export function cleanCpuName(model) {
    const name = model.replace(/\((?:R|TM)\)/gi, '').trim()
        .replace(/^(?:AMD|Intel)(?:\s+|$)/i, '')
        .split(/\s+(?:w\/\s+|with\s+|processor\b)/i, 1)[0]
        .replace(/\b\d+-core\b/gi, '')
        .replace(/\s+/g, ' ').trim()
        .replace(/\b[A-Z]{3,}\b/g, word => word[0] + word.slice(1).toLowerCase());
    return name && [...name].length <= 28 ? name : null;
}
