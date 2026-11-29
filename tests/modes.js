// SPDX-License-Identifier: GPL-2.0-or-later

import {cleanCpuName, getMode, MODES, modeForProfile, padWatts, profileForMode, wattsKey} from '../lib/modes.js';

function equal(actual, expected) {
    if (actual !== expected)
        throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

for (const [id, profile, level, icon] of [
    ['quiet', 'power-saver', 0, 'power-profile-power-saver-symbolic'],
    ['balanced', 'balanced', 1, 'power-profile-balanced-symbolic'],
    ['performance', 'performance', 2, 'power-profile-performance-symbolic'],
]) {
    equal(MODES[level].id, id);
    equal(getMode(id).icon, icon);
    equal(getMode(id).level, level);
    equal(modeForProfile(profile), id);
    equal(profileForMode(id), profile);
    equal(wattsKey(id), `${id}-watts`);
}

equal(getMode('constructor'), null);
equal(modeForProfile('custom'), null);
equal(profileForMode(null), null);
equal(padWatts(1), '\u2007\u20071');
equal(padWatts(13), '\u200713');
equal(padWatts(999), '999');

equal(cleanCpuName('AMD RYZEN AI MAX+ 395 w/ Radeon 8060S'), 'Ryzen AI Max+ 395');
equal(cleanCpuName('Intel(R) Core(TM) i7-13700HX Processor'), 'Core i7-13700HX');
equal(cleanCpuName('  AMD   RYZEN 7   8-Core Processor  '), 'Ryzen 7');
equal(cleanCpuName('AMD Ryzen 7 7840U with Radeon Graphics'), 'Ryzen 7 7840U');
equal(cleanCpuName('(R) ABC (TM) AI  395'), 'Abc AI 395');
equal(cleanCpuName('a'.repeat(28)), 'a'.repeat(28));
equal(cleanCpuName('a'.repeat(29)), null);
equal(cleanCpuName('  '), null);
equal(cleanCpuName('AMD (TM)'), null);

print('modes: passed');
