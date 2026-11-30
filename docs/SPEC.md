# AXB35 Power: spec

A public GNOME Shell 51 extension for mini PCs built on the Sixunited AXB35-02 board (GMKtec EVO-X2,
Bosgame M5, FEVM FA-EX9, Peladn YO1, NIMO AI MiniPC, Corsair AI Workstation 300). It shows the APU's live
wattage in the top bar, switches the EC power budget (Quiet / Balanced / Performance) from its menu and
from GNOME's Power Mode, and follows the P-MODE button on the front of the PC.

- uuid `axb35-power@kentallenduke.github.io`, name "AXB35 Power", gettext domain = uuid,
  settings schema `org.gnome.shell.extensions.axb35-power`, shell-version `["51"]`,
  session-modes default (`user` only, so it is disabled on the lock screen and nothing polls there).
- License GPL-2.0-or-later (`LICENSE` is the GPL-2 text; SPDX header in every source file).
- **Original code.** Laurent Payot's `axb35-pmode@laurentpayot.github.io` (in
  `~/.local/share/gnome-shell/extensions/`) may be read for reference, but no code is copied from it.
  Everything is written against the driver below.
- Mockups: `docs/mockups.html` (published: https://claude.ai/artifact/AYXSTCd7m9294aUdE5mHX1). Chosen:
  T1, M1, Q1 + Q2, E1, E2, E3, P1. Icons are GNOME's own (see Icons).

## The driver (cmetz/ec-su_axb35-linux, `src/ec_su_axb35.c`)
- `/sys/class/ec_su_axb35/apu/power_mode`: reads `quiet`, `balanced` or `performance` (EC register 0x31 =
  2/0/1). Any other register value makes the read fail with EINVAL. A write accepts exactly those three
  words (`sysfs_streq`, so a trailing newline is fine) and returns EINVAL for anything else. Mode 0644
  root: the user can't write it without the udev rule (see Write access). `ec_write` errors are not
  reported back. The driver never calls `sysfs_notify`, so the mode has to be polled.
- `/sys/class/ec_su_axb35/fan{1,2,3}/rpm` (read only), `/sys/class/ec_su_axb35/temp1/temp` (°C, read only).
  Fan mode/level/curve files exist but are out of scope.
- The `apu` device is created with `device_create()` and `power_mode` is added after it with
  `device_create_file()`, so the udev `add` event can arrive before the file exists.
- Upstream: https://github.com/cmetz/ec-su_axb35-linux (the menu links here when the driver is missing).

## Wattage
The amdgpu hwmon (`/sys/class/hwmon/hwmon*/name` == `amdgpu`; the index changes between boots, so
look it up asynchronously at enable): `power1_average`, else `power1_input`, in microwatts → whole
watts. This is APU package power (CPU + GPU), not wall power. Say "APU" in the UI. The wattage works
without the EC driver.

## Settings (schema keys)
| key | type | default | meaning |
|---|---|---|---|
| `show-indicator` | b | true | top bar icon shown |
| `show-power` | b | true | wattage shown next to the top bar icon |
| `link-power-mode` | b | true | Power Mode and the EC budget move together |
| `button-osd` | b | true | OSD when the front P-MODE button changes the mode |
| `quiet-watts` / `balanced-watts` / `performance-watts` | i (10..250) | 55 / 85 / 120 | the label for each position (the EC stores a position, not watts) |

## Modes and icons
| EC mode | menu name | Power Mode profile | icon (Adwaita, system theme) |
|---|---|---|---|
| quiet | Quiet | power-saver | `power-profile-power-saver-symbolic` (eco leaf) |
| balanced | Balanced | balanced | `power-profile-balanced-symbolic` (balancing scale) |
| performance | Performance | performance | `power-profile-performance-symbolic` (speedometer) |

Unknown or missing mode: `dialog-question-symbolic`. Load icons by name (St.Icon `icon_name`); ship none.

## T1: top bar indicator
`PanelMenu.Button` added with `Main.panel.addToStatusArea(uuid, button, 0, 'right')`. Shown only while
`show-indicator` is on (destroyed or hidden when off: no polling for it then). Content left to right:
a wattage `St.Label` ("13 W", hidden when `show-power` is off or no hwmon was found), then the mode icon
(`style_class: 'system-status-icon'`). The wattage is not padded (a 3-digit figure-space pad left an empty
gap in the pill at single-digit readings); `font-feature-settings: "tnum"` in CSS keeps its width steady
until the digit count changes. Accessible name
"APU power, Balanced, 13 watts".

**Stock Power Mode icon:** GNOME shows its own profile icon in the top bar whenever the profile isn't
Balanced, which would put two identical leaves side by side. While our indicator is shown and
`link-power-mode` is on, hide the stock one (`Main.panel.statusArea.quickSettings._powerProfiles._indicator`,
bound to the toggle's `checked`) while `Main.extensionManager.lookup('andromeda@kent')?.state` is outside
`ACTIVATING`, `ACTIVE` and `DEACTIVATING`. Re-check on `extension-state-changed` and wait until the next
idle to reacquire after Andromeda leaves those states. The `notify::visible` handler hides the icon only
when it is visible. If a sixth re-hide is needed within one second, release ownership for the session and
log once. Restore the binding's value when giving up an owned icon on disable.

## M1: the menu
Opening the menu shows, top to bottom:
1. Header row: a chip icon (`application-x-firmware-symbolic` or similar stock icon), "APU power", and
   a muted subtitle "Package draw".
2. Big reading: "13" (large) + "W", and at the right "limit / 120 W" (the current mode's watts setting).
3. Graph: the last 2 minutes (60 samples, 2 s apart), drawn in an `St.DrawingArea` with Cairo: an area
   fill and a 2 px line in the accent color, a dashed horizontal line at the current limit (the y scale
   is 0 → limit, clamped at the top if the draw goes over), and a caption row "2 min ago · peak N W · now".
   The buffer is kept only while wattage polling runs. When the menu opens with fewer samples, draw what
   there is, right-aligned. Colors come from the area's theme node: `color` for the line and fill,
   `-axb35-limit-color` (`lookup_color`, fallback: foreground at 50%) for the dashed line. Repaint on new
   samples only while the menu is open.
4. Three mode rows: icon, name + small subtitle (Quiet "Fans stay low", Balanced "Everyday use",
   Performance "Games, local AI, builds"), and the watts at the end. The active row is marked (stock:
   `PopupMenu.Ornament.CHECK`). Activating a row sets the mode (see Linking and Write access).
5. A hint row (not reactive): "The P-MODE button on the front changes this too."
6. Separator, then "APU 58 °C · fans 2,331 rpm" (the EC temperature and the fastest fan; hidden if the
   driver is missing). Read these only while the menu is open, at each 2 s wattage tick.
7. "Power Mode settings": opens Quick Settings on the Power Mode details page when the Power Mode toggle
   exists (`Main.panel.statusArea.quickSettings.menu.open()` then open that toggle's menu); hidden otherwise.

E3 (driver missing): mode rows insensitive at 38% opacity, a status block "Power limit unavailable" with
"The ec_su_axb35 driver isn't loaded." or, when `/lib/modules/<release>/modules.dep` has no
`ec_su_axb35.ko*` line, "The ec_su_axb35 driver isn't installed for kernel <release>." (read once on the
transition into the missing state, asynchronously), and a "Driver instructions" item that opens the
upstream URL. The big reading and graph keep working. If the EC answers with a read error that isn't
"not found", show "The embedded controller didn't answer." instead.

## Q1 + Q2: GNOME's Power Mode
Only when the Power Mode toggle exists (`quickSettings._powerProfiles._powerProfilesToggle`, which may
appear after enable: retry the lookup every 500 ms, up to 10 s) and the EC driver is present.
- Q1, tile subtitle: "Balanced · 85 W" (the stock profile name + " · " + that mode's watts setting). The
  watts belong to the **EC mode**, not the profile; when unlinked, show the profile name alone (stock).
- Q2, the details menu: under each profile item's name, a small subtitle "Up to 120 W, fans louder" /
  "Up to 85 W" / "Up to 55 W, quietest" (linked only). Then a non-reactive hint item "Follows the P-MODE
  button on the front of the PC." above the stock separator.
- Patch by shadowing the instance methods `_sync` and `_syncProfiles` (call the original, then decorate).
  On disable, `delete` the instance properties and call the original `_syncProfiles()` and `_sync()` so the
  stock items are rebuilt clean. Every override checks that the feature is still enabled and otherwise
  behaves exactly like the original.
- Item subtitles: wrap the stock `item.label` and a new subtitle label in a vertical `St.BoxLayout`
  (`orientation: Clutter.Orientation.VERTICAL`, never `vertical`). The rebuild on disable throws these
  items away, so no reparenting back is needed.

## Linking (`link-power-mode`)
Its own `org.freedesktop.UPower.PowerProfiles` proxy on the system bus (asynchronous construction;
works with power-profiles-daemon and tuned-ppd; absent means no linking and no Q1/Q2).
- Profile → EC: on `ActiveProfile` change, map it (power-saver→quiet, balanced→balanced,
  performance→performance; any other profile: do nothing) and write the EC if it differs from the last
  read value.
- EC → profile: when a poll reads a mode that differs from the last read and wasn't our own pending write
  (the front button), set `ActiveProfile` to the mapped profile if it differs.
- At enable (first successful read), the EC wins: set the profile to match it.
- Holds (`ActiveProfileHolds`, e.g. a game holding performance) change `ActiveProfile` and are followed
  like any other change.
- Remember a pending write until the next successful read. On a mismatch, retry it once if the selection
  still applies. If the retry also fails to stick, drop the pending write and sync the linked profile to
  the EC's confirmed mode. Failed reads preserve the last valid mode for front-button detection.
- With `link-power-mode` off, the two are independent (the Q3 mockup is not built; the switch lives in
  preferences).

## Polling
- EC mode: every 3 s while the indicator is shown **or** linking is active (no other consumer otherwise).
  Each read is an ACPI EC transaction, so no faster. One read in flight at a time.
- Wattage: every 2 s while the wattage is shown in the top bar **or** the menu is open. Nothing else.
- All reads asynchronous (`Gio.File.load_contents_async` with a `Gio.Cancellable` cancelled in disable).
  Timers with `GLib.timeout_add_seconds`, removed in disable.

## E1: front-button OSD (`button-osd`)
When a poll finds a change that wasn't ours: `Main.osdWindowManager.showAll(gicon, label, level, maxLevel)`
(check the GNOME 51 signature) with the mode's icon, "Quiet · up to 55 W" and level 0/1/2 of 2 (so the
bar shows the position), on every monitor. Not on the first read after enable, and not for changes made
from a menu. Andromeda restyles the stock OSD itself, so nothing else is needed.

## E2 + Write access: the one-time udev rule
- A write that fails with permission denied (or a known missing rule: `power_mode` not writable by us,
  checked with `Gio.FileInfo` `access::can-write`) opens a `ModalDialog` (stock `ModalDialog` +
  `MessageDialogContent`): title "Let your account change the power limit?", body "The limit lives in the
  PC's embedded controller, and only an administrator can change it. Allow this once, and Quiet, Balanced
  and Performance switch without a password from then on.", buttons "Not now" / "Allow…". At most once
  per session from the menu or the tile; preferences can always start it.
- "Allow…" runs `pkexec /bin/sh -c <embedded script> axb35-power-permission install <group>`
  (`Gio.Subprocess`, asynchronous). `<group>` is the first of `wheel`, `sudo`, `admin` that the user is in
  (`id -Gn`). If no group matches, explain in the dialog and show the selectable manual rule and README reference.
- `helper/axb35-power-permission` is the readable source of the embedded POSIX sh script. `install <group>` checks the
  group against that allow-list (refuses anything else), writes `/etc/udev/rules.d/70-axb35-power.rules`,
  and applies the permissions to the current file at once (`chgrp <group>` + `chmod 0664`) so no reboot or
  module reload is needed. `remove` deletes the rule and restores `root:root 0644`. Exit codes tell
  "done", "bad argument" and "driver not present (rule still installed)" apart. Continue applying live
  permissions if the udev rule reload fails.
- The rule (escape for udev; no `$` in RUN):
  `ACTION=="add", SUBSYSTEM=="ec_su_axb35", KERNEL=="apu", RUN+="/bin/sh -c 'for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do [ -e /sys%p/power_mode ] && break; sleep 0.05; done; chgrp <group> /sys%p/power_mode && chmod 0664 /sys%p/power_mode'"`
  The loop covers the window in which `power_mode` doesn't exist yet (see The driver).
- Closing preferences or disabling the extension cancels the UI's wait. The subprocess can finish after teardown.
- README documents the same rule for people who prefer to install it by hand.

## P1: preferences (GTK4 + Adwaita, `prefs.js`)
One `Adw.PreferencesPage`:
- **Top bar**: "Show in the top bar" (`show-indicator`, subtitle "Off: change modes from Power Mode in
  Quick Settings"), "Show wattage" (`show-power`, subtitle "Reads the APU every 2 s while shown";
  insensitive while the indicator is off).
- **Power Mode**: "Change with Power Mode" (`link-power-mode`, subtitle "Power Saver, Balanced and
  Performance also set Quiet, Balanced and Performance. The front button changes Power Mode."), "Show a
  message for the front button" (`button-osd`).
- **Limits** (description "What each position means on your board. These are the GMKtec EVO-X2 values;
  other AXB35-02 boards can differ."): three `Adw.SpinRow`s, 10–250 W, step 5.
- **Status**: "Driver" (loaded / not loaded, from the sysfs node), "Change without a password" (Allowed /
  a suffix "Allow…" button that runs the same pkexec helper; when allowed, a "Remove" button runs
  `remove`), and "Andromeda" ("Uses Andromeda's top bar and menu style") shown only when `andromeda@kent`
  is in `org.gnome.shell` `enabled-extensions`.
- Once the Power Mode proxy has answered or failed, show a warning row if `show-indicator` is off and
  either the Power Mode service is unavailable or `link-power-mode` is off. "Without the top bar icon or Power
  Mode, there's no way to change the mode."
- `prefs.js` never imports St, Clutter or Shell modules. Use `close-request`, not `destroy`, for cleanup.

## Styling: stock GNOME by default, Andromeda when it's there
The extension looks like stock GNOME 51 on its own. St ignores CSS `opacity` on labels, so muted text
uses `stylesheet-dark.css` (`rgba(255,255,255,0.6)`) and `stylesheet-light.css` (`rgba(0,0,0,0.6)`). GNOME
loads one of these per shell color scheme, and both import the shared `stylesheet.css`. The shared CSS only sizes things (big number,
graph height, subtitle size, padding) and takes colors from the stock theme (`-st-accent-color`,
`-st-accent-fg-color`, the foreground color, and alpha of it). It never references Andromeda and never
checks for it in CSS.

Andromeda styles the extension from Andromeda's own stylesheet and dynamic colors, through **stable class
names** this extension promises to keep (README "Theming hooks"). Andromeda's rules are scoped under its
own classes (`.andromeda-unified-menu …`, `.andromeda-menus-light …`), so they win by specificity regardless
of stylesheet load order, and they don't exist when Andromeda isn't installed. Class names:

| class | on |
|---|---|
| `axb35-power-indicator` | the PanelMenu.Button |
| `axb35-power-watts` | top bar wattage label |
| `axb35-power-indicator-icon` | (Rev 3) top bar mode icon |
| `axb35-power-menu` | added to the menu's `box` |
| `axb35-power-header`, `axb35-power-header-icon` | M1 header row and its icon |
| `axb35-power-reading`, `axb35-power-reading-number`, `axb35-power-reading-unit`, `axb35-power-limit` | M1 big reading |
| `axb35-power-graph`, `axb35-power-graph-caption` | the DrawingArea (its `color` and `-axb35-limit-color` drive the drawing) and caption |
| `axb35-power-mode`, plus `axb35-power-mode-active` on the active one | the three mode rows |
| `axb35-power-mode-icon`, `axb35-power-mode-title`, `axb35-power-mode-subtitle`, `axb35-power-mode-watts` | parts of a mode row |
| `axb35-power-hint`, `axb35-power-sensors`, `axb35-power-status` | hint row, temperature/fan row, E3 status block |
| `axb35-power-qs-menu` | (Rev 4) Power Mode details menu box while decorated |
| `axb35-power-qs-subtitle`, `axb35-power-qs-watts` | Q2 profile subtitle and trailing wattage |
| `axb35-power-qs-hint`, `axb35-power-qs-hint-icon` | Q2 hint row and front-button icon |
| `axb35-power-muted` | secondary labels in M1, Q2 profile rows and hint, and the OSD pill subtitle |
| `axb35-power-graph-box` | (Rev 2) the box holding the graph and its caption (one tile in Andromeda) |
| `axb35-power-hint-icon`, `axb35-power-settings`, `axb35-power-settings-chevron` | (Rev 2) the hint's button icon; the "Power Mode settings" item and its trailing chevron |
| `axb35-power-osd-container`, `axb35-power-osd` | (Rev 4) E1 work-area container and pill. Set `-axb35-osd-x-align` and `-axb35-osd-y-align` on the container (0 start, 0.5 center, 1 end, default 0.5 / 1) |
| `axb35-power-osd-icon`, `axb35-power-osd-title`, `axb35-power-osd-subtitle`, `axb35-power-osd-button` | (Rev 4) E1 mode icon, title, subtitle and front-button glyph |
| `axb35-power-linked` | on the indicator button while `link-power-mode` is on (Andromeda hides the stock Power Mode icon by it) |

Toggle `axb35-power-mode-active` by add/remove of the class (no per-frame inline styles). Andromeda's
side (spec 97 in the Andromeda repo, done after this extension exists): CSS + dynamic-color rules for these
classes (M1 pill rows, accent-filled active row, card colors), an order slot for the indicator in its status
icon layout with the spec 96 gaps, and hiding the stock Power Mode top bar icon while this indicator is shown.

## Rules (from Andromeda's AGENTS.md; the full list is there)
- ES modules only (`gi://`, `resource:///org/gnome/shell/...`); GObject classes via
  `GObject.registerClass`; no `setTimeout`/`fetch`.
- Everything created in `enable()` is destroyed in `disable()`: signals (`connectObject`/
  `disconnectObject`), sources, proxies, cancellables, patched methods restored.
- Never name a child actor field like a GObject property (`this.name`, `this.label` on an actor…).
- `St.BoxLayout`: no `vertical`, no `spacing` property (use `orientation` and CSS).
- CSS `font-family`: one unquoted family or none. No negative margins. No blurred box-shadow.
- Sizes from JS are multiplied by `St.ThemeContext.get_for_stage(global.stage).scale_factor`; the graph's
  Cairo drawing uses the area's allocated size. Text sizes come from labels, so Large Text grows rows.
- No relayout from `notify::width`/allocation handlers.
- Holds at scale 1, 1.667 and 2 and with Large Text.

## Repo layout and checks
`metadata.json`, `extension.js` (lifecycle only), `lib/` (`driver.js` sysfs + hwmon reads,
`modes.js` mapping/labels/padding as pure functions, `link.js` the linking state machine as a pure class fed
events, `indicator.js`, `menu.js`, `powerMode.js` Q1/Q2 patch, `permission.js` dialog + pkexec), `prefs.js`,
`stylesheet.css`, `schemas/`, `helper/axb35-power-permission`, `README.md` (what it does, the driver link,
install, the manual udev rule, theming hooks, credit line "Inspired by Laurent Payot's AXB35 P-MODE
Indicator"), `tools/lint.sh` (ESLint 9 via `npx -y eslint@9.17.0 -c tools/eslint.config.mjs
--no-config-lookup`), `tools/test.sh` (plain `gjs -m` unit tests in `tests/` for `modes.js` and `link.js`:
mapping, figure-space padding, loop-free linking, button detection vs own writes, EC-wins at start),
`Makefile` with `zip` (`gnome-extensions pack` incl. `helper/` and `lib/`) and `install`.
Checks: `tools/test.sh && tools/lint.sh && glib-compile-schemas --strict --dry-run schemas/ &&
sh -n helper/axb35-power-permission`.

## Rev 2 (2026-11-29): M1 exactly as drawn, E1 becomes a card

User, after using it: the menu is close to M1 but not exact, and the front-button OSD lacks the mockup's
information. The menu must follow M1 "pretty much exactly". The front button now shows a card that is a
hybrid of Q2 and Q3, always linked (no link switch, one set of choices). User picked the layout
(mockups E1 Rev 2 and G5 Rev 2 in `docs/mockups.html`, https://claude.ai/artifact/AYXSTCd7m9294aUdE5mHX1).
The mockup's CSS (`.menu`, `.mh`, `.big`, `.spark`, `.mode`, `.hint`, `.sep`, `.foot`, `.link`, `.osdc`,
`.glabel`, `.gosdc`) has the exact sizes; Andromeda's side is spec 97 Rev 2.

### M1 content
1. **Header:** the badge icon is the mockup's chip (`i-chip`), shipped as `icons/axb35-power-chip-symbolic.svg`
   (16x16, recolored from CSS `color` like any symbolic icon; load it so St recolors it, e.g. add the
   extension's `icons/` to the icon theme search path or a `Gio.FileIcon`, and check it tints in both
   schemes). Subtitle: "<CPU> · package draw", e.g. "Ryzen AI Max+ 395 · package draw". The CPU comes from
   `/proc/cpuinfo` `model name`, read once asynchronously at enable (`Gio.File.load_contents_async`).
   Clean it in a pure function in `lib/modes.js` (or a new `lib/cpu.js`) with unit tests: drop a leading
   "AMD "/"Intel(R) "/"(R)"/"(TM)", cut at " w/ ", " with " or " Processor", drop "N-Core", collapse spaces;
   title-case words that are all capitals and longer than 2 letters while keeping a trailing "+"
   ("RYZEN" → "Ryzen", "MAX+" → "Max+", "AI" stays, "395" stays). "AMD RYZEN AI MAX+ 395 w/ Radeon 8060S" →
   "Ryzen AI Max+ 395". Empty, unreadable or longer than 28 characters: subtitle stays "Package draw".
   Translatable: `_('%s · package draw')`.
2. **Graph:** graph and caption live in one vertical box `axb35-power-graph-box` (Andromeda gives the box
   the tile; the graph and caption paint no background of their own). Add a faint horizontal midline at
   half the plot height (between the dashed limit line and the bottom), 1 device px × scale, in the limit
   color at a quarter of its alpha. Caption middle: "peak 64 W · dashed line = 120 W"
   (`_('peak %d W · dashed line = %d W')`), "peak 64 W" when there's no limit.
3. **Hint:** a 14 px icon before the text, the mockup's `i-btn` glyph shipped as
   `icons/axb35-power-button-symbolic.svg`, class `axb35-power-hint-icon`, vertically centered.
4. **Power Mode settings:** class `axb35-power-settings` on the item; its label expands and a trailing
   `go-next-symbolic` icon (class `axb35-power-settings-chevron`, 14 px in CSS) sits at the right edge.
5. Stock look keeps the check ornament on the active mode row (G2). Andromeda hides it in its CSS.
6. Makefile `zip` packs `icons/`.

### E1: the front-button card (replaces `Main.osdWindowManager.showAll`)
Same trigger as before (a poll finds a change that wasn't ours, `button-osd` on, never the first read, never
menu changes). A new `lib/osd.js` owns it:
- **Per monitor** (all monitors, like `showAll`): one `St.Widget` container `axb35-power-osd-container`
  added to `Main.layoutManager.uiGroup`, constrained to the monitor's **work area**
  (`Layout.MonitorConstraint({index, work_area: true})`), not reactive, `Clutter.BinLayout` with the card
  at x CENTER / y END; the card's bottom gap comes from CSS `margin-bottom` (32px stock), so St scales it.
  Create lazily on the first show; rebuild on `monitors-changed`; destroy all in `disable()`.
- **Skip a monitor in fullscreen** (`Main.layoutManager.monitors[i].inFullscreen`) when showing.
- **Card** `axb35-power-osd` (vertical): header row `axb35-power-osd-header` (badge icon = the chip, class
  `axb35-power-header-icon`; title "Power Mode" `axb35-power-mode-title`; subtitle "APU drawing 11 W now"
  `axb35-power-muted`, hidden until a reading exists); group label `axb35-power-osd-label`
  (`_('Power limit · P-MODE')` upper-cased with `toLocaleUpperCase()`, since St has no text-transform);
  three rows `axb35-power-osd-mode` built from the same part classes as M1 (`axb35-power-mode-icon` in its
  circle, `axb35-power-mode-title`, `axb35-power-mode-subtitle axb35-power-muted`,
  `axb35-power-mode-watts axb35-power-muted`), `axb35-power-mode-active` on the current one; then the hint
  row (`axb35-power-hint` + `axb35-power-hint-icon`, `_('Follows the P-MODE button on the front.')`).
  Plain St actors, no PopupMenuItems.
- **Order and names:** Q2's order, Performance, Balanced, then the quiet mode. Linked
  (`link-power-mode` on): "Power Saver" for quiet; unlinked: "Quiet". Subtitles are M1's ("Games, local AI,
  builds", "Everyday use", "Fans stay low"); watts are each mode's setting.
- **Live draw:** while a card shows, the subtitle follows the 2 s wattage tick. If wattage polling isn't
  running (top bar wattage hidden), take one reading when the card shows and poll at 2 s only while it's
  visible.
- **Timing:** show = opacity 0 → 255 over 200 ms (`EASE_OUT_QUAD`, via `actor.ease`, which already honors
  disabled animations); stay 2000 ms after the **last** press (each press updates the active row and
  restarts the timer); fade out 200 ms, then hide. One `GLib.timeout_add` id, removed on disable.
- **Accessibility:** the card's accessible name is the new state ("Power Mode: Power Saver, up to 55 W"),
  role `Atk.Role.NOTIFICATION`; give hidden containers a persistent accessible state (AGENTS.md).
- **Stock look (G5 Rev 2):** card = GNOME 51's `.osd-window` colors per scheme (take them from the stock
  theme; put colors in `stylesheet-dark.css`/`stylesheet-light.css`), radius 20px, padding 14px, spacing
  8px, min-width 300px; rows radius 999px, padding 7px 12px, transparent; the active row
  `-st-accent-color` with `-st-accent-fg-color` text (muted parts at 85%); icons 16px, no circles; group
  label 11px bold muted; hint 11.5px muted. No blurred box-shadow in the companion CSS.
- **Sizes from text:** card width is `min-width` + content, so Large Text grows it; nothing sized from JS.

## Rev 3 (2026-11-29): a hook for Andromeda's top-bar icon motion
Andromeda (its spec 97 Rev 3) animates the top-bar mode icon when the mode changes. On its own this
extension keeps the plain stock icon swap; nothing here animates.
- The top-bar mode `St.Icon` gets the style class `axb35-power-indicator-icon` (beside
  `system-status-icon`). Add it to the Styling table above and to the README "Theming hooks".
- `Indicator.update()` writes `_modeIcon.icon_name` only when the name differs from the last one it
  wrote (keep it in a field, start `null`). Every power poll calls `update()`; rewriting the same name
  replaces the icon's gicon and would undo a theme's icon (Andromeda's owned glyph) every few seconds.
  The watts label and accessible name keep updating on every call.
- Tests: `update()` with the same mode twice writes the icon once; a mode change writes the new name;
  the class is present.

## Rev 4 (2026-11-29): the write fix, the S1 pill OSD, hooks for the QA Power Mode page
Mockups (user picks 11-29): slim OSD **S1** https://claude.ai/artifact/X62VUBqM7RiSJyi2GPPNCf and Power Mode page
**QA** https://claude.ai/artifact/5MdDnPCktJfk94P1ubzE22 (copies in Andromeda's docs/specs/97-axb35-power-osd-mockups.html
and 97-axb35-power-qs-mockups.html). The look is Andromeda's (its spec 97 Rev 4); this extension supplies content,
class names and a stock look.

### 1. EC write (separate commit, done first)
`writeMode()` wrote a `Uint8Array` with `write_all_async`; GJS doesn't keep the buffer alive across the async call,
so the driver got garbage and answered EINVAL, and no write from the extension ever worked. It now writes a
`GLib.Bytes` with `write_bytes_async` and treats a short write as a failure. A unit test writes a temp file.

### 2. E1 becomes the S1 pill (`lib/osd.js`)
Same trigger, timing (200 ms fade in, 2000 ms after the last press, 200 ms fade out), per-monitor containers,
fullscreen skip, non-reactive card, `Atk.Role.NOTIFICATION` and accessible name as Rev 2. The content changes:
- The card `axb35-power-osd` becomes **horizontal**, one row: the current mode's icon
  (`axb35-power-osd-icon`, the mode's GNOME icon), a vertical text column (`x_expand`) with the mode name
  (`axb35-power-osd-title`; "Power Saver" when linked, "Quiet" when not, as Rev 2) and the subtitle
  (`axb35-power-osd-subtitle axb35-power-muted`): `_('%d W limit · APU %d W now')` with a reading,
  `_('%d W limit')` until one exists; then the front-button glyph (`axb35-power-osd-button`, the existing
  `axb35-power-button-symbolic.svg` gicon), `y_align` CENTER on all three.
- Remove the Rev 2 header, group label, three rows and hint from the card, and their code. The live-draw
  polling while a card shows feeds the subtitle. Before showing the pill, reserve the subtitle label's
  preferred width for the localized full line using 888 for both the limit and the reading. Measure at the
  current font size. Wattage ticks keep that width, and the card can grow for a wider mode name and holds
  its widest size until it hides.
- Each press updates icon, title, subtitle and accessible name in place (no rebuild).
- **Placement hook:** the card's alignment in its work-area container comes from two CSS custom properties on
  `.axb35-power-osd-container`, read from its theme node at show time with `lookup_double(name, false)`:
  `-axb35-osd-x-align` and `-axb35-osd-y-align`, 0 = start, 0.5 = center, 1 = end (map to
  `Clutter.ActorAlign.START/CENTER/END`; anything else rounds to the nearest; missing = the stock default
  0.5 / 1, bottom center). `ActorAlign` START/END already follow the text direction. The stylesheet sets
  nothing (stock stays bottom center). Margins stay CSS (`margin-bottom` 32px stock).
- **Stock look** (stylesheet.css sizes, colors in the per-scheme files, as G5 Rev 2): the card uses the
  `.osd-window` colors per scheme, `border-radius: 999px`, padding `8px 16px 8px 12px`, spacing 12px,
  `min-width: 260px`; icon 20px; title bold at the stock OSD label size; subtitle muted, one step smaller;
  button glyph 16px muted. No circle, no blurred shadow.
- Add the new classes to the Styling table and the README "Theming hooks" (with the two custom
  properties); drop `axb35-power-osd-header`, `axb35-power-osd-label`, `axb35-power-osd-mode` from both.

### 3. Hooks for QA (`lib/powerMode.js`, only while decorating: linked and the driver present)
- `axb35-power-qs-menu` on the Power Mode toggle's `menu.box`; removed when decoration stops and on disable.
- Each profile item gets a trailing watts label `axb35-power-qs-watts axb35-power-muted` (`_('%d W')`, that
  mode's watts setting, `y_align` CENTER, after the subtitle column; updated with the subtitles).
- The hint item gets the front-button icon first (`axb35-power-qs-hint-icon`, 16px, `y_align` CENTER), before
  its label.
- **Live draw in the menu header:** while the Power Mode menu is open, the stock header subtitle shows
  `_('APU drawing %d W now')`. Update `menu._headerSubtitle`'s `text` and `visible` (`!!text`), which
  Andromeda mirrors into its own header. Leave stock header visibility alone. A single tracked GLib idle
  coalesces updates and clears on menu close or when decoration stops, keeping subtitle updates off the
  `open-state-changed` stack. In the idle, recheck that the feature is enabled and the toggle, menu and
  subtitle still exist. Show the reading only while decorated, open and a reading is available. On disable,
  remove the pending idle and clear the subtitle synchronously if its actor is still alive. Poll while the
  decorated menu is open even when top-bar wattage is hidden, and disconnect the menu signal on disable.
- Tests: the placement lookup maps 0/0.5/1/missing; the OSD subtitle strings with and without a reading;
  the QS watts label and hint icon exist while decorated and are gone (and the box class removed) after
  decoration stops.
