#!/bin/bash
# AutoMap render launcher — double-click to install deps (if needed) and render
# the CinematicMapSequence to out/cinematic-map.mp4.

# Move into the folder this script lives in (the project root).
cd "$(dirname "$0")" || exit 1

echo "========================================================"
echo "  AutoMap — Cinematic Map Render"
echo "  Folder: $(pwd)"
echo "========================================================"
echo ""

# --- Make sure node/npm are findable in a double-clicked shell ---------------
# Double-clicked .command files start with a minimal PATH, so pull in the
# usual install locations and the user's shell profiles before checking.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
for prof in "$HOME/.zprofile" "$HOME/.zshrc" "$HOME/.bash_profile" "$HOME/.profile"; do
  [ -f "$prof" ] && source "$prof" >/dev/null 2>&1
done
# nvm, if present
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  export NVM_DIR="$HOME/.nvm"
  source "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
fi
# Fall back to the newest nvm-installed node if still not on PATH.
if ! command -v node >/dev/null 2>&1; then
  newest_node="$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -n 1)"
  [ -n "$newest_node" ] && export PATH="$newest_node:$PATH"
fi

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js was not found on this machine."
  echo "Install it from https://nodejs.org (LTS) or via Homebrew:"
  echo "    brew install node"
  echo "Then double-click this file again."
  echo ""
  echo "Press any key to close..."
  read -n 1 -s
  exit 1
fi

echo "node: $(node -v)    npm: $(npm -v)"
echo ""

# --- Install dependencies if missing ----------------------------------------
if [ ! -d node_modules ] || [ ! -d node_modules/remotion ]; then
  echo "Installing dependencies (first run only, may take a few minutes)..."
  npm install --no-audit --no-fund || { echo "npm install failed."; echo "Press any key to close..."; read -n 1 -s; exit 1; }
  echo ""
fi

# --- Render ------------------------------------------------------------------
mkdir -p out
echo "Rendering CinematicMapSequence (1920x1080, 60fps, 15s = 900 frames)..."
echo "This can take a while. Progress is shown below."
echo ""

if npm run render; then
  echo ""
  echo "========================================================"
  echo "  DONE. Output: $(pwd)/out/cinematic-map.mp4"
  echo "========================================================"
  open out 2>/dev/null
  open out/cinematic-map.mp4 2>/dev/null
else
  echo ""
  echo "Hardware (angle) render failed — retrying with software GL (swangle)."
  echo "This is slower but works without a GPU driver."
  if npm run render:swangle; then
    echo ""
    echo "========================================================"
    echo "  DONE (software render). Output: $(pwd)/out/cinematic-map.mp4"
    echo "========================================================"
    open out 2>/dev/null
    open out/cinematic-map.mp4 2>/dev/null
  else
    echo ""
    echo "Render failed on both backends. See the messages above."
  fi
fi

echo ""
echo "Press any key to close this window..."
read -n 1 -s
