// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {cleanCpuName, getMode} from './modes.js';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.File.prototype, 'open_readwrite_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async');
Gio._promisify(Gio.OutputStream.prototype, 'write_bytes_async');
Gio._promisify(Gio.IOStream.prototype, 'close_async');

const EC_ROOT = '/sys/class/ec_su_axb35';
const modeFile = Gio.File.new_for_path(`${EC_ROOT}/apu/power_mode`);
const priority = GLib.PRIORITY_DEFAULT;
const decoder = new TextDecoder();

export const DRIVER_URL = 'https://github.com/cmetz/ec-su_axb35-linux';

function readText(file, cancellable) {
    return file.load_contents_async(cancellable).then(([bytes]) => decoder.decode(bytes).trim());
}

function readPath(path, cancellable) {
    return readText(Gio.File.new_for_path(path), cancellable);
}

export async function readCpuName(cancellable) {
    try {
        const info = await readPath('/proc/cpuinfo', cancellable);
        const model = info.match(/^[ \t]*model name[ \t]*:[ \t]*(.*)$/m);
        return model ? cleanCpuName(model[1]) : null;
    } catch {
        return null;
    }
}

export function isIoError(error, code) {
    return error.matches?.(Gio.IOErrorEnum, code) ?? false;
}

export async function readMode(cancellable) {
    try {
        const mode = await readText(modeFile, cancellable);
        return getMode(mode) ? {mode, status: 'ready'} : {mode: null, status: 'error'};
    } catch (error) {
        if (isIoError(error, Gio.IOErrorEnum.CANCELLED))
            throw error;

        const missing = isIoError(error, Gio.IOErrorEnum.NOT_FOUND);
        return {mode: null, status: missing ? 'missing' : 'error'};
    }
}

export async function modeAccess(cancellable) {
    try {
        const info = await modeFile.query_info_async(
            'access::can-write', Gio.FileQueryInfoFlags.NONE, priority, cancellable);
        return {present: true, writable: info.get_attribute_boolean('access::can-write')};
    } catch (error) {
        if (isIoError(error, Gio.IOErrorEnum.NOT_FOUND))
            return {present: false, writable: false};
        throw error;
    }
}

export async function writeMode(mode, cancellable, file = modeFile) {
    if (!getMode(mode))
        throw new RangeError(`Unknown EC mode: ${mode}`);

    // Opening the existing node avoids truncating it or doing a file replacement.
    const stream = await file.open_readwrite_async(priority, cancellable);
    try {
        // Use owned bytes and submit the complete mode to sysfs in one write.
        const bytes = new GLib.Bytes(new TextEncoder().encode(`${mode}\n`));
        const written = await stream.get_output_stream().write_bytes_async(bytes, priority, cancellable);
        if (written < bytes.get_size()) {
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.FAILED,
                message: 'Short write to power_mode',
            });
        }
    } finally {
        await stream.close_async(priority, null);
    }
}

export async function missingModuleRelease(cancellable) {
    try {
        const release = await readPath('/proc/sys/kernel/osrelease', cancellable);
        const deps = await readPath(`/lib/modules/${release}/modules.dep`, cancellable);
        return /(?:^|\/)ec_su_axb35\.ko[^/:\s]*:/m.test(deps) ? null : release;
    } catch {
        return null;
    }
}

async function readNumber(file, cancellable) {
    const text = await readText(file, cancellable);
    const number = Number(text);
    return /^\d+$/.test(text) && Number.isSafeInteger(number) ? number : null;
}

export async function findPowerInputs(cancellable) {
    const dir = Gio.File.new_for_path('/sys/class/hwmon');
    try {
        const enumerator = await dir.enumerate_children_async(
            'standard::name', Gio.FileQueryInfoFlags.NONE, priority, cancellable);
        try {
            let batch;
            while ((batch = await enumerator.next_files_async(16, priority, cancellable)).length) {
                for (const info of batch) {
                    const entry = dir.get_child(info.get_name());
                    try {
                        if (await readText(entry.get_child('name'), cancellable) !== 'amdgpu')
                            continue;
                    } catch {
                        continue;
                    }

                    const inputs = [];
                    for (const attr of ['power1_average', 'power1_input']) {
                        const file = entry.get_child(attr);
                        try {
                            await file.query_info_async(
                                'standard::type', Gio.FileQueryInfoFlags.NONE, priority, cancellable);
                            inputs.push(file);
                        } catch {
                            if (cancellable.is_cancelled())
                                return [];
                        }
                    }
                    if (inputs.length)
                        return inputs;
                }
            }
        } finally {
            await enumerator.close_async(priority, null);
        }
    } catch {
        // Wattage is optional on systems without an amdgpu power input.
    }
    return [];
}

export async function readWatts(inputs, cancellable) {
    for (const file of inputs) {
        try {
            const number = await readNumber(file, cancellable);
            if (number !== null)
                return Math.round(number / 1_000_000);
        } catch {
            if (cancellable.is_cancelled())
                break;
        }
    }
    return null;
}

export async function readSensors(cancellable) {
    const [temperature, ...fans] = await Promise.all(
        ['temp1/temp', 'fan1/rpm', 'fan2/rpm', 'fan3/rpm'].map(async path => {
            try {
                return await readNumber(Gio.File.new_for_path(`${EC_ROOT}/${path}`), cancellable);
            } catch {
                return null;
            }
        }));
    const readings = fans.filter(fan => fan !== null);
    return {temperature, rpm: readings.length ? Math.max(...readings) : null};
}
