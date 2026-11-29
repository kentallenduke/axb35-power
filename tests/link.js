// SPDX-License-Identifier: GPL-2.0-or-later

import {ModeLink} from '../lib/link.js';

const button = mode => ({type: 'button', mode});
const profile = value => ({type: 'profile', profile: value});
const write = (mode, source = 'profile') => ({type: 'mode', mode, source});
const retry = (mode, source = 'profile') => ({...write(mode, source), retry: true});

function equal(actual, expected) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// Profile arrives before the driver. The first EC read wins, without an OSD.
const link = new ModeLink();
equal(link.observeProfile('balanced'), []);
equal(link.setLinked(true), []);
equal(link.observeMode('quiet', 1), [profile('power-saver')]);
equal(link.observeProfile('power-saver'), []);

// A tile or hold changes ActiveProfile and its EC write isn't a button press.
equal(link.observeProfile('performance'), [write('performance')]);
equal(link.canWriteMode('performance'), true);
link.modeWritten('performance', 'profile', 2);
equal(link.canWriteMode('performance'), false);
equal(link.observeMode('performance', 3), []);
equal(link.observeProfile('performance'), []);
equal(link.observeMode('performance', 6), []);

// A menu selection is linked only after the EC confirms it.
equal(link.selectMode('balanced'), [write('balanced', 'menu')]);
link.modeWritten('balanced', 'menu', 7);
equal(link.observeMode('balanced', 9), [profile('balanced')]);
equal(link.observeProfile('balanced'), []);

// Physical changes show the OSD and drive the profile with no echo.
equal(link.observeMode('quiet', 12), [button('quiet'), profile('power-saver')]);
equal(link.observeProfile('power-saver'), []);
equal(link.observeProfile('custom'), []);
equal(link.observeMode('quiet', 15), []);
equal(link.observeProfile('power-saver'), [write('quiet')]);
equal(link.canWriteMode('quiet'), false);

// An acknowledged menu write that doesn't stick is retried once.
link.modeWritten('performance', 'menu', 16);
equal(link.observeMode('quiet', 18), [retry('performance', 'menu')]);
equal(link.canWriteMode('performance'), true);
link.modeWritten('performance', 'menu', 19, true);
equal(link.observeMode('performance', 21), [profile('performance')]);
equal(link.observeProfile('performance'), []);

// A failed read leaves a pending write in place and preserves front-button
// detection. After a second mismatch, the EC wins with no profile echo.
equal(link.observeProfile('balanced'), [write('balanced')]);
link.modeWritten('balanced', 'profile', 22);
equal(link.observeMode(null, 24), []);
equal(link.observeMode('quiet', 27), [retry('balanced'), button('quiet')]);
link.modeWritten('balanced', 'profile', 28, true);
equal(link.observeMode('quiet', 30), [profile('power-saver')]);
equal(link.observeProfile('power-saver'), []);
equal(link.observeMode('quiet', 33), []);

// Unlinked changes remain independent, and Q1 can join after the first EC read.
equal(link.setLinked(false), []);
equal(link.observeProfile('balanced'), []);
link.modeWritten('balanced', 'menu', 34);
equal(link.observeMode('quiet', 36), [retry('balanced', 'menu')]);
link.modeWritten('balanced', 'menu', 37, true);
equal(link.observeMode('quiet', 39), []);
equal(link.observeMode('performance', 42), [button('performance')]);
equal(link.setLinked(true), [profile('performance')]);
equal(link.observeProfile('performance'), []);

// Only the first valid read skips the OSD. Recovery compares against the
// last valid mode, including after multiple read failures.
const recovery = new ModeLink();
recovery.observeProfile('balanced');
recovery.setLinked(true);
equal(recovery.observeMode(null, 1), []);
equal(recovery.observeMode('quiet', 3), [profile('power-saver')]);
equal(recovery.observeProfile('power-saver'), []);
equal(recovery.observeMode(null, 6), []);
equal(recovery.mode, null);
equal(recovery.observeProfile('performance'), []);
equal(recovery.observeMode('quiet', 9), [profile('power-saver')]);
equal(recovery.observeProfile('power-saver'), []);
equal(recovery.observeMode(null, 12), []);
equal(recovery.observeMode(null, 15), []);
equal(recovery.observeMode('balanced', 18), [button('balanced'), profile('balanced')]);
equal(recovery.observeProfile('balanced'), []);
equal(recovery.observeMode('balanced', 21), []);

// A profile write can finish while a newer profile choice is still queued.
const overlap = new ModeLink();
overlap.observeProfile('power-saver');
overlap.observeMode('quiet', 1);
overlap.setLinked(true);
overlap.observeProfile('performance');
overlap.modeWritten('performance', 'profile', 2);
equal(overlap.observeProfile('balanced'), [write('balanced')]);
equal(overlap.observeMode('performance', 3), [write('balanced')]);
overlap.modeWritten('balanced', 'profile', 4);
equal(overlap.observeMode('balanced', 6), []);

// A denied Quick Settings write can restore the profile without echoing back.
equal(overlap.observeProfile('power-saver'), [write('quiet')]);
equal(overlap.syncProfileWithMode(), [profile('balanced')]);
equal(overlap.observeProfile('balanced'), []);
equal(overlap.observeMode('balanced', 9), []);

print('link: passed');
