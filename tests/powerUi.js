// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {isIoError} from '../lib/driver.js';
import {ModeLink} from '../lib/link.js';
import {getMode, modeForProfile, wattsKey} from '../lib/modes.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function nextIdle() {
    return new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

// The normal GJS test runner has no Shell stage or resource modules.
function loadFeature(file, className, bindings) {
    const sourceFile = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
        .resolve_relative_path(`lib/${file}`);
    const source = new TextDecoder().decode(sourceFile.load_contents(null)[1])
        .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
    return new Function(...Object.keys(bindings), `${source}\nreturn ${className};`)(
        ...Object.values(bindings));
}

function gettext(text) {
    if (!text.includes('%'))
        return text;
    return {
        format: (...args) => text.replace(/%[ds]/g, token => {
            const value = args.shift();
            return token === '%d' ? Number.parseInt(value, 10) : value;
        }),
    };
}

class Actor {
    constructor(props) {
        Object.assign(this, {visible: true, opacity: 255, children: []}, props);
    }

    add_child(child) {
        this.children.push(child);
        child.parent = this;
    }

    insert_child_below(child, sibling) {
        this.children.splice(this.children.indexOf(sibling), 0, child);
    }

    insert_child_above(child, sibling) {
        this.children.splice(this.children.indexOf(sibling) + 1, 0, child);
    }

    remove_child(child) {
        this.children.splice(this.children.indexOf(child), 1);
    }

    add_style_class_name(name) {
        this.style_class = `${this.style_class ?? ''} ${name}`.trim();
    }

    remove_style_class_name(name) {
        this.style_class = this.style_class?.split(' ').filter(part => part !== name).join(' ');
    }

    add_accessible_state() {}

    get_preferred_width() { return [0, 0]; }
}

class Label extends Actor {
    clutter_text = {set_line_wrap() {}, set_line_wrap_mode() {}, set_ellipsize() {}};

    get_preferred_width() {
        const width = this.width >= 0 ? this.width : this.text.length * (this.characterWidth ?? 12);
        return [0, width];
    }
}

function hasClass(actor, name) {
    return actor.style_class?.split(' ').includes(name) ?? false;
}

const Atk = {Role: {NOTIFICATION: 1}, StateType: {HORIZONTAL: 1, VERTICAL: 2}};
const Clutter = {
    ActorAlign: {START: 1, CENTER: 2, END: 3},
    Orientation: {HORIZONTAL: 0, VERTICAL: 1},
    OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1},
    AnimationMode: {EASE_OUT_QUAD: 1},
    BinLayout: class {},
};
const {START, CENTER, END} = Clutter.ActorAlign;
const limits = {'quiet-watts': 55, 'balanced-watts': 85, 'performance-watts': 120};
let linked = true;
const settings = {
    get_boolean: key => key === 'button-osd' || linked,
    get_int: key => limits[key],
};
const buttonIcon = {};

