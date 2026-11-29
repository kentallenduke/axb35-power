# SPDX-License-Identifier: GPL-2.0-or-later

UUID := axb35-power@kentallenduke.github.io
BUNDLE := $(UUID).shell-extension.zip

.PHONY: zip install
zip:
	gnome-extensions pack --force --extra-source=lib --extra-source=helper --extra-source=icons \
		--extra-source=stylesheet-dark.css --extra-source=stylesheet-light.css \
		--extra-source=LICENSE --extra-source=README.md .

install: zip
	gnome-extensions install --force $(BUNDLE)
