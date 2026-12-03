#!/bin/sh
# Frame raw phone screenshots (raw/<name>.png) into Play Store screenshots (out/<name>.png, 1080×1920),
# and raw tablet ones (tablet/raw/<name>.png, from the demo) into tablet/out/<name>.png (1440×2560).
# Edit the lists below: one "file|caption" per line, in store order.
set -e
cd "$(dirname "$0")"
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
mkdir -p out tablet/out

# frame <template> <width> <height> <in dir> <out dir>, reading "file|caption" lines
frame() {
  while IFS='|' read -r file caption; do
    [ -n "$file" ] || continue
    "$chrome" --headless --hide-scrollbars --force-device-scale-factor=1 --window-size="$2,$3" \
      --virtual-time-budget=2000 --screenshot="$PWD/$5/$file" "file://$PWD/$1#$4/$file|$caption" 2>/dev/null
    echo "$5/$file"
  done
}

frame screenshot.html 1080 1920 raw out <<'EOF'
1-review.png|Keeps the sharpest shot of every burst
2-categories.png|Finds duplicates, blurry shots and screenshots
3-progress.png|See how much space you've freed
4-deleted.png|Restore anything until you empty the bin
EOF

# The demo's sample library has no screenshots category.
frame tablet-screenshot.html 1440 2560 tablet/raw tablet/out <<'EOF'
1-review.png|Keeps the sharpest shot of every burst
2-categories.png|Finds bursts, duplicates and blurry shots
3-progress.png|See how much space you've freed
4-deleted.png|Restore anything until you empty the bin
EOF
