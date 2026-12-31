# Remote Screen Custom

## English

Remote Screen Custom is a single-user, self-hosted remote screen tool for macOS. It lets you view and control any supported Mac from Safari on an iPhone.

**Stack:** Swift captures and encodes the screen with ScreenCaptureKit and VideoToolbox (H.264, and hardware HEVC on supported WebRTC and WebSocket connections). Rust, Tokio, and Axum handle sessions, WebRTC, and binary WebSocket fallback. The panel is built with React and TypeScript.

### Demo

A real local session: Safari on an iPhone Simulator connects to the Mac, shows the live desktop, and types into Terminal.

![Connecting from iPhone Safari, controlling the Mac, and typing in Terminal](docs/media/demo.gif)

[Watch the MP4 demo](docs/media/demo.mp4)

| Connect | Live desktop | Type from the phone |
| :---: | :---: | :---: |
| ![Login screen on iPhone Safari](docs/media/01-login.png) | ![Live Mac desktop on iPhone](docs/media/02-iphone-live.png) | ![Typing into Mac Terminal from the phone keyboard](docs/media/03-iphone-typing.png) |

| Quality | Clipboard | File upload |
| :---: | :---: | :---: |
| ![Performance and quality settings](docs/media/04-iphone-metrics.png) | ![Clipboard and trackpad tools](docs/media/05-iphone-clipboard.png) | ![File upload picker](docs/media/06-iphone-file-picker.png) |

![Mac desktop beside the iPhone Simulator](docs/media/07-desktop-and-iphone.png)

### Quick start

On your Mac, sign in to a desktop session and make sure Xcode is installed. Run the following as your own user, without `sudo`:

```sh
git clone --branch main --depth 1 https://github.com/Ahmetshbzz/RemoteScreenCustom.git && ./RemoteScreenCustom/setup.sh
```

Setup installs the required components, builds the panel, and starts a Cloudflare tunnel and user services. By default, it creates a temporary `trycloudflare.com` address. Grant Remote Screen **Screen Recording** and **Accessibility** permissions in **System Settings → Privacy & Security**.

- Panel address: `~/Library/Application Support/RemoteScreenCustom/public-url`
- Panel password: `~/Library/Application Support/RemoteScreenCustom/panel-password`
- Check the installation without restarting services: `./setup.sh --verify`

By default, setup installs only the components Remote Screen needs, including BlackHole 2ch for microphone audio. To also install ChatGPT, iTerm2, OpenCode, Google Antigravity CLI, and RedButtonQuit, run from the repository root:

```sh
RS_INSTALL_EXTRAS=1 ./setup.sh
```

Use the same flag with `--verify` or `--repair-extras` to check or repair these additional apps. Without the flag, they are neither installed nor checked; any previously installed apps are left unchanged.

For a named Cloudflare tunnel, set `RS_PUBLIC_HOST` to your hostname. See the [detailed guide](realtime/README.md) (Turkish) for more options.

**Security:** This app is for a single user. Always keep remote access behind the password-protected panel and an HTTPS tunnel, and never expose the server directly to the internet. The standalone local launcher (`./Start.command`) uses the fixed local password `808080`; do not expose that instance. Anyone with a valid session can control the Mac and read clipboard text. Use it only on devices you are authorized to control.

### Usage notice

This is an unofficial project and is not affiliated with any cloud provider. Use it only on Macs you own or are authorized to control. A password is required. Prefer a private network, or place Cloudflare Access in front of the tunnel.

Licensed under the [MIT License](LICENSE).

---

## Türkçe

Mac ekranını iPhone Safari’den görüntülemek ve kontrol etmek için tek kullanıcılı, kendi sunucunuzda çalışan bir uygulama.

**Swift** ile ScreenCaptureKit ve VideoToolbox üzerinden H.264 ve desteklenen WebRTC ve WebSocket bağlantılarında donanımlı HEVC üretilir. **Rust**, Tokio ve Axum ile oturumları, WebRTC’yi ve ikili WebSocket yedeğini yönetir. **React + TypeScript** paneli sistem temasını izler; strict tip kontrolü derlemeye dahildir. Tarayıcı için JavaScript varlıkları derleme sırasında oluşturulur.