{
    const properties = new Map();
    const node = {
        lookup_double(name, inherit) {
            assert(!inherit, 'placement must read the container only');
            return [properties.has(name), properties.get(name) ?? 0];
        },
    };
    class Widget extends Actor {
        add_constraint() {}
        get_theme_node() { return node; }
        get_parent() { return this.parent; }
        show() { this.visible = true; }
        hide() { this.visible = false; }
        destroy() { this.parent.remove_child(this); }
    }
    class BoxLayout extends Widget {
        queue_relayout() {}
        get_preferred_width(forHeight) { return this.vfunc_get_preferred_width(forHeight); }
        vfunc_get_preferred_width(forHeight) {
            const widths = this.children.map(child => child.get_preferred_width(forHeight)[1]);
            const width = this.orientation === Clutter.Orientation.VERTICAL
                ? Math.max(0, ...widths) : widths.reduce((sum, childWidth) => sum + childWidth, 0);
            return [0, width];
        }
        remove_transition() {}
        ease({opacity}) { this.opacity = opacity; }
    }
    const layoutManager = {monitors: [{index: 0, inFullscreen: false}], uiGroup: new Actor(),
        disconnectObject() {}};
    layoutManager.uiGroup.set_child_above_sibling = () => {};
    const ButtonOsd = loadFeature('osd.js', 'ButtonOsd', {
        Atk, Clutter, GLib, getMode, wattsKey,
        GObject: {registerClass: cls => cls},
        St: {Widget, BoxLayout, Label, Icon: Actor},
        Layout: {MonitorConstraint: class {}},
        Main: {layoutManager},
        global: {display: {disconnectObject() {}},
            compositor: {disable_unredirect() {}, enable_unredirect() {}}},
    });
    const osd = new ButtonOsd(settings, gettext, buttonIcon);
    osd.setSharedPowerPolling(true);
    osd.show('quiet');
    const [card] = layoutManager.uiGroup.children[0].children;
    const [icon, column, button] = card.children;
    const [title, subtitle] = column.children;
    assert(card.x_align === CENTER && card.y_align === END, 'missing properties use bottom center');
    assert(title.text === 'Power Saver' && subtitle.text === '55 W limit', 'linked title and limit alone');
    assert(card.accessible_name === 'Power Mode: Power Saver, up to 55 W', 'accessible state');
    assert(button.gicon === buttonIcon && hasClass(button, 'axb35-power-osd-button'), 'button glyph');
    const reservedWidth = card.get_preferred_width(-1)[1];
    osd.updateWatts(9);
    assert(subtitle.text === '55 W limit · APU 9 W now', 'OSD draw shows the plain reading');
    const widthAtNineWatts = card.get_preferred_width(-1)[1];
    osd.updateWatts(120);
    assert(subtitle.text === '55 W limit · APU 120 W now' &&
        card.get_preferred_width(-1)[1] === widthAtNineWatts && widthAtNineWatts === reservedWidth,
        'the subtitle width is reserved from the start and holds from 9 W to 120 W');

    const x = '-axb35-osd-x-align';
    const y = '-axb35-osd-y-align';
    title.characterWidth = 40;
    for (const [value, alignment] of [[0, START], [0.5, CENTER], [1, END], [0.8, END]]) {
        properties.set(x, value);
        properties.set(y, value);
        osd.show('performance');
        assert(card.x_align === alignment && card.y_align === alignment, `placement for ${value}`);
    }
    properties.set(x, 1);
    properties.set(y, 0);
    osd.show('performance');
    assert(card.x_align === END && card.y_align === START, 'the axes can be set independently');
    assert(title.text === 'Performance' && icon.icon_name === getMode('performance').icon,
        'later button press updates the same actors');
    const widthWithWideTitle = card.get_preferred_width(-1)[1];
    assert(widthWithWideTitle > reservedWidth, 'a wide mode title can grow the pill');
    osd.updateWatts(null);
    assert(subtitle.text === '120 W limit', 'OSD can go back to reporting the limit alone');
    title.characterWidth = 12;
    osd.show('quiet');
    assert(card.get_preferred_width(-1)[1] === widthWithWideTitle, 'pill holds its width while visible');
    osd.hide();
    linked = false;
    osd.show('quiet');
    assert(title.text === 'Quiet' && card.get_preferred_width(-1)[1] === reservedWidth,
        'the next display uses its own width and the unlinked title');
    osd.disable();
}

