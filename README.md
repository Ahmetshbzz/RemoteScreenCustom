# Remote Screen Custom

Mac ekranını iPhone Safari’den görüntülemek ve kontrol etmek için tek kullanıcılı, kendi sunucunuzda çalışan bir uygulama.

**Swift** ile ScreenCaptureKit ve VideoToolbox üzerinden H.264 üretilir. **Rust**, Tokio ve Axum ile oturumları, WebRTC’yi ve ikili WebSocket yedeğini yönetir. **React** paneli sistem temasını izler.

## Grok Build ile Mac’i telefondan kullanma

[Grok Build](https://x.ai/build) çalıştırdığınız Mac’e Remote Screen Custom’ı kurduğunuzda iPhone Safari’den aynı masaüstünü kontrol edebilirsiniz. Örneğin terminaldeki derlemeyi takip edebilir, bir test hatasını seçip telefonunuza kopyalayabilir ve Mac’te açık bir editörde kodu düzeltebilirsiniz.

Sanal bir Mac kullanıyorsanız grafik oturumuna, uygulama kurma yetkisine, ekran kaydı ve erişilebilirlik izinlerine ihtiyacınız var. Makineyi ve uzak erişim izinlerini kullandığınız ortam sağlar. Proje bağımsızdır ve Grok hesabı gerektirmez.

## Hızlı başlangıç

Sıfır bir Grok Build macOS makinede depo kökünde tek komut yeter:

```sh
./setup.sh
```

Bu komut Mac giriş şifresini ayarlar, ChatGPT (Codex ve Skydive ile), OpenCode, BlackHole 2ch ve Cloudflare tünelini kurar, paneli derler, LaunchAgent’ları yükler ve Ekran Kaydı ile Erişilebilirlik izinlerini açmayı dener. Open Design anahtarı varsa `OPENDESIGN_API_KEY` ile verin; anahtar depoya yazılmaz. Adlandırılmış tünel kimlik bilgileri `~/.cloudflared` içindeyse `screen.example.com` kullanılır, yoksa geçici bir `trycloudflare.com` adresi açılır. Panel parolası `~/Library/Application Support/RemoteScreenCustom/panel-password` dosyasına yazılır.

Yalnızca yerelde denemek için:

```sh
./build.sh
./Start.command
```

Benzersiz bir parola oluşturun ve aynı Mac’te [yerel paneli](http://127.0.0.1:8790) açın. Mac’in ekran kaydı ve erişilebilirlik izinleri gerekir. İnternetten bağlanmadan önce [HTTPS, tünel, ICE ve oturum ayarlarını](realtime/README.md) inceleyin.

- **Görüntü** otomatik kalitede 1920×1200 ve 60 FPS hedefiyle başlar. Sonuç ekran, kodlayıcı ve ağ koşullarına bağlıdır.
- **Trackpad ve pano** ile iki parmak hareketlerini ayarlayabilir, düz metni iki yönde aktarabilirsiniz. **Kopyala** seçimi iki panoya taşır. Mac’te ayrıca kopyalanan metin için tek dokunuşluk bir bildirim görünür.
- **Klavye** Türkçe karakterleri, metin seçimini, düzenlemeyi ve basılı tutarak silmeyi destekler.
- **Mikrofon** isteğe bağlı olarak telefondan Mac’teki BlackHole 2ch girişine ses gönderir. Tanınan dikte düğmelerinde otomatik açmayı panelden etkinleştirebilirsiniz.

Yalnızca kontrol etmeye yetkili olduğunuz cihazlarda kullanın. Oturum sahibi Mac’i kontrol edebilir ve pano metnini okuyabilir.

[Kurulum ve ölçüm rehberi](realtime/README.md) · [Eski yerel deneyler](LEGACY.md) · [MIT lisansı](LICENSE)