## Demo

Gerçek bir yerel oturum: iPhone Simulator’daki Safari Mac’e bağlanır, canlı masaüstünü gösterir ve Terminal’e yazar.

![iPhone Safari’den bağlanma, Mac’i kontrol etme ve Terminal’e yazma](docs/media/demo.gif)

[MP4 demoyu izle](docs/media/demo.mp4)

| Bağlan | Canlı masaüstü | Telefondan yaz |
| :---: | :---: | :---: |
| ![iPhone Safari giriş ekranı](docs/media/01-login.png) | ![iPhone’da canlı Mac masaüstü](docs/media/02-iphone-live.png) | ![Telefon klavyesinden Mac Terminal’e yazma](docs/media/03-iphone-typing.png) |

| Kalite | Pano | Dosya yükleme |
| :---: | :---: | :---: |
| ![Performans ve kalite ayarları](docs/media/04-iphone-metrics.png) | ![Pano ve trackpad araçları](docs/media/05-iphone-clipboard.png) | ![Dosya yükleme seçici](docs/media/06-iphone-file-picker.png) |

![Mac masaüstü ve yanında iPhone Simulator](docs/media/07-desktop-and-iphone.png)

## Hızlı başlangıç

Mac’inizde masaüstü oturumunu açın. Xcode kuruluysa depoyu yeni bir dizine indirip kurulumu tek komutla başlatabilirsiniz.

```sh
git clone --branch main --depth 1 https://github.com/Ahmetshbzz/RemoteScreenCustom.git && ./RemoteScreenCustom/setup.sh
```

Depo zaten varsa güncel depo kökünde kendi kullanıcınızla çalıştırın. Komutun başına `sudo` eklemeyin.

```sh
./setup.sh
```

Varsayılan kurulum, mikrofon sesi için gereken BlackHole 2ch dahil yalnızca Remote Screen'in ihtiyaç duyduğu bileşenleri kurar. ChatGPT, iTerm2, OpenCode, Google Antigravity CLI ve RedButtonQuit uygulamalarını da kurmak için depo kökünde şunu çalıştırın:

```sh
RS_INSTALL_EXTRAS=1 ./setup.sh
```

Bu ek uygulamaları denetlemek veya onarmak için `--verify` ya da `--repair-extras` ile aynı değişkeni kullanın. Değişken verilmezse bu uygulamalar kurulmaz ve denetlenmez; önceden kurulmuş olanlara dokunulmaz.

**Kurulum sonucu.** Kurucu eksik bileşenleri listeleyip 2 koduyla çıkar. Panel çalışmaya devam edebilir. `./setup.sh --verify` servisleri yeniden başlatmadan durumu denetler. Yerel ve dış adresten indirilen JavaScript ve CSS dosyalarını derlemeyle karşılaştırır. Temiz bir klonda henüz derleme yoksa iki adresi kurulu panel sürümüne göre denetler. Panel ve tünelin çalıştığını, oturum açılış kayıtlarını ve 2048×1280 modunda 2× ölçeği kontrol eder. WebRTC için kayıtlı STUN veya TURN adreslerinin biçimini denetler. Telefonda bu adreslere erişilebildiğini ayrıca bağlantı sırasında görebilirsiniz. Panel, Ekran Kaydı ve Erişilebilirlik durumunu her denetimde yeniden okur. Yanıt vermeyen eski başlatıcılarda denetim eksik kalır. `./setup.sh --repair-extras` ek uygulama kurucularını yeniden çalıştırır ve doğrulamayı tekrarlar. Open Design yapılandırması yerel dosyalardan kontrol edilir. Hesap oturumları ve RedButtonQuit’in Erişilebilirlik onayı ayrıca gerekebilir.