{
    class MenuItem extends Actor {
        constructor(text, props) {
            super(props);
            this.label = new Label({text});
            this.add_child(this.label);
        }

        connect() {}
    }
    const stSettings = {high_contrast: true, connectObject() {}, disconnectObject() {}};
    class HeaderSubtitle extends Label {
        set(props) {
            assert(!this.destroyed, 'do not update a destroyed subtitle');
            Object.assign(this, props);
        }

        connectObject(signal, callback) {
            assert(signal === 'destroy', 'track subtitle lifetime');
            this.onDestroy = callback;
        }

        disconnectObject() {
            assert(!this.destroyed, 'do not disconnect from a destroyed subtitle');
            this.onDestroy = null;
        }

        destroy() {
            this.destroyed = true;
            this.onDestroy?.();
        }
    }
    const headerSubtitle = new HeaderSubtitle({text: '', visible: false});
    const menu = {
        box: new Actor(),
        isOpen: false,
        _header: new Actor({visible: false}),
        _headerSubtitle: headerSubtitle,
        connectObject(destroy, onDestroy, openChanged, onOpenChanged) {
            assert(destroy === 'destroy' && openChanged === 'open-state-changed',
                'track menu lifetime and open state');
            this.onDestroy = onDestroy;
            this.openChanged = onOpenChanged;
        },
        disconnectObject() { this.onDestroy = this.openChanged = null; },
        setOpen(open) {
            this.isOpen = open;
            this.openChanged?.(this, open);
        },
        setHeader() {
            throw new Error('live draw must preserve the stock header visibility');
        },
    };
    const profileSection = {
        box: new Actor(),
        removeAll() { this.box.children = []; },
        addMenuItem(item) { this.box.add_child(item); },
    };
    const stockToggle = {
        menu, visible: true, _profileSection: profileSection,
        _profileItems: new Map(), _proxy: {Profiles: ['balanced']},
        connectObject() {}, disconnectObject() {},
        _sync() { this.subtitle = 'Balanced'; },
        _syncProfiles() {
            this._profileSection.removeAll();
            this._profileItems.clear();
            const item = new MenuItem('Balanced');
            this._profileItems.set('balanced', item);
            this._profileSection.addMenuItem(item);
        },
    };
    const toggle = Object.create(stockToggle);
    const Main = {
        extensionManager: {lookup() {}, connectObject() {}, disconnectObject() {}},
        panel: {statusArea: {quickSettings: {_powerProfiles: {_powerProfilesToggle: toggle}}}},
    };
    const PowerMode = loadFeature('powerMode.js', 'PowerMode', {
        Atk, Clutter, GLib, Main, getMode, modeForProfile, wattsKey,
        ExtensionState: {ACTIVATING: 1, ACTIVE: 2, DEACTIVATING: 3},
        Pango: {WrapMode: {WORD_CHAR: 1}, EllipsizeMode: {NONE: 0}},
        St: {BoxLayout: Actor, Label, Icon: Actor, Settings: {get: () => stSettings}},
        PopupMenu: {PopupMenuItem: MenuItem},
    });
    const Controller = loadFeature('controller.js', 'Controller', {
        GLib, Driver: {readWatts: async () => 0}, POWER_SAMPLES: 60,
    });
    const controller = new Controller();
    controller._settings = {get_boolean: () => false};
    controller._powerInputs = [{}];
    controller._cancellable = new Gio.Cancellable();
    controller._osd = {setSharedPowerPolling() {}, updateWatts() {}};
    const feature = new PowerMode(settings, gettext, buttonIcon, () => {}, () => {},
        () => controller._syncPowerTimer());
    controller._powerMode = feature;
    feature.enable();
    feature.update('balanced', true, false);
    const [item, hint] = profileSection.box.children;
    const [stack, watts] = item.children;
    assert(hasClass(menu.box, 'axb35-power-qs-menu'), 'details box is styled while decorated');
    assert(stack.children[0] === item.label && watts.text === '85 W' &&
        hasClass(watts, 'axb35-power-qs-watts') && hasClass(watts, 'axb35-power-muted'),
        'profile has trailing watts after the subtitle stack');
    assert(hint.children[0].gicon === buttonIcon && hint.children[1] === hint.label &&
        hasClass(hint.children[0], 'axb35-power-qs-hint-icon'), 'hint icon precedes text');
    limits['balanced-watts'] = 90;
    feature.update('balanced', true, false);
    assert(watts.text === '90 W' && stack.children[1].text === 'Up to 90 W', 'limits update together');
    menu.setOpen(true);
    assert(!headerSubtitle.visible && controller._powerTimer, 'opening starts polling without the top bar');
    await nextIdle();
    assert(headerSubtitle.text === 'APU drawing 0 W now' && headerSubtitle.visible && !menu._header.visible,
        'the idle displays a zero reading with the stock header hidden');
    feature.updateWatts(5);
    const headerIdle = feature._headerIdle;
    feature.updateWatts(8);
    assert(headerIdle && feature._headerIdle === headerIdle && headerSubtitle.text === 'APU drawing 0 W now',
        'readings share a single queued idle');
    await nextIdle();
    assert(headerSubtitle.text === 'APU drawing 8 W now', 'the idle uses the latest reading');
    menu.setOpen(false);
    assert(headerSubtitle.visible && !controller._powerTimer, 'closing stops polling and defers the clear');
    await nextIdle();
    assert(!headerSubtitle.visible && headerSubtitle.text === '', 'the idle clears the closed menu');

    menu.setOpen(true);
    await nextIdle();
    feature.update('balanced', false, false);
    const [restored] = profileSection.box.children;
    assert(profileSection.box.children.length === 1 && restored.children.length === 1 &&
        restored.children[0] === restored.label, 'unlink drops the profile labels and hint');
    assert(headerSubtitle.visible, 'unlink defers the clear');
    await nextIdle();
    assert(!hasClass(menu.box, 'axb35-power-qs-menu') && !headerSubtitle.visible &&
        !controller._powerTimer, 'unlink clears the details class, header and polling demand');
    assert(hasClass(profileSection.box, 'axb35-power-high-contrast'), 'high contrast hook remains');

    feature.update('balanced', true, false);
    toggle._proxy.Profiles = null;
    feature.update(null, true, false);
    assert(!hasClass(menu.box, 'axb35-power-qs-menu') && profileSection.box.children.length === 0,
        'driver or service loss drops the hooks even when Profiles is unavailable');

    toggle._proxy.Profiles = ['balanced'];
    feature.update('balanced', true, false);
    await nextIdle();
    assert(headerSubtitle.visible, 'relink restores the reading');
    feature.updateWatts(13);
    const pendingIdle = feature._headerIdle;
    feature.disable();
    controller._syncPowerTimer();
    assert(!menu.openChanged && !headerSubtitle.visible && !menu._header.visible &&
        !hasClass(menu.box, 'axb35-power-qs-menu') &&
        profileSection.box.children.length === 1 && profileSection.box.children[0].children.length === 1,
        'disable clears the subtitle synchronously and restores the menu contents');
    assert(pendingIdle && !GLib.MainContext.default().find_source_by_id(pendingIdle),
        'disable removes the pending header idle');

    feature.enable();
    feature.updateWatts(15);
    headerSubtitle.destroy();
    await nextIdle();
    menu.onDestroy();
    feature.update('quiet', true, false);
    assert(!feature.available && !controller._powerTimer && !feature._profileLabels.size,
        'destroying the stock Power Mode menu releases its actors and polling demand');
    feature.disable();
    controller._syncPowerTimer();
}

