#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
	echo "error: Node.js >= 22 is required. Install Node.js 22+ and retry." >&2
	exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 22 ]; then
	echo "error: Node.js $(node -v) found, but >= 22 is required." >&2
	exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
	echo "error: npm is required." >&2
	exit 1
fi

echo "Installing Easel dependencies in $ROOT_DIR..."
(cd "$ROOT_DIR" && npm install)
chmod +x "$ROOT_DIR/bin/easel.mjs"

LINKED_BIN=""
if (cd "$ROOT_DIR" && npm link >/dev/null 2>&1); then
	if command -v easel >/dev/null 2>&1; then
		LINKED_BIN="$(command -v easel)"
	else
		NPM_PREFIX="$(npm prefix -g 2>/dev/null || true)"
		if [ -n "$NPM_PREFIX" ] && [ -x "$NPM_PREFIX/bin/easel" ]; then
			LINKED_BIN="$NPM_PREFIX/bin/easel"
		fi
	fi
fi

if [ -z "$LINKED_BIN" ]; then
	mkdir -p "$HOME/.local/bin"
	ln -sf "$ROOT_DIR/bin/easel.mjs" "$HOME/.local/bin/easel"
	LINKED_BIN="$HOME/.local/bin/easel"
	case ":$PATH:" in
		*":$HOME/.local/bin:"*) ;;
		*)
			export PATH="$HOME/.local/bin:$PATH"
			echo "Linked easel at $LINKED_BIN (add \$HOME/.local/bin to your PATH to invoke directly)."
			;;
	esac
fi

echo "Linked easel CLI: $LINKED_BIN"
echo "Version: $("$LINKED_BIN" --version)"
"$LINKED_BIN" doctor
