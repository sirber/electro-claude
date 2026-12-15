# Electro Claude tasks. Run `just` to list them.

set windows-shell := ["powershell.exe", "-NoLogo", "-Command"]

builder := "bunx electron-builder --publish never"

default:
    @just --list

# Install the dependencies
install:
    bun install

# Start the app with hot reload
dev:
    bun run dev

# Bundle the main process, the preload script and the interface into dist/
build:
    bun run build

# Start the app from a fresh build
start: build
    bunx electron .

# Check the TypeScript types
typecheck:
    bunx tsc --noEmit

# Run the unit tests
test:
    bun test

# Linux: an AppImage, a .deb and a .rpm file in release/ (the .rpm needs rpmbuild)
dist-linux: build
    {{builder}} --linux

# Windows: one portable .exe file in release/ (from Linux, this needs Wine)
dist-win: build
    {{builder}} --win

# macOS: .dmg files for arm64 and x64 in release/ (runs on macOS only)
dist-mac: build
    {{builder}} --mac

# Package for the current operating system
dist: build
    {{builder}}

# Remove the build output
clean:
    bun -e "for (const d of ['dist', 'release']) require('fs').rmSync(d, { recursive: true, force: true })"
