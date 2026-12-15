# XHermes Remote for VS Code

Manage [XHermes](https://github.com/GokturkA1/XHermes) Android devices directly from Visual Studio Code over **XHMP v1** (`XHermes-Remote-Server`).

## Features

- **Virtual Script FileSystem (`xhermes://`)**: Edit Pre/Post Hermes JavaScript scripts in native VS Code tabs with live sync on save and remote change notifications.
- **Bundle Modules (`.xhermes`)**: Install `.xhermes`/`.zip` archives, pack & install directly from a local folder (`Pack & Install Bundle from Folder`), toggle modules, edit `manifest.options`, and inspect embedded `.so` symbols.
- **Dynamic Libraries (`.so`)**: Upload `.so` binaries with automatic device ABI suggestion, toggle, delete, and inspect ELF `.dynsym` symbols in a CSP-secured WebView panel.
- **Target Apps Manager**: Configure per-app flags (`enabled`, `preScriptEnabled`, `postScriptEnabled`, `blockOriginalBundle`, `hollowProcess`, `dynamicLibrariesEnabled`, `dynamicLibraryIds`), WebView injection & debugging, **Frida Gadget** settings, **Restart**, and **Force-Stop**.
- **Live Device Logs & Hermes REPL**: Stream filtered XHermes/FFI/ReactNativeJS logs to a dedicated `XHermes Device Logs` output channel, fetch recent log history, and evaluate live JavaScript inside hooked Hermes runtimes.
- **Device & AIDL Daemon Telemetry**: View LSPosed/Xposed status, Shizuku/Sui AIDL daemon state, and Frida Gadget status in the status bar and via `XHermes: Show Device & Daemon Status`.
- **Backup & Restore**: Export and import full JSON device backups.

## Configuration

| Setting | Default | Description |
|---|---|---|
| `xhermes.serverUrl` | `ws://127.0.0.1:8787` | `XHermes-Remote-Server` WebSocket URL (`ws://` or `wss://`) |

## Key Commands

- `XHermes: Connect to Remote Server` / `XHermes: Disconnect`
- `XHermes: Select Device` / `XHermes: Show Device & Daemon Status`
- `XHermes: New Script` / `XHermes: Open Script` / `XHermes: Delete Script`
- `XHermes: Pack & Install Bundle from Folder` / `XHermes: Install Bundle`
- `XHermes: Upload Dynamic Library (.so)` / `XHermes: Inspect Library & ELF Symbols`
- `XHermes: Manage Installed Device Apps` / `XHermes: Restart Target App` / `XHermes: Force-Stop Target App`
- `XHermes: Start / Stop Live Device Logs` / `XHermes: Fetch Recent Device Logs`
- `XHermes: Evaluate JS in Target App (Hermes REPL)`
- `XHermes: Export Device Backup (.json)` / `XHermes: Restore Device Backup (.json)`

## Development & Tests

```bash
npm run typecheck
npm run build
npm test
```

## License

GPL-3.0-or-later
