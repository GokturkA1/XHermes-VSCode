# XHermes-VSCode

**XHermes** Android React Native (Hermes/JSC) Xposed modülü için uzak geliştirme ve betik yönetimi sağlayan **Visual Studio Code** uzantısı.

## Özellikler (Planlanan)
- **XHMP v1 (JSON-RPC 2.0 / WebSocket)** protokolü ile `XHermes-Remote-Server` üzerinden Android cihazlara bağlanma
- `xhermes://` sanal dosya sistemi (`FileSystemProvider`) ile telefondaki Pre/Post JS betiklerini doğrudan VSCode editöründe düzenleme ve anında senkronize etme
- Kenar çubuğu (TreeView) ile bağlı cihazları, hedef paket konfigürasyonlarını ve betikleri yönetme
- Canlı log ve olay akışı için hazır OutputChannel altyapısı
