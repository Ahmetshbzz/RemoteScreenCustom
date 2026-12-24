# Remote Screen Custom

Mac ekranını iPhone Safari’den görüntülemek ve kontrol etmek için tek kullanıcılı, kendi sunucunuzda çalışan bir uygulama.

**Swift** ile ScreenCaptureKit ve VideoToolbox üzerinden H.264 ve desteklenen WebSocket bağlantılarında donanımlı HEVC üretilir. **Rust**, Tokio ve Axum ile oturumları, WebRTC’yi ve ikili WebSocket yedeğini yönetir. **React** paneli sistem temasını izler.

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

- **Bilgisayar ve tablet** için Mac görüntüsüne tıklayın. Fare hareketi, sağ tık, çift tık, basılı sürükleme ve iki eksende tekerlek veya trackpad kaydırması desteklenir. Dokunmatik ekran hareketleri aynı cihazda kullanılabilir. Destekleyen tarayıcılarda **Tam ekran** düğmesi görünür.
- **Fiziksel klavye** görüntü odaktayken çalışır. Shift + Esc ile odağı bırakın. Ctrl veya ⌘ ile A, C, X, V, Z, Y, F, S, B, I, U ve Shift + Z Mac kısayollarına çevrilir. Ctrl + V Mac panosunu kullanır. Yerel panodaki metin için panelin yapıştır komutunu kullanın.
- **Trackpad** üzerinde tarayıcının ilettiği kıstırma hareketi veya Ctrl + tekerlek yakınlaştırır. Yakınken Alt + kaydırma görüntüyü taşır. Ctrl + yön tuşları masaüstlerini ve pencere görünümünü yönetir. İşletim sistemi bazı hareketleri veya kısayolları yakalarsa **Trackpad ve pano** menüsündeki masaüstü ve pencere düğmelerini kullanın.
- **Görüntü** otomatik kalitede 1920×1200 ve 60 FPS hedefiyle başlar. Sonuç ekran, kodlayıcı ve ağ koşullarına bağlıdır.
- **Trackpad ve pano** ile iki parmak hareketlerini ayarlayabilir, düz metni iki yönde aktarabilirsiniz. **Kopyala** seçimi iki panoya taşır. Tarayıcı izin verirse Mac’te kopyalanan metin otomatik aktarılır. Safari dokunma gerektirirse bildirimden aktarabilirsiniz.
- **Sağ tık** için iki parmakla aynı anda kısa dokunun. Hedefe bir parmağınızı koyup kısa bir aradan sonra diğeriyle yanına dokunursanız sağ tık ilk parmağın altında açılır. İki hızlı tek parmak dokunuşu çift tık gönderir. Görüntüyü 10×’e kadar büyütebilirsiniz.
- **Seçimi sürdürmek** için normal modda 400 ms basılı tutup sürükleyin. Parmağınızı kaldırıp yeniden sürükleyebilirsiniz. Kısa bir dokunuş veya **Bırak** düğmesi fare tuşunu bırakır. Arka plana geçince seçim tutma sona erer.
- **Klavye** Türkçe karakterleri, metin seçimini, düzenlemeyi ve basılı tutarak silmeyi destekler.
- **Mikrofon** isteğe bağlı olarak telefondan Mac’teki BlackHole 2ch girişine ses gönderir. Tanınan dikte düğmelerinde otomatik açmayı panelden etkinleştirebilirsiniz. Hoparlör ve mikrofon için elle yaptığınız seçimler bu tarayıcıda ayrı ayrı saklanır. Mikrofonu açık bırakırsanız, panel yeniden bağlandığında tarayıcı izni varsa ses iletimi otomatik başlayabilir. Arka planda iletim durur.

Yalnızca kontrol etmeye yetkili olduğunuz cihazlarda kullanın. Oturum sahibi Mac’i kontrol edebilir ve pano metnini okuyabilir.

[Kurulum ve ölçüm rehberi](realtime/README.md) · [Eski yerel deneyler](LEGACY.md) · [MIT lisansı](LICENSE)
