# Messenger for Mac

A native macOS app wrapper for Facebook Messenger, built with Electron.

![Messenger](assets/icon.png)

## Features

- **Dock Badge** - Shows unread message count or dot indicator on the dock icon
- **System Tray** - Quick access menu with unread count
- **Notifications** - Native macOS notifications with incoming call detection (30s cooldown to prevent spam)
- **Focus Mode** - Hide stories, contacts sidebar, and other distractions
- **Spell Check** - Multi-language spell check support
- **Keyboard Shortcuts** - Navigate efficiently with keyboard
- **Memory Optimized** - V8 memory limits and background throttling
- **Lightweight** - Minimal app size with locale cleanup and JS minification

## Download

Download the latest release from the [Releases](https://github.com/andrazspolaric/messenger-mac/releases) page.

### Requirements

- macOS 10.12 or later
- Apple Silicon (arm64)

## Installation

1. Download `Messenger-1.0.0-arm64.dmg` from Releases
2. Open the DMG file
3. Drag Messenger to your Applications folder
4. Launch Messenger from Applications

## Development

### Prerequisites

- Node.js 18+
- npm

### Setup

```bash
# Clone the repository
git clone https://github.com/andrazspolaric/messenger-mac.git
cd messenger-mac

# Install dependencies
npm install

# Run in development mode
npm start
```

### Build

```bash
# Production build (minified, optimized DMG)
npm run build:arm64
```

The build process:
1. Backs up source files
2. Minifies JavaScript with Terser
3. Builds with electron-builder
4. Removes unused locales (keeps English only)
5. Creates DMG with Applications shortcut
6. Restores original source files

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Cmd + ,` | Open Settings |
| `Cmd + [` | Go Back |
| `Cmd + ]` | Go Forward |
| `Cmd + R` | Reload |
| `Cmd + +` | Zoom In |
| `Cmd + -` | Zoom Out |
| `Cmd + 0` | Reset Zoom |

## Settings

Access settings via `Cmd + ,` or the app menu:

- **Start at Login** - Launch Messenger when you log in
- **Hide to Tray** - Keep running in tray when window is closed
- **Focus Mode** - Hide distracting elements
- **Show Icon Bar** - Toggle the left icon sidebar
- **Notification Sound** - Enable/disable notification sounds
- **Notification Preview** - Show message content in notifications
- **Badge Style** - Show count or dot for unread messages
- **Spell Check Languages** - Select languages for spell checking

## Project Structure

```
messenger-mac/
├── assets/
│   ├── icon.icns          # macOS app icon
│   ├── icon.png           # Source icon
│   └── entitlements.mac.plist
├── scripts/
│   ├── build-prod.js      # Production build script
│   ├── cleanup.js         # Locale cleanup
│   ├── minify.js          # JS minification
│   └── minify-inplace.js  # In-place minification
├── src/
│   ├── main.js            # Main Electron process
│   ├── preload.js         # Preload script (IPC bridge)
│   ├── settings.html      # Settings page
│   └── shortcuts.html     # Keyboard shortcuts page
└── package.json
```

## License

MIT
