// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {MessageDialogContent} from 'resource:///org/gnome/shell/ui/dialog.js';
import {ModalDialog} from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {adminGroup, changePermission, MANUAL_COMMAND, MANUAL_RULE} from './permission.js';

// A session can take the extension through several enable/disable cycles.
let prompted = false;

export class PermissionDialog {
    constructor(gettext) {
        this._gettext = gettext;
        this._dialog = null;
    }

    disable() {
        if (this._dialog) {
            this._dialog.popModal();
            this._dialog.destroy();
        }
    }

    async ask(cancellable) {
        if (prompted || cancellable.is_cancelled())
            return false;

        const _ = this._gettext;
        const dialog = new ModalDialog({shouldFadeOut: false});
        this._dialog = dialog;
        const content = new MessageDialogContent({
            title: _('Let your account change the power limit?'),
            description: _("The limit lives in the PC's embedded controller, and only an administrator can change it. Allow this once, and Quiet, Balanced and Performance switch without a password from then on."),
        });
        dialog.contentLayout.add_child(new St.Icon({
            icon_name: 'changes-prevent-symbolic',
            style_class: 'axb35-power-permission-icon',
            x_align: Clutter.ActorAlign.START,
        }));
        dialog.contentLayout.add_child(content);
        const accepted = await new Promise(resolve => {
            let allow = false;
            let checkingGroup = false;
            dialog.connect('destroy', () => {
                this._dialog = null;
                resolve(allow);
            });
            const close = {
                label: _('Not now'), action: () => dialog.close(), key: Clutter.KEY_Escape,
            };
            dialog.setButtons([close, {
                label: _('Allow…'),
                default: true,
                action: async () => {
                    if (checkingGroup)
                        return;
                    checkingGroup = true;
                    let group;
                    try {
                        group = await adminGroup(cancellable);
                    } catch {
                        group = null;
                    }
                    if (this._dialog !== dialog || cancellable.is_cancelled())
                        return;

                    if (!group) {
                        content.description = _('Automatic setup needs a wheel, sudo or admin group membership. See the README for manual setup.') +
                            '\n\n' + MANUAL_COMMAND;
                        const rule = new St.Label({
                            text: MANUAL_RULE,
                            style_class: 'message-dialog-description',
                        });
                        const text = rule.clutter_text;
                        text.reactive = true;
                        text.selectable = true;
                        text.line_wrap = true;
                        text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
                        text.ellipsize = Pango.EllipsizeMode.NONE;
                        content.add_child(rule);
                        dialog.setButtons([{...close, label: _('Close'), default: true}]);
                        return;
                    }

                    allow = group;
                    dialog.close();
                },
            }]);
            if (dialog.open())
                prompted = true;
            else
                dialog.destroy();
        });
        if (!accepted || cancellable.is_cancelled())
            return false;

        try {
            return await changePermission('install', cancellable, accepted);
        } catch {
            return false;
        }
    }
}
