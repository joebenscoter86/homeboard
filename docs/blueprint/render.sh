#!/usr/bin/env bash
# Renders every blueprint sheet in every theme to 4K PNGs (3840 x 2160) with headless Chrome.
#   paper: on a paper grid    clear: transparent, lines only (for the mat in After Effects)    blue: navy blueprint
# Output: docs/blueprint/renders/<theme>/HB-HW-0<n>.png (gitignored; rerun this to regenerate).
set -euo pipefail
cd "$(dirname "$0")"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
for theme in paper clear blue; do
  mkdir -p "renders/$theme"
  for n in 1 2 3 4 5; do
    "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 \
      --window-size=1920,1080 --virtual-time-budget=6000 --default-background-color=00000000 \
      --screenshot="renders/$theme/HB-HW-0$n.png" "file://$PWD/blueprint.html?sheet=$n&theme=$theme" >/dev/null 2>&1
    echo "renders/$theme/HB-HW-0$n.png"
  done
done
