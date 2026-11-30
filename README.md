<!-- SPDX-License-Identifier: GPL-2.0-or-later -->

# AXB35 Power

AXB35 Power is a GNOME Shell 51 extension for Sixunited AXB35-02 mini PCs, including the GMKtec EVO-X2, Bosgame M5, FEVM FA-EX9, Peladn YO1, NIMO AI MiniPC and Corsair AI Workstation 300.

The top bar shows live APU package draw and the current Quiet, Balanced or Performance limit. Open the indicator for a two-minute power graph, APU temperature, the fastest fan speed and controls for the limit. GNOME Power Mode can follow the limit in both directions, including when you press the front P-MODE button.

Draw comes from the amdgpu hwmon and is available independently of the [ec_su_axb35 driver](https://github.com/cmetz/ec-su_axb35-linux). The driver provides the limit, temperature and fan speed. The reading covers the APU's CPU and GPU. Preferences let you set the wattage labels for your board. The EC stores the active position.

## Requirements

- GNOME Shell 51.
- A Sixunited AXB35-02 mini PC from the list above.
- The [ec_su_axb35 kernel driver](https://github.com/cmetz/ec-su_axb35-linux). This extension doesn't include it, so install it first. Without the driver, AXB35 Power can only show the power draw: switching the limit, linking GNOME Power Mode, the front-button message, the APU temperature and the fan speed all need it.

## Screenshots

Shown with stock GNOME Shell 51. The images follow your GitHub light or dark theme.

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/menu-dark.png"><img src="docs/screenshots/menu-light.png" width="380" alt="The top bar reading and its menu: live draw, a two-minute graph, the three limits, APU temperature and fan speed"></picture>
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/power-mode-dark.png"><img src="docs/screenshots/power-mode-light.png" width="360" alt="GNOME Power Mode in Quick Settings with the limit and live draw for each profile"></picture>
</p>

The top bar menu (left) and GNOME Power Mode with each profile's limit (right).

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/osd-dark.png"><img src="docs/screenshots/osd-light.png" width="420" alt="The message shown when you press the front P-MODE button"></picture>
</p>

The message shown when you press the front P-MODE button.

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/prefs-dark.png"><img src="docs/screenshots/prefs-light.png" width="560" alt="AXB35 Power preferences"></picture>
</p>

Preferences.

## Install

1. Install and load the ec_su_axb35 driver using the [upstream instructions](https://github.com/cmetz/ec-su_axb35-linux). See [Requirements](#requirements).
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

## Works with Andromeda

AXB35 Power uses stock GNOME styling, as shown in the screenshots. It is compatible with the [Andromeda](https://github.com/kentallenduke/andromeda) GNOME Shell extension, which can theme it to match the rest of the Andromeda desktop.

## License and credit

Licensed under GPL-2.0-or-later. See [LICENSE](LICENSE).

Inspired by Laurent Payot's AXB35 P-MODE Indicator.