Yerel imza kimliği kullanılamazsa kurulum uygulamayı değiştirmeden durur. Mevcut imza için giriş anahtar zincirinin açık olması gerekir. Güncellemede ana uygulama ve beş yardımcı programın her biri önceki sürümün imza koşulunu sağlamalıdır. Program dosyalarını değiştirirken bir dosya işlemi hata verirse önceki dosyaları geri yüklemeyi dener. Bu koruma elektrik kesintisini veya servis başlatıldıktan sonraki hataları kapsamaz. Kurulum paneli derler, Cloudflare tünelini ve kullanıcı oturumunda çalışan servisleri başlatır. Yerel adresin ve tünelin yeni derlenen panel sürümünü sunduğunu doğrular. macOS yönetici onayı isterse sistem penceresinden onaylayın. **Sistem Ayarları → Gizlilik ve Güvenlik** bölümünde Remote Screen için Ekran Kaydı ve Erişilebilirlik izinlerini kontrol edin. İzin değişikliğinde macOS uygulamayı yeniden açmanızı isteyebilir.

- **Panel parolası** ilk kurulumda rastgele üretilir ve yalnızca kullanıcının okuyabildiği `~/Library/Application Support/RemoteScreenCustom/panel-password` dosyasına kaydedilir. Güncelleme mevcut parolayı ve hatırlanan cihaz kaydını korur. İlk kurulum parola dosyasını yazdıktan sonra kesilirse sonraki çalıştırma aynı parolayla devam eder. Parola ve doğrulama kaydı uyuşmazsa kurucu program dosyalarını değiştirmeden durur. Yeni bir parola için kurulum ortamında `RS_PANEL_PASSWORD` belirleyin. Parola veya tünel adresi değişirse yeniden giriş gerekir.
- **Mac giriş parolası** varsayılan olarak korunur. Kurulumun bunu değiştirmesini yalnızca açıkça istediğinizde `RS_MAC_PASSWORD` tanımlayın.
- **Mevcut Cloudflare tüneli** için kurucu önce `~/Library/Application Support/RemoteScreenCustom/tunnel.token` dosyasını arar. Bu dosyayla çalışan tüneli yeniden başlatmaz. Yeni Mac’te aynı tüneli kullanmak için `RS_TUNNEL_TOKEN_FILE` ile depo dışındaki token dosyasını belirtin. Cloudflare tarafında alan adı önceden `http://127.0.0.1:8791` adresine yönlendirilmiş olmalıdır. Farklı bir alan adı için `RS_PUBLIC_HOST` kullanın. Aynı tüneli iki farklı masaüstüne eşzamanlı bağlamayın.
- **Panel adresi** `~/Library/Application Support/RemoteScreenCustom/public-url` dosyasındadır. Adlandırılmış tünel kullanıyorsanız alan adını `RS_PUBLIC_HOST` ile belirtin; sonraki kurulumlar önceden kaydedilmiş özel alan adını korur. Diğer durumda geçici bir `trycloudflare.com` adresi kullanılır. Tünel yeniden başlatılınca adres değişebilir. Gözetim servisi yeni adresi algılar ve paneli bu adresle yeniden başlatır.
- **RedButtonQuit** yalnızca `RS_INSTALL_EXTRAS=1` ile, masaüstü oturumu doğrulanınca ve panel derlenmeden önce kurulur ve her oturum açılışında başlar. İlk kullanımda Sistem Ayarları → Gizlilik ve Güvenlik → Erişilebilirlik bölümünden RedButtonQuit’e izin verin. Varsayılan ayarda kırmızı düğmeyle son pencereyi kapatınca uygulama sonlanır. Remote Screen kapsam dışıdır. Yalnız bu adımı tekrarlamak için depo kökünde `bash bootstrap/install-redbuttonquit.sh` çalıştırın.
- **BlackHole 2ch** ses aktarımı için varsayılan olarak kurulur. **Ek uygulamalar** yalnızca `RS_INSTALL_EXTRAS=1` ile kurulur; bunlar ChatGPT, OpenCode, Google Antigravity CLI ve iTerm2'dir. Ek kurulumlardan biri başarısız olursa panel çalışmaya devam eder. BlackHole olmadan sanal ses aktarımı kullanılamayabilir. RedButtonQuit son pencere kapanınca uygulamayı kapatır. Remote Screen hariç tutulur. RedButtonQuit için Erişilebilirlik iznini kullanıcı verir.

