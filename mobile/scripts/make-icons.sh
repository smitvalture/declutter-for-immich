#!/bin/zsh
# Renders the "kept photo" icon, mark and splash PNGs with headless Chrome. Run from mobile/: scripts/make-icons.sh assets/images
set -e
OUT=$(cd "$1" && pwd); cd "$(mktemp -d)"; CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
glyph() { # $1 size px, $2 frame colour, $3 tick colour
  echo "<svg width=\"$1\" height=\"$1\" viewBox=\"0 0 24 24\" fill=\"none\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"5\" y=\"3\" width=\"14\" height=\"18\" rx=\"4\" stroke=\"$2\" stroke-width=\"1.8\"/><path d=\"M8.5 12.5l2.5 2.5 4.5-5\" stroke=\"$3\" stroke-width=\"2.8\"/></svg>"; }
page() { # $1 name, $2 w, $3 h, $4 scale, $5 body css, $6 inner html
  print -r -- "<!doctype html><html><head><meta charset=utf-8><style>html,body{margin:0;width:$2px;height:$3px;overflow:hidden}body{$5;display:flex;align-items:center;justify-content:center}</style></head><body>$6</body></html>" > $1.html
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=$4 --default-background-color=00000000 \
    --window-size=$2,$3 --screenshot="$OUT/$1.png" "file://$PWD/$1.html" 2>/dev/null
}
page icon 1024 1024 1 "background:linear-gradient(160deg,#eaf6ee,#cfe8d8)" "$(glyph 560 '#2f8a54' '#2f8a54')"
page icon-dark 1024 1024 1 "background:#0d0f0e" "$(glyph 560 '#e8eaed' '#7fd39d')"
page icon-tinted 1024 1024 1 "background:#000" "$(glyph 560 '#ffffff' '#ffffff')"
# Android shows the middle 2/3 of these layers, so the mark is 2/3 of iPhone's size to look the same.
page adaptive-icon 1024 1024 1 "background:transparent" "$(glyph 376 '#2f8a54' '#2f8a54')"
page adaptive-icon-bg 1024 1024 1 "background:linear-gradient(160deg,#eaf6ee,#cfe8d8)" ""
page adaptive-icon-mono 1024 1024 1 "background:transparent" "$(glyph 376 '#ffffff' '#ffffff')"
page splash-android 1024 1024 1 "background:transparent" "<div style=\"width:683px;height:683px;border-radius:50%;background:linear-gradient(160deg,#eaf6ee,#cfe8d8);display:flex;align-items:center;justify-content:center\">$(glyph 376 '#2f8a54' '#2f8a54')</div>"
# iPhone: the glass icon over a blurred wall of photo-coloured tiles (430x932 pt at 3x = 1290x2796).
tiles=""; pal=(f6c27a,d9734e 5ab3c4,1f5f74 9bc27b,3f6b3a e6a3b8,8a4b6b c9d3e0,6f7f96 f2d27e,b6852f 7aa7e8,2e4f8f d98c6a,7a3e2b)
for i in {0..31}; do c=${pal[$(( (i*5 + i/4) % 8 + 1 ))]}; tiles+="<div style=\"aspect-ratio:3/4;border-radius:14px;background:linear-gradient(160deg,#${c%,*},#${c#*,})\"></div>"; done
page splash-ios 430 932 3 "background:#0b0c0e;font-family:-apple-system,system-ui;position:relative" \
"<div style=\"position:absolute;inset:-60px;display:grid;grid-template-columns:repeat(4,1fr);gap:6px;transform:rotate(-8deg) scale(1.15);filter:blur(18px) saturate(1.3);opacity:.55\">$tiles</div>
<div style=\"position:absolute;inset:0;background:radial-gradient(70% 45% at 50% 46%,rgba(11,12,14,.1) 0%,rgba(11,12,14,.85) 100%)\"></div>
<div style=\"position:relative;display:flex;flex-direction:column;align-items:center;gap:18px\"><div style=\"width:120px;height:120px;border-radius:30px;background:rgba(255,255,255,.14);border:1px solid rgba(255,255,255,.3);box-shadow:inset 0 1px 0 rgba(255,255,255,.4),0 20px 50px rgba(0,0,0,.5);backdrop-filter:blur(24px) saturate(180%);display:flex;align-items:center;justify-content:center\">$(glyph 80 '#f5f5f7' '#7fd39d')</div><span style=\"color:#f5f5f7;font-size:22px;font-weight:650;letter-spacing:.3px\">Declutter</span></div>"
# The mark alone, cropped tight (4:5), for the sign-in screens.
print -r -- '<!doctype html><html><head><style>html,body{margin:0;width:160px;height:200px;overflow:hidden}</style></head><body><svg width="160" height="200" viewBox="4 2 16 20" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3" width="14" height="18" rx="4" stroke="#f5f5f7" stroke-width="1.8"/><path d="M8.5 12.5l2.5 2.5 4.5-5" stroke="#7fd39d" stroke-width="2.8"/></svg></body></html>' > mark.html
"$CHROME" --headless=new --disable-gpu --hide-scrollbars --default-background-color=00000000 --window-size=160,200 --screenshot="$OUT/mark.png" "file://$PWD/mark.html" 2>/dev/null
