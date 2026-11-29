#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
set -eu

cd "$(dirname "$0")/.."
exec npx -y eslint@9.17.0 -c tools/eslint.config.mjs --no-config-lookup .
