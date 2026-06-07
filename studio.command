#!/bin/bash
# AutoMap studio launcher — double-click to install deps (if missing or broken)
# and start Remotion Studio at http://localhost:3000 so you can preview the
# composition interactively.

cd "$(dirname "$0")" || exit 1

echo "========================================================"
echo "  AutoMap — Remotion Studio"
echo "  Folder: $(pwd)"
echo "========================================================"
echo ""

# --- Make sure node/npm are findable in a double-clicked shell ---------------
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
for prof in "$HOME/.zprofile" "$HOME/.zshrc" "$HOME/.bash_profile" "$HOME/.profile"; do
  [ -f "$prof" ] && source "$prof" >/dev/null 2>&1
done
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  export NVM_DIR="$HOME/.nvm"
  source "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
fi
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

# --- Install or repair dependencies -----------------------------------------
# A missing transitive (e.g. 'which') means the previous install was partial.
needs_install=0
if [ ! -d node_modules ] || [ ! -d node_modules/remotion ]; then
  needs_install=1
elif [ ! -d node_modules/which ] || [ ! -d node_modules/cross-spawn ]; then
  echo "node_modules looks incomplete — wiping and reinstalling."
  rm -rf node_modules package-lock.json
  needs_install=1
fi

if [ "$needs_install" = "1" ]; then
  echo "Installing dependencies (may take a few minutes)..."
  npm install --no-audit --no-fund || {
    echo "npm install failed — retrying with --legacy-peer-deps."
    npm install --no-audit --no-fund --legacy-peer-deps || {
      echo "npm install failed. See messages above."
      echo "Press any key to close..."
      read -n 1 -s
      exit 1
    }
  }
  echo ""
fi

# --- Launch Remotion Studio --------------------------------------------------
echo "Starting Remotion Studio at http://localhost:3000"
echo "Close this window (or Ctrl-C) to stop the server."
echo ""

# Open the browser shortly after the dev server starts.
( sleep 4 && open "http://localhost:3000" >/dev/null 2>&1 ) &

exec npm run dev
