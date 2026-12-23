#!/usr/bin/env bash
# Run from the repository root. Keep the bundle and executable bits intact in one ZIP.
set -euo pipefail

output="${1:-release/Feather-macOS-universal.zip}"
app="src-tauri/target/universal-apple-darwin/release/bundle/macos/Feather.app"
temp="$(mktemp -d "${TMPDIR:-/tmp}/feather-macos.XXXXXX")"
trap 'rm -rf "$temp"' EXIT

npm run package -- --ci --target universal-apple-darwin --bundles app
codesign --force --sign - --timestamp=none "$app"
ditto -c -k --keepParent "$app" "$temp/Feather.zip"

# Check exactly what will be downloaded before publishing the archive.
ditto -x -k "$temp/Feather.zip" "$temp/check"
bundle="$temp/check/Feather.app"
test -x "$bundle/Contents/MacOS/feather"
launcher="$bundle/Contents/Resources/feather-cli/feather"
test -x "$launcher"
"$launcher" --help | grep -q 'feather .*file-or-directory'
lipo "$bundle/Contents/MacOS/feather" -verify_arch arm64 x86_64
codesign --verify --deep --strict --all-architectures "$bundle"

mkdir -p "$(dirname "$output")"
mv "$temp/Feather.zip" "$output"
shasum -a 256 "$output"
