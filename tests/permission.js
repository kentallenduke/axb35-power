// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';

import {PERMISSION_SCRIPT} from '../lib/permission.js';

const testFile = Gio.File.new_for_uri(import.meta.url);
const helper = testFile.get_parent().get_parent().resolve_relative_path('helper/axb35-power-permission');
const [, contents] = helper.load_contents(null);
const embedded = new TextEncoder().encode(PERMISSION_SCRIPT);
if (contents.length !== embedded.length || contents.some((byte, index) => byte !== embedded[index]))
    throw new Error('The embedded permission script differs from helper/axb35-power-permission');

print('permission: passed');
