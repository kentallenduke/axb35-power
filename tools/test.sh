#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
set -eu

cd "$(dirname "$0")/.."
for test in tests/*.js; do
    gjs -m "$test"
done
