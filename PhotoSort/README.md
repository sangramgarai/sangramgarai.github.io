# PhotoSort — Local Photo Segregator PWA

A zero-backend, offline-capable Progressive Web App (PWA) for rapidly sorting photos into user-defined folders. All processing stays 100% on your device.

## Features
- **Desktop (Chrome / Edge):** Uses the File System Access API (`showDirectoryPicker`) to read your source folder and move photos directly into automatically created subfolders.
- **Mobile / Fallback (Android / iOS / Firefox / Safari):** Uses `<input type="file" webkitdirectory>` (plus multi-photo picker for iOS), stores sorted files locally in IndexedDB, and exports a structured ZIP archive with zero external libraries.
- **Two Overlay Modes:** Switch between **Grid** and **Pie / Wedge** overlays in Settings.
- **Fast Controls:** Custom live-captured keyboard shortcuts on desktop (with duplicate-key protection); tap-on-overlay and 4-way swipe gestures on mobile.
- **Single-Level Undo:** Instant snackbar with **Undo** (`Ctrl+Z` / `Cmd+Z` on desktop) to restore the last moved photo.
- **Offline PWA:** Installable on Android, iOS, Windows, macOS, and Linux.

## Run Locally

Service workers and the File System Access API require a secure context (`localhost` or `https://`). Serve the project folder with any static server:

```bash
# Using Node.js
npx serve .

# Or using Python 3
python -m http.server 8080