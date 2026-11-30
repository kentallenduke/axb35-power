<!-- SPDX-License-Identifier: GPL-2.0-or-later -->

# AXB35 Power

AXB35 Power is a GNOME Shell 51 extension for Sixunited AXB35-02 mini PCs, including the GMKtec EVO-X2, Bosgame M5, FEVM FA-EX9, Peladn YO1, NIMO AI MiniPC and Corsair AI Workstation 300.

The top bar shows live APU package draw and the current Quiet, Balanced or Performance limit. Open the indicator for a two-minute power graph, APU temperature, the fastest fan speed and controls for the limit. GNOME Power Mode can follow the limit in both directions, including when you press the front P-MODE button.

Draw comes from the amdgpu hwmon and is available independently of the [ec_su_axb35 driver](https://github.com/cmetz/ec-su_axb35-linux). The driver provides the limit, temperature and fan speed. The reading covers the APU's CPU and GPU. Preferences let you set the wattage labels for your board. The EC stores the active position.

## Install

1. Install and load the driver using the [upstream instructions](https://github.com/cmetz/ec-su_axb35-linux).
2. From a checkout, run `make install`. You can also use `make zip` to build the ZIP for distribution and install it with `gnome-extensions install axb35-power@kentallenduke.github.io.shell-extension.zip`.
3. Log out and back in if GNOME has yet to discover the extension. Enable **AXB35 Power** in Extensions or run `gnome-extensions enable axb35-power@kentallenduke.github.io`.

## Permissions

Choose **Allow…** when prompted or in preferences to switch modes without a password. The prompt runs `pkexec /bin/sh -c <embedded script> axb35-power-permission install <group>`. The udev rule grants write access only to the EC's `power_mode` attribute, for the first of the `wheel`, `sudo` or `admin` groups your account belongs to. **Remove** in preferences authorizes the same script with the `remove` argument to delete the rule and restore the default permissions.

The password prompt runs a setup script supplied by this extension. Anything already running as your account could also ask for your password, so approve the setup prompt only when you just clicked “Allow…”. System-wide installs can use the manual steps below instead.

### Install the udev rule by hand

Choose an existing group your account belongs to. The commands below use `wheel` as the example. Substitute the same group in the rule and the `chgrp` command.

Open the rule in your editor with this command.

```sh
sudoedit /etc/udev/rules.d/70-axb35-power.rules
```

Save the following as a single line. The loop gives the driver time to create the attribute after the device add event.

```udev
ACTION=="add", SUBSYSTEM=="ec_su_axb35", KERNEL=="apu", RUN+="/bin/sh -c 'for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do [ -e /sys%p/power_mode ] && break; sleep 0.05; done; chgrp wheel /sys%p/power_mode && chmod 0664 /sys%p/power_mode'"
```

Reload the rules and, if the driver is loaded, apply the permissions to the existing device.

```sh
sudo udevadm control --reload-rules
sudo chgrp wheel /sys/class/ec_su_axb35/apu/power_mode
sudo chmod 0664 /sys/class/ec_su_axb35/apu/power_mode
```

To undo the setup by hand, delete the rule, reload the rules and restore `root:root` ownership and mode `0644` on the attribute if it exists.

## Theming hooks

AXB35 Power uses stock GNOME styling. Andromeda can style it through the following stable classes.

| Actor | Style classes |
| --- | --- |
| Panel button and wattage | `axb35-power-indicator`, `axb35-power-watts` |
| Panel mode icon | `axb35-power-indicator-icon` |
| Panel button with Power Mode linking enabled | `axb35-power-linked` |
| Menu box | `axb35-power-menu` |
| Header and icon | `axb35-power-header`, `axb35-power-header-icon` |
| Large reading | `axb35-power-reading`, `axb35-power-reading-number`, `axb35-power-reading-unit`, `axb35-power-limit` |
| Graph box, drawing area and caption | `axb35-power-graph-box`, `axb35-power-graph`, `axb35-power-graph-caption` |
| Mode rows | `axb35-power-mode`, `axb35-power-mode-active` |
| Mode row contents | `axb35-power-mode-icon`, `axb35-power-mode-title`, `axb35-power-mode-subtitle`, `axb35-power-mode-watts` |
| Hint row and icon | `axb35-power-hint`, `axb35-power-hint-icon` |
| Menu sensors and status | `axb35-power-sensors`, `axb35-power-status` |
| Power Mode settings item and chevron | `axb35-power-settings`, `axb35-power-settings-chevron` |
| Power Mode details menu box | `axb35-power-qs-menu` |
| Power Mode profile subtitle and trailing wattage | `axb35-power-qs-subtitle`, `axb35-power-qs-watts` |
| Power Mode hint row and icon | `axb35-power-qs-hint`, `axb35-power-qs-hint-icon` |
| Front-button OSD work-area container and pill | `axb35-power-osd-container`, `axb35-power-osd` |
| OSD mode icon, title, subtitle and button glyph | `axb35-power-osd-icon`, `axb35-power-osd-title`, `axb35-power-osd-subtitle`, `axb35-power-osd-button` |
| Secondary labels | `axb35-power-muted` |

Set `color` on `.axb35-power-graph` for the line and translucent fill. Set `-axb35-limit-color` for the dashed limit line and the faint midline. The limit line defaults to the surrounding foreground at half opacity. The midline uses a quarter of the limit line's opacity.

Set `-axb35-osd-x-align` and `-axb35-osd-y-align` on `.axb35-power-osd-container` to position the pill in each monitor's work area. The extension reads the values each time it shows the OSD and rounds them to the nearest of `0` (start), `0.5` (center), and `1` (end). Horizontal start and end follow the text direction. The stock position is bottom center with a 32 px bottom margin on `.axb35-power-osd`.

## License and credit

Licensed under GPL-2.0-or-later. See [LICENSE](LICENSE).

Inspired by Laurent Payot's AXB35 P-MODE Indicator.
