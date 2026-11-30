// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {getMode, modeForProfile, padWatts, wattsKey} from '../lib/modes.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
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
}

class Label extends Actor {
    clutter_text = {set_line_wrap() {}, set_line_wrap_mode() {}, set_ellipsize() {}};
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
        vfunc_get_preferred_width() { return this.preferredWidth; }
        remove_transition() {}
        ease({opacity}) { this.opacity = opacity; }
    }
    const layoutManager = {monitors: [{index: 0, inFullscreen: false}], uiGroup: new Actor(),
        disconnectObject() {}};
    layoutManager.uiGroup.set_child_above_sibling = () => {};
    const ButtonOsd = loadFeature('osd.js', 'ButtonOsd', {
        Atk, Clutter, GLib, getMode, padWatts, wattsKey,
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
    osd.updateWatts(7);
    assert(subtitle.text === '55 W limit · APU 7 W now', 'OSD draw shows the plain reading');
    card.preferredWidth = [260, 300];
    assert(card.vfunc_get_preferred_width(-1)[1] === 300, 'pill grows to fit the reading');

    const x = '-axb35-osd-x-align';
    const y = '-axb35-osd-y-align';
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
    osd.updateWatts(null);
    assert(subtitle.text === '120 W limit', 'OSD can go back to reporting the limit alone');
    card.preferredWidth = [260, 270];
    assert(card.vfunc_get_preferred_width(-1)[1] === 300, 'pill holds its width while visible');
    osd.hide();
    linked = false;
    osd.show('quiet');
    assert(title.text === 'Quiet' && card.vfunc_get_preferred_width(-1)[1] === 270,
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
    const headerIcon = {};
    const menu = {
        box: new Actor(),
        isOpen: false,
        _headerIcon: {gicon: headerIcon},
        _headerTitle: {text: 'Power Mode'},
        _headerSubtitle: {text: '', visible: false},
        connectObject(signal, callback) {
            assert(signal === 'open-state-changed', 'watch the menu open state');
            this.openChanged = callback;
        },
        disconnectObject() { this.openChanged = null; },
        setOpen(open) {
            this.isOpen = open;
            this.openChanged?.(this, open);
        },
        setHeader(icon, title, subtitle) {
            assert(icon === headerIcon && title === 'Power Mode', 'pass the stock icon and title back');
            this._headerSubtitle = {text: subtitle, visible: Boolean(subtitle)};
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
    assert(!menu._headerSubtitle.visible && controller._powerTimer, 'opening starts polling without the top bar');
    await Promise.resolve();
    assert(menu._headerSubtitle.text === 'APU drawing 0 W now', 'the poll feeds the header, including zero');
    menu.setOpen(false);
    feature.updateWatts(8);
    assert(!menu._headerSubtitle.visible && !controller._powerTimer, 'close clears the header and stops polling');

    menu.setOpen(true);
    feature.update('balanced', false, false);
    const [restored] = profileSection.box.children;
    assert(profileSection.box.children.length === 1 && restored.children.length === 1 &&
        restored.children[0] === restored.label, 'unlink drops the profile labels and hint');
    assert(!hasClass(menu.box, 'axb35-power-qs-menu') && !menu._headerSubtitle.visible &&
        !controller._powerTimer, 'unlink clears the details class, header and polling demand');
    assert(hasClass(profileSection.box, 'axb35-power-high-contrast'), 'high contrast hook remains');

    feature.update('balanced', true, false);
    toggle._proxy.Profiles = null;
    feature.update(null, true, false);
    assert(!hasClass(menu.box, 'axb35-power-qs-menu') && profileSection.box.children.length === 0,
        'driver or service loss drops the hooks even when Profiles is unavailable');

    toggle._proxy.Profiles = ['balanced'];
    feature.update('balanced', true, false);
    feature.updateWatts(13);
    feature.disable();
    controller._syncPowerTimer();
    assert(!menu.openChanged && !menu._headerSubtitle.visible && !hasClass(menu.box, 'axb35-power-qs-menu') &&
        profileSection.box.children.length === 1 && profileSection.box.children[0].children.length === 1,
        'disable disconnects the menu and restores its contents');
}

print('power UI tests passed');