Ek uygulamaları kurduysanız Antigravity CLI ilk açılışta Google hesabıyla giriş ister. Mevcut OpenCode `AGENTS.md` dosyanız korunur. Open Design anahtarı için `OPENDESIGN_API_KEY` veya `OPENDESIGN_API_KEY_FILE` sağlayabilirsiniz. Bu değerler sağlanmazsa GitHub CLI, erişim yetkiniz varsa `REMOTE_SCREEN_OPENDESIGN_KEY` GitHub Actions depo değişkeninden anahtarı almayı dener. API anahtarlarını Actions depo değişkenlerinde saklamayın; kendi anahtarınızı depo dışındaki bir dosyada tutun.

İlk kurulumda Xcode kontrolünden sonra oturumdaki kullanıcının dil listesinde Türkçe ilk sıraya alınır, Türkçe Q seçilir ve Dock otomatik gizleme kapatılır. Diğer diller ve klavyeler korunur. Dil değişikliğinin tamamlanması için oturumu kapatıp yeniden açın. Sonraki kurulumlar bu üç tercihi değiştirmez.

Panel önce WebRTC dener. TURN yapılandırılmamışsa doğrudan bağlantı kurulamadığında WebSocket üzerinden görüntü aktarımına dönebilir. Kısıtlı ağlarda WebRTC için Cloudflare TURN kullanabilirsiniz. İlk satırında anahtar kimliği, ikinci satırında gizli anahtar olan dosyayı depo dışında saklayın ve `RS_TURN_FILE="$HOME/turn.secret" ./setup.sh` çalıştırın. Kurulum dosyayı kullanıcıya özel izinlerle kopyalar. Mevcut TURN dosyası yeni bir dosya belirtilmedikçe korunur. TURN yapılandırılmışsa yalnız WebRTC kullanılır.

Kurulum, desteklenen Mac'lerde her panel açılışında ana ekranı **2048×1280 Retina piksel** moduna (1024×640 mantıksal, 2×) getirir. Bu mod bulunamazsa mevcut ekran korunur; yazılım yapay olarak görüntüyü büyütmez. Ekran modunu değiştirmemek için `RS_DISPLAY_MODE=keep ./setup.sh` kullanın. Yeni tarayıcıda H.265 tercih edilir. Destek yoksa H.264 denenir. Otomatik kalite tavanı 2048×1280'dür. **Ölçüm** bölümünden codec ve çözünürlük ayrı seçilebilir, ayarlar Safari kapatılıp açıldığında da korunur. Netlik öncelikli H.265 seçiminde tarayıcı yalnız düşük HEVC seviyesi önerirse ve H.264 destekliyorsa panel H.264 ile tam çözünürlüğü hedefler. Düşük profili de kabul etmek için **H.265 · Düşük profil dahil** seçilebilir. Bu durumda 1200×750 / 30 FPS sınırı uygulanabilir. Aktif çözünürlük ölçümde gösterilir, tavan etiketiyle karıştırılmamalıdır. Yazarken kısa aralarda kodlayıcı 400 ms boyunca ek karelerle etkin tutulur. Durgun ekran için 4, 6, 8 veya 10 FPS seçilebilir. Küçük ekran değişikliklerinde ilk kare hemen kodlamaya alınır. Ardışık küçük güncellemelerde son kare yaklaşık 67 ms aralıkla kodlamaya alınır. Kaydırma bitince normal görünümde 50 ms sonra, sınırlı bit hızında yakınlaştırılmış bölgeyi netleştirirken 75 ms sonra bir ek kare hedeflenir. Büyük değişikliklerde hareket hızı korunur. Kodlayıcı geçici olarak meşgulse son değişen kare ilk uygun aktif tikte yeniden denenir; boşta tekrar sınırı yeni görüntüyü geciktirmez.

