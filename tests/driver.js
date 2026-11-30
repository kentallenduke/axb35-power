// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {writeMode} from '../lib/driver.js';

const [file, stream] = Gio.File.new_tmp('axb35-power-mode-XXXXXX');
try {
    stream.close(null);
    const loop = GLib.MainLoop.new(null, false);
    const write = writeMode('quiet', new Gio.Cancellable(), file);
    const quit = () => loop.quit();
    write.then(quit, quit);
    loop.run();
    await write;

    const [, contents] = file.load_contents(null);
    const expected = new TextEncoder().encode('quiet\n');
    if (contents.length !== expected.length || contents.some((byte, index) => byte !== expected[index]))
        throw new Error(`Expected "quiet\\n", got ${JSON.stringify(new TextDecoder().decode(contents))}`);
} finally {
    file.delete(null);
}

print('driver: passed');