{
    const disposedUpdates = [];
    let finishRead;
    let startedRead = false;
    let sharedWatts;
    let button;
    let showIndicator = true;
    class Indicator {
        menu = {isOpen: false, connectObject() {}, disconnectObject() {}};

        connectObject(signal, callback, owner) {
            assert(signal === 'destroy' && owner === controller, 'track the indicator lifetime');
            this.onDestroy = callback;
        }

        disconnectObject() { this.onDestroy = null; }
        setLinked() {}

        update() {
            if (this.destroyed)
                disposedUpdates.push('indicator');
        }

        destroy() {
            assert(!this.destroyed, 'destroy the indicator only once');
            this.destroyed = this.menu.destroyed = true;
            this.onDestroy?.(this);
        }
    }
    class PowerMenu {
        constructor(menu) { this.menu = menu; }
        setCpuName() {}
        setPowerModeAvailable() {}
        updateMode() {}

        updatePower() {
            if (this.menu.destroyed)
                disposedUpdates.push('menu');
        }
    }
    const Controller = loadFeature('controller.js', 'Controller', {
        GLib, Indicator, PowerMenu, POWER_SAMPLES: 60,
        Main: {panel: {addToStatusArea(_uuid, indicator) { button = indicator; }}},
        Driver: {
            readMode: async () => ({mode: 'balanced', status: 'ready'}),
            readWatts: () => {
                startedRead = true;
                return new Promise(resolve => { finishRead = resolve; });
            },
        },
    });
    const controller = new Controller({uuid: 'test'});
    controller._settings = {
        get_boolean: key => key === 'show-power' || (key === 'show-indicator' && showIndicator),
    };
    controller._cancellable = new Gio.Cancellable();
    controller._link = new ModeLink();
    controller._powerInputs = [{}];
    controller._osd = {setSharedPowerPolling() {}, updateWatts() {}};
    controller._powerMode = {menuOpen: true, update() {}, updateWatts(watts) { sharedWatts = watts; }};
    controller._syncIndicator();
    assert(button && startedRead && controller._modeTimer && controller._powerTimer,
        'the indicator and its polling are active while the reading is pending');
    const visit = controller._menuVisit;
    const powerTimer = controller._powerTimer;

    button.destroy();
    finishRead(42);
    await nextIdle();

    assert(!disposedUpdates.length, `updated disposed UI: ${disposedUpdates.join(', ')}`);
    assert(!controller._indicator && !controller._menu && controller._menuVisit > visit,
        'external destruction drops the indicator and invalidates pending menu work');
    assert(!controller._modeTimer && controller._powerTimer === powerTimer && sharedWatts === 42,
        'Quick Settings keeps receiving samples after the indicator is destroyed');
    controller._powerMode.menuOpen = false;
    controller._powerInputs = [];
    controller._syncPowerTimer();

    controller._syncIndicator();
    const nextVisit = controller._menuVisit;
    showIndicator = false;
    controller._syncIndicator();
    assert(button.destroyed && !button.onDestroy && controller._menuVisit === nextVisit + 1,
        'controller removal disconnects the destroy handler before destroying the button');
}