**Açık sekmede güncelleme.** Panel her yeniden bağlantıda sunucudaki JavaScript ve CSS sürümlerini karşılaştırır. Yeni bir sürüm varsa **Yenile** düğmesi görünür. Yazarken veya dosya aktarırken bildirim gizlenir. Sekme kendiliğinden yenilenmez.

**Yeniden başlatma.** Panel ve tünel, macOS kullanıcı oturumu açıldığında başlar. Panel giriş sayfasını sunarken ekranı hazırlar ve yakalama öncesinde çözünürlüğü yeniden kontrol eder. Kayıtlı cihazın oturumu geçerliyse açık sekme bağlantı kesildiğinde hemen kontrol yapar. Bağlantı kurulamazsa görünür sekmede denemeler arasındaki bekleme ilk üç dakika en fazla 2 saniyedir, sonrasında 5 saniyeye kadar çıkar. Ağ istekleri ve WebRTC bağlantısı ayrıca zaman alır.

Açılış gecikmesini incelemek için `~/Library/Application Support/RemoteScreenCustom/panel.log` içindeki `init_ms` (sunucunun kendi hazırlığı), `[display]` satırındaki `elapsed_ms` (ekran denetimi), `capture_spawn_ms` (ekran ve TURN hazırlığı dahil yakalama sürecinin başlatılması) ve `offer_to_connected_ms` (WebRTC teklifinden bağlantıya kadar geçen süre) değerlerini kontrol edin. Bazı aşamalar eşzamanlı çalışır. Bu değerlerin toplamı telefonda ilk kareyi görme süresini vermez.

**İlk kare ve geri dönüş.** Ölçüm → Teknik ayrıntılar bölümünde ilk canlı kare süresi, kontrol bağlantısının başlatılmasından tarayıcıdaki ilk canlı görüntüye kadar ölçülür. Hazırlık, SDP ve görüntü süreleri sırasıyla bağlantı ayarlarının alınmasını, WebRTC teklifine yanıt gelmesini ve ilk karenin sunulmasını kapsar. Sekmeye dönüş, açık bağlantının yeniden etkinleştirilmesinden ilk canlı kareye kadar geçen süredir. Mac kaydında `turn_wait_ms` TURN için beklemeyi gösterir. `answer_ready_ms` ve `offer_to_first_rtp_ms` teklifin alınmasından yanıtın hazırlanmasına ve ilk görüntü paketlerinin gönderilmesine kadar geçen sürelerdir.

**Gecikme ölçümü.** Gidiş dönüş alanı önce görüntü bağlantısının ICE ölçümünü, bu yoksa güncel DataChannel (DC) ölçümünü, o da yoksa WebSocket (WS) ölçümünü gösterir. WS, WebRTC oturumunda sinyalleşme yolunu ölçer. Görüntü kalitesi bu değere göre düşürülmez. Teknik ayrıntılarda üç değer ayrı gösterilir. Giriş kanalı seçilirken güncel ölçümlerde DataChannel gecikmesi WebSocket’ten 15 ms’den fazla yüksekse WebSocket korunur. İlk tuş ölçüm beklemez. Mac, klavye düzenini bağlantı hazırlanırken önceden yükler ve her komutta değişiklikleri kontrol eder. WebRTC bağlantısı henüz başlamadan zaman aşımına uğrarsa güncel WebSocket görüntüsü ve aynı kanaldaki yazı oturumu korunur. Bu özellik yalnız WebSocket yedeği açıkken geçerlidir. WebSocket üzerinden başlayan kontrol güvenli, sıralı bir onaydan sonra WebRTC'ye geçebilir; aktif giriş sırasında geçiş ertelenir. Tık → renk, komut yollamadan ilk algılanan görüntü değişimine kadar süreyi bildirir (uygulama animasyonu ve ağ etkili olabilir). Yalnız bu test başlatıldığında native yakalama, kodlama, RTP ve tarayıcı sunum aşamaları sayısal sürelerle eşleştirilir; ekran içeriği, tıklama koordinatları veya IP adresleri teşhise yazılmaz.

