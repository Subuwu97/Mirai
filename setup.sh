#!/usr/bin/env bash
# One-time setup (Linux / macOS). Extra options are passed through, e.g. ./setup.sh --host fukuoka
set -e
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Install Node.js 20.19+ first: https://nodejs.org (or: sudo apt install nodejs npm)"; exit 1; }
command -v ffmpeg >/dev/null || echo "Note: ffmpeg is needed for video. Install it with: sudo apt install ffmpeg   (macOS: brew install ffmpeg)"
npm run setup -- "$@"
