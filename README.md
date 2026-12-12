# XHermes-VSCode (v1.2.5)

**XHermes** Android React Native (Hermes/JSC) Xposed modülü için uzak betik, hedef uygulama, bundle modül paketi (`.zip`/`.xhermes`) ve dynamic library (`.so`) yönetimi sağlayan **Visual Studio Code** uzantısı.

---

## 📌 Özellikler

- **`xhermes://` Sanal Dosya Sistemi (`FileSystemProvider`)**:
  - Android cihazdaki Pre/Post JS betiklerini doğrudan VS Code editöründe (tam IntelliSense, tema ve arama desteğiyle) açın; `Ctrl+S` yaptığınızda değişiklikler anında telefona senkronize edilir.
- **XHermes Activity Bar Görünümleri**:
  - **Connected Devices**: `XHermes-Remote-Server` üzerinden bağlı Android cihazları listeler ve aktif cihaz seçimi sağlar.
  - **Scripts**: Pre/Post betikleri listeler, yeni betik oluşturur, düzenler ve siler.
  - **Dynamic Libraries (`.so`)**: Bilgisayarınızdan `.so` dosyası seçip isteğe bağlı özel ad, yükleme aşaması (`early`, `before_bundle`, `after_bundle`), hedef ABI ve opsiyonel Hermes export adı ile doğrudan telefona yükler; aktif/pasif yapma ve silme işlemlerini destekler.
  - **Modules (Bundles)**: Bilgisayarınızdan `.zip` / `.xhermes` bundle paketlerini seçip doğrudan cihaza kurar; aktif/pasif yapma ve kaldırma işlemlerini destekler.
  - **Target Apps**: Hedef uygulamaların aktiflik durumunu tek tıkla açıp kapatır.
- **Durum Çubuğu & Output Channel**:
  - Bağlı cihaz sayısını alt çubukta canlı gösterir ve tüm bağlantı/senkronizasyon/yükleme olaylarını `XHermes` çıkış kanalına yazar.
- **Güvenli Token Saklama**: `XHERMES_TOKEN` bilgisi VS Code `SecretStorage` içinde saklanır.

---

## 🛠️ Kurulum

### Hazır VSIX Paketi ile
1. [Releases](https://github.com/GokturkA1/XHermes-VSCode/releases) sayfasından güncel `xhermes-vscode-v*.vsix` dosyasını indirin.
2. VS Code içinde **Extensions (`Ctrl+Shift+X`) → `...` → Install from VSIX...** seçeneğiyle paketi kurun.

### Kullanım
1. [XHermes-Remote-Server](https://github.com/GokturkA1/XHermes-Remote-Server) sunucusunu başlatın ve Android XHermes uygulamasından sunucuya bağlanın.
2. VS Code'da `Ctrl+Shift+P` → **`XHermes: Connect to Remote Server`** komutunu çalıştırıp sunucu adresini (örn. `ws://127.0.0.1:8787`) ve token'ı girin.
3. Sol kenar çubuğundaki **XHermes** simgesinden cihazdaki betikleri ve `.so` kütüphanelerini yönetin.

---

## 💻 Geliştirme ve VSIX Paketleme

```bash
npm install
npm run typecheck
npm test
npm run build
npm run package
```

Proje GitHub Actions ([vsix-release.yml](.github/workflows/vsix-release.yml)) ile `v*` etiketlerinde otomatik olarak `.vsix` paketleyip GitHub Release oluşturur.

## 🔗 İlgili Depolar
- [XHermes (Android Xposed Modülü)](https://github.com/GokturkA1/XHermes)
- [XHermes-Remote-Server (XHMP v1 Sunucu & Web UI)](https://github.com/GokturkA1/XHermes-Remote-Server)