Sıfırlanan bir Mac'te aynı depoyu klonlayıp `./setup.sh` çalıştırın. Hesap girişleri, panel parolası, Cloudflare kimlik bilgileri ve macOS izinleri güvenlik nedeniyle depoya eklenmez; yeni makinede gerekenleri yeniden yetkilendirin.

Yalnızca yerelde denemek için:

```sh
./build.sh
./Start.command
```

Panel parolası `808080` olur. Aynı Mac’te [yerel paneli](http://127.0.0.1:8790) açın. Mac’in ekran kaydı ve erişilebilirlik izinleri gerekir. İnternetten bağlanmadan önce [HTTPS, tünel, ICE ve oturum ayarlarını](realtime/README.md) inceleyin.

- **Bilgisayar ve tablet** için Mac görüntüsüne tıklayın. Fare hareketi, sağ tık, çift tık, basılı sürükleme ve iki eksende tekerlek veya trackpad kaydırması desteklenir. Dokunmatik ekran hareketleri aynı cihazda kullanılabilir. Destekleyen tarayıcılarda **Tam ekran** düğmesi görünür.
- **Fiziksel klavye** görüntü odaktayken çalışır. Shift + Esc ile odağı bırakın. Ctrl veya ⌘ ile A, C, X, V, Z, Y, F, S, B, I, U ve Shift + Z Mac kısayollarına çevrilir. Ctrl + V Mac panosunu kullanır. Yerel panodaki metin için panelin yapıştır komutunu kullanın.
- **Hassas tık:** Köşeden başlayıp tek sürüklemeyle karşı köşeye ulaşabilirsiniz. Kısa hareketler ince ayar yapar, uzun hareketler hedefi görünür kenara kadar taşır. Kenara 18 piksel kala hedef kenara ulaşabilir. Köşeler dışında hızlı dikey sürükleme sayfayı kaydırır. İnce ayar için kısa süre basılı tutup hedefi 3× büyüteçte ayarlayın. Parmağınızı kaldırınca tek tık gönderilir. Büyüteç parmağınızdan uzakta kalır. İkinci parmak, iptal ve yerleşim kayması tıklamayı iptal eder. Normal moda dönmek için Hassas düğmesine yeniden dokunun.
- **Dokunmatik kaydırma:** küçük parmak hareketleri doğrusal aktarılır; tıklama eşiği kaydırmada sıçrama yaratmaz ve yakınlaştırınca hassasiyet dengelenir. Yavaş hareket doğrusal kalır, hızlı fiske daha uzağa gider ve bırakıldığında doğal ivmeyle yavaşlar; yeni temas ivmeyi hemen keser. Varsayılan hassasiyet 2,5. Trackpad ve pano menüsünden değiştirebilirsiniz.
- **Trackpad** üzerinde tarayıcının ilettiği kıstırma hareketi veya Ctrl + tekerlek yakınlaştırır. Yakınken Alt + kaydırma görüntüyü taşır. Ctrl + yön tuşları masaüstlerini ve pencere görünümünü yönetir. İşletim sistemi bazı hareketleri veya kısayolları yakalarsa **Trackpad ve pano** menüsündeki masaüstü ve pencere düğmelerini kullanın.
- **Ölçüm → 1:1 piksel** geçerli video karesini ekranın piksel yoğunluğuna göre büyütür. Kare zaten ekrandan küçükse tam görünümü korur.
- **Görüntü** otomatik kalitede 2048×1280 ve 60 FPS hedefiyle başlar. Sonuç ekran, kodlayıcı ve ağ koşullarına bağlıdır.
- **Dosya aktarımı:** panel başlığındaki dosya simgesi işletim sisteminin doğal dosya seçicisini açar; cihazın sunduğu dosya, fotoğraf ve kamera seçeneklerini kullanın. Aktarım bildiriminde ilerleme görünür; ekran kontrolü açık kalır. Dosyalar orijinal baytlarıyla masaüstüne yazılır (dosya başına 64 MB, aynı isimde otomatik numaralandırma; hiçbir dosyanın üzerine yazılmaz). Tarayıcı destekliyorsa ekran alanına dosya bırakmak/yapıştırmak da mümkündür.
- **Trackpad ve pano** ile iki parmak hareketlerini ayarlayabilir, düz metni iki yönde aktarabilirsiniz. **Kopyala** seçimi iki panoya taşır. Tarayıcı izin verirse Mac’te kopyalanan metin otomatik aktarılır; Safari’de kopyalama dokunuşunun geçerli kullanıcı etkileşimi sürüyorsa ayrıca dokunmak gerekmeyebilir. Safari izin vermezse bildirimden aktarabilirsiniz.
- **Sağ tık** için iki parmakla aynı anda kısa dokunun. Hedefe bir parmağınızı koyup kısa bir aradan sonra diğeriyle yanına dokunursanız sağ tık ilk parmağın altında açılır. İki hızlı tek parmak dokunuşu çift tık gönderir. Normal modda ikinci dokunuşu kaldırmadan sürükleyerek metin seçimini genişletin. Parmağınızı kaldırınca fare tuşu bırakılır. Görüntüyü 10×’e kadar büyütebilirsiniz.
- **Seçimi sürdürmek** için normal modda 400 ms basılı tutup sürükleyin. Parmağınızı kaldırıp yeniden sürükleyebilirsiniz. Kısa bir dokunuş veya **Bırak** düğmesi fare tuşunu bırakır. Arka plana geçince seçim tutma sona erer.
- **Klavye** Türkçe karakterleri, metin seçimini, düzenlemeyi ve basılı tutarak silmeyi destekler. Paneldeki pano düğmesiyle tek satırlık metin eklediğinizde, destekleyen Mac alanlarında imleç konumu ve eklenen metin kontrol edilir. Metin uyuşmazsa gönderim durur ve taslağı kopyalayabilirsiniz. Mac doğrulama sunmuyorsa panel uyarı gösterir ve bekleyen Enter komutunu iptal eder. Birden fazla karakteri silerken veya değiştirirken panel, destekleyen Mac alanlarında seçilecek metni doğrular. Bu sırada yazdıklarınız sırada bekler. Hedef değişirse ya da yanıt gelmezse paneldeki taslağı **Kopyala** ile alıp doğru alana yeniden dokunabilirsiniz. Alan değişikliği, klavyenin kapatılması veya bağlantının kesilmesi taslağı temizler. Gizli yazımda taslak tutulmaz.
- **Mikrofon** isteğe bağlı olarak telefondan Mac’teki BlackHole 2ch girişine ses gönderir. Tanınan dikte düğmelerinde otomatik açmayı panelden etkinleştirebilirsiniz. Hoparlör ve mikrofon için elle yaptığınız seçimler bu tarayıcıda ayrı ayrı saklanır. Mikrofonu açık bırakırsanız, panel yeniden bağlandığında tarayıcı izni varsa ses iletimi otomatik başlayabilir. Arka planda iletim durur.

Yalnızca kontrol etmeye yetkili olduğunuz cihazlarda kullanın. Oturum sahibi Mac’i kontrol edebilir ve pano metnini okuyabilir.

### Kullanım notu

Bu, resmi olmayan bir projedir ve hiçbir bulut sağlayıcısıyla bağlantısı yoktur. Yalnızca sahibi olduğunuz veya kontrol etmeye yetkili olduğunuz Mac bilgisayarlarda kullanın. Parola zorunludur. Özel bir ağ kullanın ya da tünelin önüne Cloudflare Access ekleyin.

[Kurulum ve ölçüm rehberi](realtime/README.md) · [MIT lisansı](LICENSE)