{
    const writes = [];
    const profileWrites = [];
    const Controller = loadFeature('controller.js', 'Controller', {
        Gio, GLib, modeForProfile,
        Driver: {
            isIoError,
            modeAccess: async () => ({present: true, writable: true}),
            readMode: async () => ({mode: 'balanced', status: 'ready'}),
            writeMode: async mode => {
                writes.push(mode);
                throw new Gio.IOErrorEnum({code: Gio.IOErrorEnum.FAILED, message: 'Short write to power_mode'});
            },
        },
        setActiveProfile: async (_proxy, profile) => profileWrites.push(profile),
    });
    const controller = new Controller();
    controller._cancellable = new Gio.Cancellable();
    controller._link = new ModeLink();
    controller._modeTimer = 1;
    controller._modeStatus = 'ready';
    controller._link.observeMode('balanced', 0);
    controller._link.observeProfile('balanced');
    controller._link.setLinked(true);

    controller._dispatch(controller._link.observeProfile('performance'));
    await nextIdle();
    assert(writes.join() === 'performance' && !profileWrites.length, 'attempt the selected mode');
    await controller._pollMode();
    await nextIdle();
    assert(writes.join() === 'performance,performance' && !profileWrites.length, 'retry after a mismatched readback');
    await controller._pollMode();
    await controller._pollMode();
    assert(writes.join() === 'performance,performance' && profileWrites.join() === 'balanced',
        'two failed writes restore the linked profile to the confirmed EC mode');
}

print('power UI tests passed');
