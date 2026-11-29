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
const [performance] = link.observeProfile('performance');
equal(performance, write('performance'));
equal(link.prepareModeWrite(performance), null);
link.modeWritten(performance);
equal(link.prepareModeWrite(performance), []);
equal(link.observeMode('performance', 3, {current: performance}), []);
equal(link.observeProfile('performance'), []);
equal(link.observeMode('performance', 6), []);

// A menu selection is linked only after the EC confirms it.
const [menuBalanced] = link.selectMode('balanced');
equal(menuBalanced, write('balanced', 'menu'));
link.modeWritten(menuBalanced);
equal(link.observeMode('balanced', 9, {current: menuBalanced}), [profile('balanced')]);
equal(link.observeProfile('balanced'), []);

// Physical changes show the OSD and drive the profile with no echo.
equal(link.observeMode('quiet', 12), [button('quiet'), profile('power-saver')]);
equal(link.observeProfile('power-saver'), []);
equal(link.observeProfile('custom'), []);
equal(link.observeMode('quiet', 15), []);
const [saver] = link.observeProfile('power-saver');
equal(saver, write('quiet'));
equal(link.prepareModeWrite(saver), []);

// An acknowledged menu write that doesn't stick is retried once.
const [menuPerformance] = link.selectMode('performance');
link.modeWritten(menuPerformance);
const [menuRetry] = link.observeMode('quiet', 18, {current: menuPerformance});
equal(menuRetry, retry('performance', 'menu'));
equal(link.prepareModeWrite(menuRetry), null);
link.modeWritten(menuRetry);
equal(link.observeMode('performance', 21, {current: menuRetry}), [profile('performance')]);
equal(link.observeProfile('performance'), []);

// A failed read leaves the write pending. After a second mismatch, the EC wins.
const [balanced] = link.observeProfile('balanced');
equal(balanced, write('balanced'));
link.modeWritten(balanced);
equal(link.observeMode(null, 24, {current: balanced}), []);
const [balancedRetry] = link.observeMode('performance', 27, {current: balanced});
equal(balancedRetry, retry('balanced'));
link.modeWritten(balancedRetry);
equal(link.observeMode('performance', 30, {current: balancedRetry}), [profile('performance')]);
equal(link.observeProfile('performance'), []);
equal(link.observeMode('performance', 33), []);

// Unlinked changes remain independent, and Q1 can join after the first EC read.
equal(link.setLinked(false), []);
equal(link.observeProfile('balanced'), []);
link.modeWritten(menuBalanced);
const [unlinkedRetry] = link.observeMode('performance', 36, {current: menuBalanced});
equal(unlinkedRetry, retry('balanced', 'menu'));
link.modeWritten(unlinkedRetry);
equal(link.observeMode('performance', 39, {current: unlinkedRetry}), []);
equal(link.observeMode('quiet', 42), [button('quiet')]);
equal(link.setLinked(true), [profile('power-saver')]);
equal(link.observeProfile('power-saver'), []);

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

// A readback of the old write doesn't interfere with a newer profile choice.
const overlap = new ModeLink();
overlap.observeProfile('power-saver');
overlap.observeMode('quiet', 1);
overlap.setLinked(true);
const [oldChoice] = overlap.observeProfile('performance');
overlap.modeWritten(oldChoice);
const [newChoice] = overlap.observeProfile('balanced');
equal(newChoice, write('balanced'));
equal(overlap.observeMode('performance', 3, {current: newChoice, queued: newChoice}), []);
equal(overlap.prepareModeWrite(newChoice), null);
overlap.modeWritten(newChoice);
equal(overlap.observeMode('balanced', 6, {current: newChoice}), []);

// A denied Quick Settings write can restore the profile without echoing back.
equal(overlap.observeProfile('power-saver'), [write('quiet')]);
equal(overlap.syncProfileWithMode(), [profile('balanced')]);
equal(overlap.observeProfile('balanced'), []);
equal(overlap.observeMode('balanced', 9), []);

// A failed Performance write must not undo a front-button press to Balanced.
const frontButton = new ModeLink();
frontButton.observeMode('quiet', 1);
frontButton.observeProfile('power-saver');
frontButton.setLinked(true);
const [beforeButton] = frontButton.observeProfile('performance');
frontButton.modeWritten(beforeButton);
equal(frontButton.observeMode(null, 3, {current: beforeButton}), []);
equal(frontButton.observeMode('balanced', 6, {current: beforeButton}),
    [button('balanced'), profile('balanced')]);
equal(frontButton.observeProfile('balanced'), []);
equal(frontButton.observeMode('balanced', 9, {current: beforeButton}), []);

// Quiet, selected during readback of a failed Performance write, needs only profile sync.
const superseded = new ModeLink();
superseded.observeMode('quiet', 1);
superseded.observeProfile('power-saver');
superseded.setLinked(true);
const [failedWrite] = superseded.observeProfile('performance');
superseded.modeWritten(failedWrite);
const [keepQuiet] = superseded.selectMode('quiet');
equal(superseded.observeMode('quiet', 3, {current: keepQuiet, queued: keepQuiet}), []);
equal(superseded.prepareModeWrite(keepQuiet), [profile('power-saver')]);
equal(superseded.observeProfile('power-saver'), []);
equal(superseded.observeMode('quiet', 6), []);

print('link: passed');
