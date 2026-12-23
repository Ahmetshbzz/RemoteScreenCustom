# Remote Screen Custom

Mac ekranını iPhone Safari’den görüntülemek ve kontrol etmek için tek kullanıcılı, kendi sunucunuzda çalışan bir uygulama.

**Swift** ile ScreenCaptureKit ve VideoToolbox üzerinden H.264 üretilir. **Rust**, Tokio ve Axum ile oturumları, WebRTC’yi ve ikili WebSocket yedeğini yönetir. **React** paneli sistem temasını izler.

## Hızlı başlangıç

Mac üzerinde Xcode araçları, Rust 2024 ve Node.js ile çalıştırın.

```sh
./build.sh
./Start.command
```

Benzersiz bir parola oluşturun ve aynı Mac’te [yerel paneli](http://127.0.0.1:8790) açın. Mac’in ekran kaydı ve erişilebilirlik izinleri gerekir. İnternetten bağlanmadan önce [HTTPS, tünel, ICE ve oturum ayarlarını](realtime/README.md) inceleyin.

- **Görüntü** otomatik kalitede 1920×1200 ve 60 FPS hedefiyle başlar. Sonuç ekran, kodlayıcı ve ağ koşullarına bağlıdır.
- **Trackpad ve pano** ile iki parmak hareketlerini ayarlayabilir, düz metni iki yönde aktarabilirsiniz.
- **Klavye** Türkçe karakterleri, metin seçimini, düzenlemeyi ve basılı tutarak silmeyi destekler.
- **Mikrofon** isteğe bağlı olarak telefondan Mac’teki BlackHole 2ch girişine ses gönderir.

Yalnızca kontrol etmeye yetkili olduğunuz cihazlarda kullanın. Oturum sahibi Mac’i kontrol edebilir ve pano metnini okuyabilir.

[Kurulum ve ölçüm rehberi](realtime/README.md) · [Eski yerel deneyler](LEGACY.md) · [MIT lisansı](LICENSE)
