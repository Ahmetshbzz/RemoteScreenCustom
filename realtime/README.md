# Remote Screen · kurulum ve kullanım

## Başlatma

Sıfır bir Mac’te her şeyi tek seferde kurmak için depo kökünde `./setup.sh` çalıştırın. Varsayılan kurulum paneli, tüneli, gözetim servisini ve BlackHole 2ch uygulamasını hazırlar. RedButtonQuit, iTerm2, ChatGPT, OpenCode ve Google Antigravity CLI (agy) yalnızca `RS_INSTALL_EXTRAS=1 ./setup.sh` ile kurulur. Varsayılan olarak Mac giriş parolası ve varsa panel parolası korunur.

Yalnızca paneli derleyip yerelde açmak için Swift ve ScreenCaptureKit içeren Xcode araçları, Rust 2024 araç zinciri, Node.js ve npm gerekir (TypeScript kaynak testleri için Node 24.12 veya üzeri). Depo kökünde çalıştırın.

```sh
./build.sh
./Start.command
```

Derleme React/TypeScript panelini `tsc --noEmit` ile strict denetler, ardından esbuild ile tarayıcının çalıştıracağı JavaScript paketini ve ses worklet varlıklarını yerelde oluşturup Rust ikilisine gömer. Panel çalışma sırasında CDN kullanmaz. Kaynak değiştiğinde yeniden derleyin. İlk çalıştırmada yapı eksikse Start.command derlemeyi de başlatır. Sunucu ve yardımcı programın target içindeki göreli konumlarını koruyun.

Panel parolası `808080` olur. Yerel adres http://127.0.0.1:8790 yalnızca aynı Mac’te açılır. macOS Ekran Kaydı ve Erişilebilirlik izinlerini denetler. İzin yoksa canlı oturum başlamaz. Terminalde Ctrl+C sunucuyu durdurur.

Mevcut tünelin portunu korumak için sunucuyu boş ve eşleşen bir portta RS_PORT ortam değişkeniyle başlatabilirsiniz. Sunucu her durumda yalnızca loopback üzerinde dinler.

## iPhone ve uzak ağ

1. Ayrı bir Cloudflare Tunnel ana makine adını Mac'teki http://127.0.0.1:8790 servisine yönlendirin. Mevcut çalışan yönlendirmeyi koruyun. Host başlığını değiştirmeyin. Önbelleği kapatın ve WebSocket yükseltmesine izin verin.
2. Sunucunun ortamında RS_ORIGIN değerini yalnızca izin verilen tam HTTPS kökeni olarak ayarlayın. Yol, port veya sondaki eğik çizgi kabul edilmez. Uzak kullanım için geçerli bir RS_AUTH_FILE veya RS_PANEL_PASSWORD gerekir. Bu sürüm kendisi tünel açmaz.
3. RS_ICE isteğe bağlı bir JSON dizisidir. Her nesnede urls (dizi), username ve credential (dizge) bulunur. STUN için son iki alan boş dizgedir. Uzak kullanım için STUN ile kısa ömürlü TURN kullanıcı bilgilerini birlikte sağlayın. Varsayılan boş liste yalnızca host adaylarını kullanır. Kimlik bilgilerini sunucu başlatılmadan önce güvenli bir kaynaktan yükleyin. Değerleri koda veya Git'e koymayın. Her iki eş aynı listeyi kullanır ve giriş yapan istemci bu değerleri alır. Sağlayıcının kalıcı API anahtarını kesinlikle vermeyin. RS_ICE içindeki sabit bilgiler otomatik yenilenmez.

   Cloudflare TURN için RS_AUTH_FILE ile aynı dizinde yalnızca sahibinin okuyabildiği bir `turn.secret` dosyası kullanın (chmod 600). İlk satıra TURN anahtar kimliğini, ikinci satıra gizli anahtarı yazın. Dosyayı Git dışında tutun. Mac bir saatlik geçici bilgiler alır ve aynı doğrulanmış oturumda 10 dakikaya kadar yeniden kullanır. Tarayıcı UDP, TCP ve TLS kullanabilir. Bu dosya varken sunucu /video yolunu kapatır. Doğrudan bağlantı ve TURN ilk denemede birlikte kullanılabilir. İlk görüntü hiç gelmezse sonraki RTC denemesinde mevcut TURN adaylarına öncelik verilir. Çalışan bir akış kesildiğinde yeni ağda doğrudan bağlantı ve TURN yeniden birlikte denenir. Cloudflare Anycast bağlantı noktasını seçer. Teknik ayrıntılardaki ilk TURN adayı ve ICE bağlantısı süreleri aynı başlangıçtan ölçülür. İlk TURN adayının bulunması, seçildiği anlamına gelmez. Kullanılan bağlantı “Görüntü ICE yolu” satırındadır. TURN trafiği ücret doğurabilir.
4. Start.command dosyasını bu ortamdan çalıştırın. iPhone Safari’de izin verilen HTTPS kökenini açın. Oturum açınca WSS üzerinden SDP yanıtı bekletilmeden gönderilir ve iki taraf da ICE adaylarını buldukça paylaşır. WebRTC medya bağlantısı doğrudan veya TURN üzerinden kurulur. Standart HTTP tüneli WebRTC UDP rölesi sağlamaz.
5. Görüntü önce WebRTC ile açılır. Tarayıcı ICE adaylarını buldukça kontrol kanalından Mac’e gönderir. Her denemede ilk kare için 12 saniye beklenir. Yalnızca `turn.secret` yoksa ve `RS_RTC_ONLY=1` ayarlanmamışsa (setup.sh bu ayarı yalnızca TURN dosyası varsa etkinleştirir), WebRTC desteklenmediğinde veya yeniden denemeler tükendiğinde WebCodecs destekli tarayıcıda WebSocket video yedeği açılır. Doğrudan bağlantı kurulamayan ağlarda WebRTC için TURN gerekir.
6. Safari arka plana geçince, resim içinde resim etkin değilse, görüntü iletimi ve kodlama duraklar; sürükleme bırakılır ve mikrofon kapanır. Video oynarken önizleme açık sekmenin belleğinde periyodik olarak yenilenir. Geçici bağlantı kaybında da canlı görüntü dönene kadar en çok 45 saniye gösterilir. Geri dönüşte yeni anahtar kare istenir. Canlı kare gelince geçici görüntü silinir ve giriş açılır. Sekme tamamen kapanırsa görüntü saklanmaz. Dokunmatik cihazlarda 30 saniyeden, diğerlerinde 12 saniyeden kısa dönüşlerde panel mevcut bağlantıyı uyandırmayı dener. Bağlantı kapanmışsa HttpOnly çerezini doğrulayarak tekrar bağlanır. Geçici ağ kesintisinde artan aralıklarla tekrar dener. Yakınlaştırma ve görünüm korunur. Safari eski bağlantıyı kapatmadan donarsa ve altı saniye boyunca bağlantı sinyali veya kullanıcı girdisi gelmezse aynı doğrulanmış oturum eski bağlantıyı devralabilir. Yeni bağlantı açılmadığı sürece sessizlik tek başına devre neden olmaz. Aktif resim içinde resim bağlantısı uzun arka plan dönüşünde de mümkünse aynı medya bağlantısıyla devam eder. Parolayı tarayıcıya kaydetmez. İptal edilen veya süresi dolan oturum için yeniden giriş gerekir.

[Cloudflare TURN](https://developers.cloudflare.com/realtime/turn/) · [WebSockets](https://developers.cloudflare.com/network/websockets/) · [SCStream kare aralığı](https://developer.apple.com/documentation/screencapturekit/scstreamconfiguration/minimumframeinterval)

## Akış ve denetim

- Canlı yürütme yolu Swift yardımcıları, Rust sunucusu ve React/TypeScript panelinden oluşur; kare aktarımında Python sunucusu veya JPEG kullanılmaz.
- SCStream ana ekranı en boy oranını koruyarak NV12 olarak alır. İlk hedef 2048×1280 ve 1/60 saniye. Değişen ekran kareleri gecikmeden (60 FPS’ye kadar) gönderilir. Dokunmatik cihazda kayıtlı tercih yoksa Otomatik seçilir. WebRTC bağlantısında görüntü durgunken ve kullanıcı yazı yazmıyorken yaklaşık 8 saniye sonra tekrar hedefi 4 FPS’den 2 FPS’ye iner. Hareket ve giriş kareleri bu sınırı beklemez. Sabit FPS seçilirse otomatik geçiş uygulanmaz. Ölçüm panelinden 4, 6, 8 veya 10 FPS seçilebilir; tercih tarayıcıda saklanır ve bağlantıyı kesmeden yakalama ritmine uygulanır. Linux X11 sürümü bu macOS özelliğini sunmaz. Tek bir görsel değişim özdeş karelerin hızını yükseltmez. Son girişten sonraki 250 ms boyunca küçük değişimler de hemen gönderilir. Giriş ve anlamlı görüntü değişiminde tam hız geri gelir. ScreenCaptureKit yeni fakat görsel olarak aynı kareleri üretse de hafif NV12 parlaklık/renk örneklemesi bunları ayırır. Küçük değişimler en geç sıradaki tam kare tekrarında gösterilir ve kullanıcı girdisinde bekletilmez. Performans paneli hedef ritmi ve gerçek kodlanan/sunulan FPS’yi ayrı gösterir. Kuyruk derinliği beş, kodlayıcıya aynı anda verilen kare sayısı en fazla ikidir. VideoToolbox doğrudan piksel tamponu alır. Gerçek zamanlı H.264, kapalı kare yeniden sıralaması ve tam hızda yaklaşık bir saniyelik, durgun görüntüde en fazla dört saniyelik anahtar kare aralığı kullanılır. Donanım oturumu kurulamazsa VideoToolbox yazılım kodlayıcısı denenir.
- Rust, Swift yardımcısını yalnızca doğrulanmış kontrol bağlantısı için başlatır. stdout üzerinde big-endian u32 uzunluk, ardından beş u32 alan ve bir Annex B erişim birimi taşınır. Alanlar sırasıyla görüntü yaşı ve kodlama süresi (µs), bayraklar (bit 0 donanım, bit 1 HEVC, bit 2 anahtar kare), PTS (µs, alt 32 bit) ve atlanan kaynak karesidir. stdin komutları görüntü içermez.
- WebRTC, tarayıcının gerçek SDP teklifinde HEVC Main/Main-tier/SRST ve uyumlu seviye varsa macOS donanım kodlayıcısını H.265 olarak seçer. Safari H.265 teklifinde fmtp satırı yoksa seviye 3.1 varsayılır. Safari seviye 3.1 teklifinde (level-id 93; 4.0/4.1 de güvenli düşük profili kullanır) kaynak en fazla 1200×750, 30 FPS ve 4,5 Mb/s hedefiyle sınırlanır; VPS/SPS seviyeleri RTP öncesi doğrulanır. Netlik önceliğinde bu sınırlamadan kaçınmak için teklif edilmişse H.264 kullanılır. Seviye 5 ve üzeri 2048×1280/60 hedefini korur. Destek yoksa H.264 kullanılır; anlaşılmış HEVC kodlayıcısı veya RTC akışı başarısız olursa bir kez H.264 WebRTC ile yeniden bağlanır. Geçici RTC hataları için ayrıca tek yeniden deneme yapılır; bütçe yalnız 45 saniye kesintisiz RTC sunumundan sonra yenilenir. TURN varsa yalnız WebRTC ile yeniden denenir. TURN yoksa kurulum WebSocket yedeğine izin verir. Linux yakalayıcısı H.264 olarak kalır. Bağlantı ikili WebSocket’e geçtiğinde panel WebCodecs desteğini sorgular. Uyumlu istemcilerde VideoToolbox donanımlı HEVC Main denenir. Donanım kodlayıcısı yoksa veya tarayıcı çözemezse H.264 kullanılır. WebCodecs yapılandırması donanımlı çözmeyi tercih eder; tarayıcı tercihi reddederse aynı biçimi varsayılan çözücüyle bir kez yeniden dener. Bu tercih fiziksel iPhone'da donanımın kullanıldığını kanıtlamaz. Performans panelinde Mac kodlayıcısı ve telefon çözücüsü ayrı görünür; RTC, tarayıcı bildiriyorsa çözücü verimliliği bilgisini gösterir. Ölçüm panelinde ilk çözülen kareden itibaren etkin biçim görünür. Yerel kodlayıcı testi için derlemeden sonra depo kökünde `python3 realtime/bench.py --hevc` çalıştırın.
- Tokio watch en son kareyi tutar. Sıra boşluğunda bağımlı kareler sonraki IDR'ye kadar atılır. WebRTC PLI ile yenileme isteyebilir. RTP 90 kHz saati kaynak zamanından türetilir. Bir RTC karesinin gönderimi 350 ms içinde ilerlemezse eski akış bırakılır, mevcut WebSocket yedeği taze senkron kareyle denenir. Safari WebRTC akışını playsinline video ile oynatır.
- Güvenilir, sıralı DataChannel ilk komutta hazırsa giriş buradan geçer. Diğer durumda kontrol WebSocket’i kullanılır. Komut sırasını korumak için oturum içinde gelişigüzel yol değiştirilmez. Sürükleme başlangıç, hareket ve bırakma olaylarından oluşur. Üç saniye hareketsizlikte güvenlik amaçlı bırakılır. Kaydırma piksel tabanlıdır. İki parmakla yerel yakınlaştırma, yakın planda tek parmakla gezinme, Türkçe metin, IME ve basılı silme desteklenir.
- Yazarken son tuşun ardından ilk 100 ms boyunca tekrarlar yaklaşık 30 Hz, ardından 400 ms dolana kadar 10 Hz hedeflenir. Kaydırma başladığında yazma tekrarları kesilir ve küçük değişiklikler hemen iletilir. Klavye açıkken okumaya dönüldüğünde de otomatik durgun hız çalışır.
- WebRTC ile en az 1,5× yakınlaştırmada bit hızı hedefi %100’ün altına düştüğünde, görünüm 180 ms sabit kalırsa panel Mac’e görünen dikdörtgeni bildirir. Mac donanım kodlayıcısına giden karede görünür alanı ve her kenarda ekran boyutunun %5’i kadar payı korur. Yalnızca dışarıdaki parlaklık ayrıntılarını azaltır. Kaydırarak başka bir bölgeye geçişte ilk yeni kare gelene kadar dış kenarlar kısa süre yumuşak görünebilir. Görünümü taşımak, PiP’e geçmek, yakınlaştırmayı kapatmak veya bit hızının toparlanması tam ayrıntıya döndürür. Teknoloji tek video akışı kullanır. “Netlik önceliği” yalnızca Mac ilgili kareyi bu şekilde kodladıysa görünür.
- Art arda en az üç görüntü değişiminden sonra Mac, son kareyi 50 ms sonra bir kez daha kodlamayı hedefler. Bit hızı sınırlıyken yakınlaştırılan alanı koruyan filtre etkinse netlik için 75 ms bekler. Küçük değişimlerde ilk kare hemen iletilir ve sonrakiler yaklaşık 67 ms aralıklarla birleştirilir. Bu tekrar için anahtar kare istenmez. Araya giren yazma tekrarı da bu işi karşılar. Sonrasında seçili durgun kare hızı geçerlidir. İki kodlama yuvası da doluysa ilk boşalan yuva, hâlâ bekleyen en güncel örneğin yeniden denenmesini tetikler. Kodlayıcının kare hızı sınırı korunur.
- Hareket ve kaydırma yaklaşık 15 ms aralıkla sınırlandırılır. Otomatik modda taze ölçümlerde artan RTT, video kuyruğu, jitter, gerçek paket kaybı veya kare düşüşü varsa önce bit hızı azaltılır, sorun sürerse çözünürlük düşer. Sabit fakat yüksek RTT tek başına tıkanıklık sayılmaz. WebSocket ek kuyruk gecikmesi, telefon ve Mac saatlerinin eşleşmesini gerektirmeyen göreli video PTS farkıdır; mutlak uçtan uca gecikme değildir. Durgun ekranda art arda dört güncel, kayıpsız ölçüm geldiğinde denetleyici önce mevcut bit hızının bir üst çözünürlüğü karşılayıp karşılamadığını kontrol eder. Karşılamıyorsa hedef bit hızını kademeli artırır. Sabit çözünürlükte de aynı tıkanıklık sinyalleriyle yalnızca bit hızı hedefi %45 ile %100 arasında ayarlanır. Boyutlar korunur. Tıkanıklık sürerse görüntü geçici olarak yumuşayabilir. Yakınlaştırırken sağlıklı bağlantıda çözünürlük daha erken toparlanır. Geciken RTC sayaçları kullanılmaz, sunum canlılığı ve kontrol ping'leri sayaç sorgusundan bağımsız izlenir. Tabloda H.264 için üst hedefler bulunur. HEVC için bunların %75’i hedeflenir.

Durgun görüntüde otomatik tekrar hedefi 2–4 FPS’dir (sabit 4–10 FPS seçilebilir), tabloda hareket sırasındaki üst FPS sınırı yer alır.

| Boyut sınırı | En çok FPS | Ortalama hedef Mb/s |
|---|---:|---:|
| 2048×1280 | 60 | 18 |
| 1600×1000 | 60 | 9,5 |
| 1280×800 | 60 | 7 |
| 1280×800 | 60 | 5,5 |
| 1024×640 | 60 | 3,5 |
| 768×480 | 60 | 2 |

## Yeniden başlatma ve görüntü boyutu

`setup.sh` yerel ekran yardımcısını kurar ve panelin LaunchAgent dosyasına varsayılan olarak `RS_DISPLAY_MODE=2048x1280` yazar. Sunucu başlarken ve her yetkili görüntü bağlantısında Mac’in ekranı kontrol edilir. Böylece giriş sırasında henüz hazır olmayan sanal ekran ilk bağlantıda tekrar denenir. Bu seçenek desteklenen makinelerde 1024×640 çalışma alanını 2048×1280 piksel olarak kullanır. Ekranı elle yönetmek için kurulumda `RS_DISPLAY_MODE=keep` seçilebilir.

**Ölçüm → Teknik ayrıntılar → Mac ekranı** bağlantı kurulurken ölçülen piksel boyutunu gösterir. Üstteki çözünürlük ise tarayıcının o sırada aldığı videoya aittir. Netlik tercihinde daha düşük bir H.265 çözünürlüğünden kaçınmak için H.264 seçilirse nedeni aynı bölümde görünür.

## Kurulum testleri

macOS’ta depo kökünden çalıştırın. Kurulum testleri geçici bir kullanıcı dizini kullanır. Gerçek izinleri, ekran modunu ve çalışan servisleri değiştirmez.

```sh
bash realtime/tests/setup_defaults.sh
bash realtime/tests/setup_verify.sh
bash realtime/tests/redbuttonquit_setup.sh
python3 realtime/tests/watchdog_test.py
python3 realtime/tests/deploy_test.py
./build.sh
bash realtime/tests/setup_smoke.sh
```

Son test derlemeyi geçici dizine kurar, imzaları doğrular ve gerçek sunucuyu yalnızca yerel adreste başlatır. Yeni parolayla giriş yapar ve sunucu yeniden açılınca hatırlanan oturumu denetler. Cloudflare bağlantısı ve macOS izinleri gerçek kurulumda ayrıca kontrol edilmelidir.

Mevcut yerel imza kimliğiyle iki ardışık kurulumu sınamak için `bash realtime/tests/signed_upgrade.sh` kullanılabilir. Test gerçek anahtar zincirindeki imza kimliğini kullanır. Dosyaları geçici dizine yazar ve servisleri başlatmaz.

## Bilgisayardan kullanım

Üst ortadaki ok tam ekran, yakınlaştırma, görüntü, pano, dosya ve ses denetimlerini açar. Görüntü üzerinde yalnızca Mac’in imleci görünür. Menüde ve görüntünün dışındaki boşluklarda yerel imleç görünür. Klavyeyi Mac’e yönlendirmek için görüntüye tıklayın. **Shift + Esc** ile yerel imleci ve klavye odağını geri alın. Tekrar tıklayınca denetim Mac’e geçer.

## Resim içinde resim

WebRTC görüntüsü açıldıktan sonra telefonda sol üstteki küçük pencere simgesine veya **Ölçüm → Resim içinde resim** seçeneğine dokunun. Bilgisayarda aynı seçenek **Performans ve görüntü** altında bulunur. Tarayıcı destek bildirmiyorsa düğme görünmez. Mobil tarayıcı destekliyorsa panel otomatik PiP komutunu dinler. Bu komut yoksa Mac görüntüsüne dokunduktan hemen sonra uygulama değiştirirken, tarayıcı hâlâ dokunmayı geçerli sayıyorsa küçük pencereyi açmayı dener. Safari bu geçişi engelleyebilir.

Panel küçük pencerede aynı canlı videoyu kullanır. Pencereyi arka planda kapatırsanız görüntü aktarımı duraklar. Panele dönünce görüntü yeniden sayfada gösterilir.

Canlı PiP dönüşünde panel Mac’e tekrar başlatma komutu göndermez. İlk yeni kare gelene kadar giriş kilitli kalır. Oynayan WebRTC videosu 650 ms içinde yeni kare sunmazsa panel yeni bir anahtar kare ister. Gerçekten duraklatılmış bağlantılarda Mac bu kareyi dönüşte hemen üretir.

## Telefon kontrolleri

- Ölçüm panelinde Otomatik, H.264 veya H.265 codec tercihi ve otomatik uyarlama veya sabit çözünürlük sınırı ayrı ayrı seçilir; tercihler tarayıcıda saklanır. Codec değişimi görünümü koruyarak bağlantıyı yeniler. H.265 desteklenmezse H.264 WebRTC yedeği korunur; anlaşılmış HEVC düşük profil sınırı ölçümde gösterilir. Küçük kaynak büyütülmez. Tarayıcıdaki kalite seçimi yalnızca akışı ölçekler. macOS `setup.sh` ile kurulan Panel ise her GUI oturumunda başlangıçta mevcutsa gerçek Retina 2048×1280 modunu uygular (`RS_DISPLAY_MODE=keep` ile devre dışı). Yeni tarayıcılar H.265 tercihi ve otomatik çözünürlükle başlar. Önceden kaydedilen seçimler korunur.
- Tek parmak dokunur, kaydırır veya büyütülmüş görüntüyü taşır. İki parmağı açmak yakınlaştırır. Birlikte hareket ettirmek iki eksende kaydırır. İki parmakla kısa dokunuş sağ tık gönderir. **Trackpad ve pano** menüsünden hız, doğal kaydırma, geri/ileri, masaüstü değiştirme ve Mission Control seçilebilir. Bu tercihler tarayıcıda saklanır. Kısayollar Mac’te etkin olmalıdır.
- Panel, Mac’in Erişilebilirlik API’siyle görünür yazı alanlarını önceden haritalar ve parmak basışında isabeti tekrar sorgular. Yalnız normalize geometri ve alan türü aktarılır; içerik, değer ve seçim okunmaz. Sekme, düğme ve örtülü alanlar yazı alanı sayılmaz. iPhone’da otomatik klavye isteği, `visualViewport` daralması veya odaktaki alanda yazma başladığında doğrulanır. İkisi de gerçekleşmezse istek kısa sürede iptal edilir. Mac’in geç bildirdiği, tanıtmadığı veya Safari’nin yazılım klavyesi açmasına izin vermediği alanlarda **Klavye** düğmesini kullanın. Ağ gecikmesi nedeniyle her bilinmeyen alanın ilk dokunuşta açılması tarayıcıyla garanti edilemez.
- Klavye son dokunuştan itibaren en fazla 512 karakter tutar. Tek komutta eklenen metin ve doğrulanan bölüm ayrı ayrı 512 UTF-16 birimiyle sınırlıdır. İmleci sürükleyebilir veya metin seçip değiştirebilirsiniz. Normal yazımda iPhone klavyesinin kelime önerileri için otomatik düzeltme ve yazım denetimi açıktır. Öneri çubuğunun görünmesi cihaz ve klavye ayarlarına bağlıdır. Otomatik büyük harf dönüşümü kapalıdır. Gizli yazımda panel otomatik düzeltmeyi, tamamlamayı ve yazım denetimini kapatır.
- Panel yalnızca açık klavyede doğrudan Enter basışını veya **↵** düğmesine dokunuşu gönderir. Satır sonu ekleme, dikte ve kelime önerileri gönderimi tetiklemez. Düzenleme veya yapıştırma onayı beklenirken Enter sıraya alınmaz. Metni kontrol ettikten sonra yeniden basın. Safari yalnızca satır sonu olayı bildirirse **↵** düğmesini kullanın. Çok satırlı metni aktarmak için yapıştırma komutunu kullanın.
- Tek harfler doğrudan gider. Toplu silme veya değiştirmede Mac yardımcısı, destekleyen alanlarda yalnızca beklenen bölümün metnini ve seçimi yerel olarak denetler. Uyuşursa bölümü bir kez seçer. Web editörü seçimi geç bildirirse aynı alandaki seçim ve metin kısa aralıklarla tekrar okunur. Uygulama istenen metni zaten seçmişse aynı seçim kullanılır. Doğrulamadan sonra tek Backspace gönderilir. Seçim API’si bulunmayan uygulamalarda klavye olayları kullanılır. Yanıt, komutun işlendiğini bildirir. Uygulamanın son içeriğini doğrulamaz. Panel bu sırada yeni yazıyı tamponda tutar. Eşleşme sağlanamazsa veya 3,5 saniyede yanıt gelmezse körlemesine tekrar denemez. Seçim isteği gönderildiği halde zamanında doğrulanamazsa ve taslağı değiştirmediyseniz kısa süreliğine **Seçimi sil** görünebilir. Bu düğme yalnız aynı uygulamada, aynı alanda ve aynı aralıkta beklenen metin hâlâ seçiliyse siler. Başka bir giriş, bağlantının kapanması veya arka plana geçiş bu hakkı iptal eder. Diğer durumlarda **Kopyala** ile taslağı alıp hedef alanı yeniden seçin.
- Normal yazı, kısa odak kaybında, Safari arka plana geçince ve aynı sekme yeniden bağlanırken açık panelin belleğinde kalır. Metin tarayıcı depolamasına yazılmaz. Canlı görüntü geldikten sonra iOS klavyeyi kapatmışsa **Mac’e yaz** alanına dokunarak devam edin. Bağlantı kesikken değişen taslak veya bekleyen Enter otomatik gönderilmez. Hedefi yeniden seçtiğinizde, panel klavyesini kapattığınızda, sayfayı yenilediğinizde veya oturumu kapattığınızda metin temizlenir. Kalkanı elle açarsanız siz kapatana kadar gizli yazım sürer. Parola alanında otomatik açılan gizli yazım, başka bir dokunuşla normal alan doğrulandıktan sonra kapanır. Gizli yazımda metin saklanmaz.
- Mac’te hedef alana dokunduktan sonra iPhone klavyesindeki pano simgesini veya **Mac’e yaz** alanındaki Yapıştır komutunu kullanın. Tek satırlık metin 512 UTF-16 birimlik düzenleme alanına sığıyorsa normal yazıyla aynı sırada gönderilir. Mac panosu değişmez. Normal bir alana doğrudan eklenen metnin konumu ve içeriği uygulama destekliyorsa denetlenir. Mac'ten yalnızca işlem numarası ve sonuç döner. Doğrulama sırasında yazılanlar geçici olarak panelde bekler. Yanıt gecikirse panel aynı bağlantıda son işlemin sonucunu tekrar sorar. Metni tekrar göndermez. Uyumsuzluk veya zaman aşımında taslak korunur. Aynı alan ve taslak değişmeden kalırsa geç gelen doğrulama uyarıyı kaldırır. Metnin Mac’te doğru göründüğünü kendiniz kontrol ettiyseniz **Mac’te doğru** ile devam edebilirsiniz. Alan doğrulamaya izin vermiyorsa panel uyarır, yazmaya devam edebilirsiniz. Gizli yazımda eklenen içerik denetlenmez. Seçili metnin üzerine yazabilir, yapıştırmanın hemen ardından yazmaya devam edebilirsiniz.
- Uzun veya çok satırlı metinler için önce paneldeki seçimi kaldırın. Bu metinler ve ayarlardaki **Mac’e yapıştır** komutu Mac panosunu kullanır. Güncel Mac yardımcısı bu isteği tıklama ve tuşlarla aynı sırada işler. Ön plandaki uygulamaya bir kez ⌘V gönderilir. Başarı bildirimi için hedef alandaki imleç konumu ve eklenen metin doğrulanır. Uygulama doğrulamaya izin vermiyorsa önce Mac ekranını kontrol edin. Panel otomatik olarak ikinci kez yapıştırmaz. Yalnızca düz metin aktarılır (en fazla 16 KiB). Safari pano izni isteyebilir. Pano okunamazsa **Elle aktar** alanına basılı tutup Yapıştır’ı seçin. **Doğrudan yaz** tek satırlık metni (en fazla 512 UTF-16 birimi) Mac panosunu değiştirmeden klavye kanalından gönderir.
- Mac’te bir metni kopyaladıktan sonra **Mac’ten kopyala** ile iPhone panosuna alın. Varsayılan olarak **Mac’ten otomatik kopyala** açıktır. Panel ön plandayken tarayıcı dokunmadan yazmaya izin verirse yeni metin aktarılır. İzin yoksa bildirimde **iPhone’a kopyala** seçeneğine dokunun. Otomatik aktarımı Trackpad ve pano menüsünden kapatabilirsiniz. İçerik değişmişse eski bildirim kullanılamaz. Gizli veya geçici olarak işaretlenen metinler aktarılmaz. **Kopyala** ise Mac’e ⌘C gönderir ve yeni seçimi aynı dokunuşta iPhone’a da kopyalamayı dener. Tarayıcı izni gereklidir.
- Mac hoparlörü açıkken sunucu tamamen sessiz 20 ms’lik PCM paketlerinin ilk 200 ms’sini iletir. 200 ms sessizlikten sonra iPhone'a bir uyku işareti iletilir. Hoparlörün AudioWorklet'i tamponu tamamen oynatır ve yalnızca hoparlör AudioContext'i askıya alınır; mikrofon bağlamı değişmez. Sessizlik sürerse 10 saniyede bir küçük bir bağlantı mesajı gönderilir. İlk sıfır dışı örnek kaybolmadan oynatma yeniden başlatılır. Safari kendi ses izinlerini yeniden isteyebilir ve oynatma tamponunun dolması kısa gecikme yaratabilir.
- Mikrofon düğmesi telefonun mikrofon iznini ister. Mac’te BlackHole 2ch kurulu olmalı ve hedef uygulamada giriş olarak seçilmelidir. Ayrı bir WebSocket üzerinden 24 kHz mono PCM, 20 ms’lik paketlerle iletilir. Ses dosyaya yazılmaz. Telefonun mikrofonunu durdurmak için simgeye tekrar dokunun.
- İlk dikte dokunuşunda panel, iPhone mikrofonunu kullanmayı teklif eder. Tercihi hatırlatmak için **Sonraki dikte dokunuşlarında otomatik aç** seçeneğini kullanın. Bu tercihi **Trackpad ve pano → Otomatik mikrofon** ile değiştirebilirsiniz. macOS 14.2 ve sonrasında ek bir kontrol, Mac uygulamalarının ses girişini kullanmaya başlamasını Core Audio üzerinden algılamayı dener. Mac’in mikrofonundan ses okunmaz. Tanınmayan uygulamalar, ilk bağlantıda zaten etkin olan ses girişleri ve yakın tarihli bir dokunuş olmadan gelen bildirimler izin penceresi açmaz. **Şimdi değil** seçildiğinde veya teklif zaman aşımına uğradığında aynı sekmede tekrar teklif gösterilmez. Mikrofon simgesi elle kullanılabilir. Panel yeniden bağlanırken yalnızca tarayıcı izni doğrulanırsa kayıtlı açık tercih uygulanır. İzin reddedildiyse veya kayıt kesildiyse simgeye dokunarak yeniden deneyin. Açıkken panelde tanınan bir dikte veya mikrofon düğmesine dokunmanız ses aktarımını başlatır. Erişilebilirlik etiketleri Mac’te eşleştirilir. Özel çizilen veya farklı etiketli düğmeler tanınmayabilir. Safari mikrofon iznini yeniden isteyebilir. Kırmızı simgeyi kontrol edin. Sadece ses soketi koparsa panel açık ve ön plandayken mevcut ses akışıyla en fazla üç kez yeniden bağlantı denenir. Otomatik ses aktarımı tanınan durdurma düğmesine veya kırmızı simgeye dokununca, arka plana geçince, bağlantı kapanınca ya da iki dakika sonra durur. ChatGPT ses girişini bıraktığında panel otomatik aktarımı durdurmayı dener. Uygulama girişi açık tutarsa veya bitiş algılanamazsa aktarım sürebilir.

## Oturum

Sunucu yalnızca loopback üzerinde dinler. Tam Host ve Origin kontrolü, POST niyet başlığı, HttpOnly ve SameSite=Strict çerezi kullanır. Uzak modda Secure ve __Host- öneki eklenir. Parola tuzlu PBKDF2-SHA256 ile bellekte doğrulanır. Bir dakikada beş başarısız girişten sonra geçici sınır uygulanır. Tek etkin oturum vardır. Yeni giriş eskisini iptal eder. Giriş komutu olmadan 30 dakika veya toplam dört saat sonra canlı bağlantının yetkisi sona erer. Hatırlanan cihaz yeni bağlantıyı parola girmeden kurabilir. Çıkış, aktif medya ve kontrol bağlantılarını geçersiz kılar.

**Bu cihazı 30 gün hatırla** seçeneği `RS_AUTH_FILE` ile çalışırken görünür ve başlangıçta işaretlidir. Ortak bir cihazda işareti kaldırın. Tarayıcı, rastgele oluşturulan kimliği HttpOnly çerezinde tutar. Mac aynı dizindeki `.device.secret` uzantılı 0600 dosyasında yalnızca doğrulama özetini ve sabit son kullanma zamanını tutar. Sayfa yenilemek veya sunucuyu yeniden başlatmak bu süreyi sıfırlamaz. Çıkış, yeni giriş, parola değişikliği veya adres değişikliği önceki erişimi iptal eder. Cihaz kaybolursa sunucuyu durdurup bu dosyayı silin ve sunucuyu yeniden başlatın. Safari site verilerini temizlediğinde tekrar parola gerekir.

### Oturum açıldığında otomatik başlatma

`RS_AUTH_FILE` ile belirtilen dosya henüz yoksa ilk başlatmada `RS_PANEL_PASSWORD` değerini de sağlayın. Sunucu tuzu ve parola doğrulayıcısını bu yeni dosyaya 0600 modunda yazar. Dosyayı 0700 izinli özel bir dizinde saklayın. Sonraki başlatmalar bu dosyayı okur. Parolayı değiştirmek için sunucuyu durdurup yeni dosya yoluyla başlatın. Parolayı veya tünel bilgilerini depoya eklemeyin.

`realtime/service/build-app.sh` Mac’te bir başlatıcı oluşturur. `~/Library/Application Support/RemoteScreenCustom/` altına `bin/remote-screen`, `capture` ve `receiver` derlemelerini yerleştirin. Kullanıcı LaunchAgent’ı için uygulama içindeki `Contents/MacOS/Panel` yürütülebilirini, RS_AUTH_FILE için mutlak yolu ve sunucu ayarlarını tanımlayın. Adlandırılmış tüneli ayrı bir LaunchAgent ile yönetin. Her iki işte RunAtLoad ve KeepAlive kullanılabilir. Bekçi üç ardışık başarısız kontrolden sonra yalnız ilgili işi toparlamayı dener; denemeler arasında en az 120 saniye vardır. Yerel panel yanıt vermiyorsa tüneli yeniden başlatmaz. macOS’ta Remote Screen uygulamasına Ekran Kaydı ve Erişilebilirlik izinlerini verin. Yeniden imzalama sonrası tekrar onay gerekebilir. Kullanıcı girişi öncesinde grafik oturumuna erişilmez.

## Doğrulama

```sh
./build.sh
cargo test --release --locked
cargo clippy --all-targets -- -D warnings
npm --prefix realtime run typecheck
npm --prefix realtime test
swiftc -O -parse-as-library -D CADENCE_TEST realtime/*.swift realtime/tests/FrameCadenceTest.swift -o target/frame-cadence-test
./target/frame-cadence-test
swiftc -parse-as-library realtime/Keyboard.swift realtime/tests/KeyboardTest.swift -o target/key-test
./target/key-test
swiftc -parse-as-library realtime/Clipboard.swift realtime/tests/ClipboardTest.swift -o target/clip-test
./target/clip-test
swift realtime/tests/Target.swift
```

Mac’te hareket algılayıcısı her 8×8 bölgeden aldığı parlaklık ve renk örneğini tek bir 32 bit değerde tutar. Değişmemiş örneklerde belleğe yazmaz. Küçük farkları biriktirebilmek için referans görüntüyü yalnız değişim eşiği aşılınca yeniler.

Mac’te tekrar zamanlayıcısı bir sonraki gerekli kare için kurulur. Aktarım duraklatıldığında zamanlayıcı da durur. Yeni ekran örnekleri kendi bildirimleriyle işlenir. Yukarıdaki Swift testi gerçek zamanlayıcıyla 2 FPS tekrarlarını, yazma önceliğini ve duraklamayı sınar.

Mobil güç optimizasyonunu yalıtılmış sunucuda sınamak için `RS_TEST_ONLY=mobile_idle.cjs python3 realtime/tests/isolated_panel.py` çalıştırın. WebKit ve Chromium'da sentetik görüntüyle 12 saniyelik sabit sahnede sunulan kareleri, önizleme çizimlerini, DataChannel gecikme ölçümlerini, bağlantı kontrollerini ve WebRTC istatistik sorgularını sayar. Sabit FPS tercihine geçişi ve kaybolan video bildiriminin aynı bağlantıda kurtarılmasını denetler. Bu sayaçlar cihazın gerçek pil tüketimini veya sıcaklığını ölçmez. Sabit çözünürlük senaryosu için aynı komuta `RS_TEST_FIXED=1` ekleyin.

`RS_TEST_ONLY=rtc_recovery.cjs python3 realtime/tests/isolated_panel.py` gerçek yerel WebRTC akışında istatistiklere paket kaybı ekler. Altı ölçüm boyunca aynı raporu döndürür ve bu sırada kalite artışı olmadığını denetler. Yeni raporlarla bağlantı yenilenmeden üst çözünürlük hedefine dönüşü sınar. Bu testte gönderilen kareler sentetiktir. Test tarayıcının yolladığı çözünürlük komutlarını denetler. Sentetik kaynağın kare boyutu sabittir. Aynı komutu başına `RS_TEST_FIXED=1` ekleyerek çalıştırdığınızda test 2048×1280 seçiliyken bit hızı hedefinin %45’e inip %100’e dönmesini ve hiç boyut değişimi komutu gönderilmemesini doğrular.

`RS_TEST_ONLY=picture.cjs python3 realtime/tests/isolated_panel.py` aynı görüntü bağlantısında iki PiP geçişini sınar. Chromium kendi PiP API’sini kullanır. WebKit testinde Safari’nin sunum modu taklit edilir.

Mikrofon izinlerini test etmek için yalnızca 127.0.0.1 üzerinde 8896 portunda çalışan ayrı bir test sunucusu ve Playwright WebKit kullanın. Geçici test parolasını standart girdiden `node realtime/tests/microphone.cjs` komutuna verin. Test izinleri, sesi ve ses bağlantılarını taklit eder.

Aynı yalıtılmış sunucuda `node realtime/tests/desktop.cjs` ile WebKit, `ENGINE=chromium node realtime/tests/desktop.cjs` ile Chromium testini çalıştırın. Geçici parolayı standart girdiden verin. Test görüntüyü alır, fare ve klavye komutlarını Mac’e ulaşmadan tarayıcıda doğrular. Tam ekran, odak, yakınlaştırma ve farklı pencere genişliklerini de denetler.

Hedef penceresi iki dakika açıktır. Ölçüm menüsünden tık gecikmesini seçin ve siyah/beyaz bölgenin ortasına dokunun. Uygulama komut öncesi renk örneğini, imleçten uzak bir noktada sonraki karelerle karşılaştırır. WebRTC için tarayıcının beklenen sunum zamanını, WebSocket için canvas çizimini kullanır. Parmak temasının başlangıcını veya fiziksel ekran ışığını ölçmez. Başka bir hareket yanlış sonuç verebilir. Hedef penceresinde sürükleyip bağlantıyı keserek bırakma olayını da doğrulayabilirsiniz.

Salt okunur kaynak testi için hareketli içerik oynarken aşağıdaki komutları ayrı ayrı çalıştırın. Test sekiz saniye boyunca ikili akışı bellekte tüketir. Durağan ekranda SCStream daha az tam kare üretir.

```sh
python3 realtime/bench.py
python3 realtime/bench.py --software
```

### 1920×1200 VM kontrolü

Sekiz saniyelik hareketli kaynak testinde 56,16 FPS, 9,84 Mb/s, ortanca 8,73 ms ve p95 10,53 ms kodlama süresi, sıfır kaynak atlaması ölçüldü. Aynı VM’de masaüstü WebKit ile HTTPS tüneli üzerinden oturum açılıp WebRTC görüntüsü alındı. İlk görüntü tek denemede 994 ms sürdü. Kısa arka plan simülasyonunda yeni kontrol bağlantısı açılmadı. 1280×800 ve 1920×1200 arasında geçiş doğrulandı. Bu test fiziksel iPhone veya hücresel ağ gecikmesini ölçmez.

### Önceki 1280×800 VM sonuçları

VirtualMac2,1, macOS 26.6.2, 1280×800, aynı makinedeki tarayıcılar. Renk animasyonlu kaynak testi ile hareketli dikdörtgen ve tıklamayla renk değiştiren pencere testi ayrı çalıştırıldı.

| Kaynak testi | FPS | Mb/s | Kodlama ortanca / p95 | Kaynak atlaması |
|---|---:|---:|---:|---:|
| Sanallaştırılmış donanım | 55,64 | 3,86 | 7,98 / 10,68 ms | 0 |
| Yazılım | 54,98 | 3,78 | 5,05 / 8,66 ms | 0 |

- Masaüstü WebKit, WebRTC ve DataChannel ile iki ayrı saniyelik örnekte 56,7 ve 51,8 sunum FPS’i gösterdi. Son örnekte 0,7 Mb/s, kontrol RTT 1 ms, kodlama 5,1 ms, çözme 4,1 ms okundu. Beş tıklama 94, 81, 65, 67 ve 67 ms sürdü. Ortanca 67 ms.
- Chrome’da WebRTC ve DataChannel ile sürükleme testinde 54 kaynak ve 45 sunum FPS’i görüldü. Normal bırakma ve bağlantı kesilmesi ayrı ayrı mouseUp üretti.
- Chrome’da zorlanan WebSocket yedeğinde son örnek 54 çizim/s, 0,8 Mb/s ve toplam 10 alıcı düşüşü gösterdi. Beş tıklamanın çizime kadar ortancası 56,5 ms. Çizim ile sunum farklı ölçüm noktalarıdır.
- Her iki taşıma yolunda elle tetiklenen 1280×800 → 1024×640 → 768×480 → 1280×800 geçişleri çalıştı. Otomatik ağ uyarlamasının internet koşullarındaki başarımı ölçülmedi.
- Yakalama yaşı SCStream displayTime ile geri çağrı arasındaki pozitif farktır. VM zaman damgaları bazen ileridedir. Panel bu durumda çizgi gösterir. Kaynak testinde sıfıra kırpılmış farkın p95 değeri donanımda 0,50 ms, yazılımda 1,05 ms oldu. Düşüş sayacı kaynakta dolu kodlayıcı yuvalarını ve anlık gönderim hatalarını, alıcıda tarayıcı veya çözücü düşüşlerini kapsar. Ağdaki tüm kayıpları kapsamaz.

Kaynak bu deneyde 60 tam kare/s üretmedi. Donanım ve yazılım hızlarının yakınlığı, yakalama ve ekran yenilemesinin incelenmesi gerektiğini gösteriyor. Chrome’da sunum tarafında da ek kayıp var. Bu deneyde fiziksel Mac, iPhone Safari, NAT ve TURN doğrulanmadı. Bu değerler internet üzerinden 60 FPS veya 100 ms altı garantisi vermez.


### iPhone enerji ve ses ölçümü

Fiziksel iPhone'da sıcaklık ve pil tüketimi ayrıca ölçülmelidir. Aynı Wi-Fi erişim noktası, parlaklık, kalite ve telefon kılıfı ile 10 dakikalık üç deneme yapın: sabit ekran/ses kapalı, sabit ekran/ses açık ama Mac sessiz, sabit ekran/ses açık ve konuşma. Her deneme için telefonu başlangıçtaki sıcaklığa döndürün; pil yüzdesi, yüzey sıcaklığı, panelin gerçek sunum FPS'i ve video Mb/s değerini kaydedin. Son olarak mikrofon açık konuşırken Mac hoparlörünü susturup yeniden ses verin ve ilk sözcüğün kaybolmadığını, sesin tekrar geldiğini, dikte ve arka plan dönüşünün sürdüğünü kontrol edin. Ekrandaki Mb/s sayacı yalnızca video; 48 kHz mono 16 bit aktif ses yükü yaklaşık 0,768 Mb/s, WebSocket ek yükü hariçtir. Yalıtılmış PCM testi tamponun son ve ilk ses örneğini doğrular; fiziksel iPhone ölçümü yerine geçmez.


### Yalıtılmış uçtan uca regresyon

Bu kontrol ekranı, gerçek klavyeyi, sistem sesini veya mikrofonu kullanmaz. VideoToolbox ile sabit sentetik piksel kodlanır; gerçek Rust sunucusu rastgele bir loopback portunda geçici hesap ve sahte yerel yardımcılarla çalıştırılır. Test sırasında tarayıcı ve sunucu, yalnızca 127.0.0.1 üzerinde çalışan geçici bir STUN yanıtlayıcısını kullanır. Bu, WebKit’in harici STUN hizmetine ihtiyaç duymadan bağlantı adayı oluşturmasını sağlar. NAT geçişi ve TURN aktarımı bu düzenekte ölçülmez. Playwright WebKit ve Chromium kurulu olmalıdır. Gerekirse `NODE_PATH`, `WEBKIT_PATH` ve `CHROMIUM_PATH` ile kurulu Playwright yollarını seçin.

```sh
npm --prefix realtime run build
cargo build --release --locked
swiftc -O -parse-as-library -D CADENCE_TEST realtime/*.swift realtime/tests/SyntheticFrame.swift -o target/synthetic-frame
./target/synthetic-frame > target/synthetic.packet
./target/synthetic-frame 185 > target/synthetic-motion.packet
python3 realtime/tests/loopback_stun_test.py
python3 realtime/tests/isolated_panel.py
python3 realtime/tests/watchdog_test.py
python3 realtime/tests/deploy_test.py
swiftc -O -parse-as-library -D CADENCE_TEST realtime/*.swift realtime/tests/InputTest.swift -o target/input-test
./target/input-test
```

Gerçek HTTP ve WebSocket oturumu, bozuk girdi sonrası çalışan bağlantı, açık izin kaybı mesajı, iki ses yönünün PCM verileri, fare/klavye/tam ekran ve mobil yerleşim, Safari mikrofon izinleri ve gerçek (sesi sıfıra indirilmiş) AudioWorklet uyku/uyanma akışı doğrulanır. Sahte yardımcı ile gönderilen izin kaybı fiziksel macOS izin değişikliği değildir. Fiziksel iPhone gecikmesi, sıcaklığı ve Safari'nin gerçek mikrofon izinleri ayrıca doğrulanmalıdır.


### TypeScript üretim kaynakları ve tip denetimi

`realtime/` ve `realtime/audio/` altındaki panel kaynakları TS/TSX; `.cjs`/`.mjs` dosyaları izole test araçlarıdır. `npm --prefix realtime run typecheck` strict TypeScript'i, `noUncheckedIndexedAccess` ve `exactOptionalPropertyTypes` dahil, denetler. Ağ kontrol mesajları `controlWire.ts` içinde doğrulanır; panel paketinin ve ses iş parçacıklarının oluşturduğu JavaScript kaynak depoya eklenmez.

### Yazı gecikmesi ve bağlantı geçişi

Yalıtılmış sunucu için yukarıdaki sentetik AVC paketini oluşturduktan sonra `RS_TEST_ONLY=typing_latency.cjs python3 realtime/tests/isolated_panel.py` komutuyla Chromium ve WebKit’i sınayın. Tek motor için `RS_TEST_ENGINE=chromium` veya `RS_TEST_ENGINE=webkit` seçilebilir. `RS_TYPING_ROUTE=DC` gerçek WebRTC veri kanalını, `WS` WebRTC olmadan WebSocket’i, `stall` ise ICE bağlantısının başlamadığı durumu ayrı çalıştırır. DC testi gerçek ICE bağlantısı gerektirir. Bağlantı kurulmazsa test başarısız olur.

Ölçüm aynı Mac’te tarayıcıdaki metin girişinden Rust sunucu, Swift komut okuyucusu ve klavye eşlemesi üzerinden geçici bir NSTextView’a kadar sürer. Deneme, Türkçe karakterler dahil her adımda hedef alanın tam içeriğini karşılaştırır. Sistem geneline tuş göndermez. Teste özel yardımcı, yalnızca yapay metni ve süreleri geçici dizinde tutar. İlk tuşun hazırlanması ile hedef uygulamanın ilk tuşu işlemesi ayrı gösterilir. Fiziksel klavye, macOS izin kontrolü, HID kuyruğu, internet ve görüntünün telefona dönüşü bu süreye dahil değildir.

`RS_TEST_ONLY=editing.cjs python3 realtime/tests/isolated_panel.py` ile aynı yalıtılmış düzenekte tam bağlantı silme, emoji yanındaki orta bölümü değiştirme, silerken yazma, geciken veya reddedilen yanıtlar ve taslak kopyalama sınanır. Seçimin geç bildirilmesi, tek kullanımlık silme onayı, ilk dokunuşta yapıştırma, bekleyen otomatik kopyalama, değişen odak ve 512 UTF-16 biriminde toplu silme için özel bir NSTextView içeriği karşılaştırılır. Eski sürümlerle uyumluluk testinde çok satırlı metin için Rust pano uç noktası Swift yardımcısını başlatır. Yardımcı özel bir pano ve metin alanıyla ⌘V’yi işleyen ve yok sayan iki hedefi sınar. Test sistem panosuna dokunmaz. Uygulamalar arası Erişilebilirlik sorgularını ve gerçek iPhone klavyesini ayrıca doğrulamak gerekir.

`RS_TEST_ONLY=ordered_paste.cjs python3 realtime/tests/isolated_panel.py` ile Chromium ve WebKit üzerinde aynı özel metin alanında sırasıyla yazma, çok satırlı yapıştırma ve yazmaya devam etme sınanır. Test 16 KiB sınırını, hedefin yapıştırmayı yok saymasını, geciken yanıtı ve yinelenen ⌘V veya Enter olmadan taslağın korunmasını denetler.

`RS_TEST_ONLY=updates.cjs python3 realtime/tests/isolated_panel.py` açık sekme yeniden bağlandığında JavaScript ya da CSS sürümünün eski kalmasını ayrı ayrı sınar. WebKit ve Chromium'da dikey ve yatay görünüm, yazarken bildirimin gizlenmesi, erteleme ve oturumu koruyarak yenileme doğrulanır.

### Otomatik klavye regresyonu

`RS_TEST_ONLY=keyboard_resume.cjs python3 realtime/tests/isolated_panel.py` ile geçici odak kaybı, geç gelen bağlantı yanıtı ve video karesi, eski bağlantının açık kalması, bekleyen yapıştırma, gizli yazım ve çıkış sınanır. Yalıtılmış test uygulaması aynı sentetik alanı bağlantılar arasında taşır. `RS_TEST_ONLY=warm_resume.cjs` ile aynı test aracında WebRTC akışı, geçici ICE kopması ve klavye açıkken geri dönüş denenir. Bu testler gerçek iPhone'un uygulama geçişlerini taklit eder.

```sh
RS_TEST_ONLY=field_keyboard.cjs RS_TEST_ENGINE=webkit python3 realtime/tests/isolated_panel.py
RS_TEST_ONLY=field_keyboard.cjs RS_TEST_ENGINE=chromium python3 realtime/tests/isolated_panel.py
```

Gerçek tarayıcı, gerçek oturumlu Rust taşıması ve sentetik alan haritasıyla sekme/düğme engellemesi, yazı alanı odağı, görünür viewport onayı ve geciken cevaptan sonra sahte açık durum kalmaması doğrulanır. Yazılım klavyesinin viewport ölçümleri testte taklit edilir; fiziksel iPhone Safari'deki ilk dokunuş davranışı ayrıca denenmelidir. Kapanış animasyonu ayrı regresyonda korunur. Fiziksel iPhone Safari denemesinde Chrome adres çubuğu, terminal yazı alanı ve terminal sekmelerinin klavyeyi açmaması doğrulandı. Chrome sayfa içi arama ve bazı masaüstü mesaj editörlerinde otomatik açılma her zaman çalışmayabilir; Klavye düğmesi yedek olarak kullanılabilir.

### Ağ, çözücü ve uzun oturum ölçümleri

```sh
# Sentetik ağ gecikmesi, gerçek panel ve gerçek WebCodecs:
RS_TEST_ONLY=network.cjs python3 realtime/tests/isolated_panel.py
# Gerçek RTC ve WS tık → sentetik renk sunum gecikmesi:
RS_TEST_ONLY=latency.cjs python3 realtime/tests/isolated_panel.py
# 120 saniye sentetik durağan görüntü/hareket patlamaları, 8 yeniden bağlantı.
./target/synthetic-frame 185 > target/synthetic-motion.packet
RS_TEST_ONLY=rtc-long.cjs RS_LONG_SECONDS=120 RS_LONG_REPORT=target/network-long-run.json python3 realtime/tests/isolated_panel.py
# Gerçek VideoToolbox kodlayıcısında %100 / %45 bit hızı hedefi.
swiftc -O -parse-as-library -D CADENCE_TEST realtime/*.swift realtime/tests/EncoderBudgetTest.swift -o target/encoder-budget-test
./target/encoder-budget-test
# İsteğe bağlı, donanım H.264 kodlayıcısı gerektirir.
swiftc -O -whole-module-optimization -parse-as-library -D CADENCE_TEST realtime/*.swift realtime/tests/TextRefinement.swift -o target/text-refinement
./target/text-refinement
```

Metin testi, 2048×1280 sentetik sayfayı 53 kare kaydırıp son yüzeyi tekrar kodlar. Eski 6 FPS zamanlamasını güncel zamanlayıcıyla aynı kaynakta karşılaştırır. Y-PSNR, çözülen parlaklık kanalının kaynağa benzerliğini dB cinsinden gösterir. Daha yüksek değer daha az piksel hatası anlamına gelir. Süreler kodlama hedefidir. Test ağ ve telefon gecikmesini ölçmez. 2× denemesi aynı zamanlamada merkezdeki çeyrek görüntüyü bölgesel öncelik açık ve kapalıyken karşılaştırır. Filtre süreleri ve toplam bayt sayısı ayrıca raporlanır.

Ağ testinde sabit 260 ms kontrol RTT'si ve görüntüye sonradan eklenen 450 ms sıralı teslim gecikmesi tarayıcı test katmanında uygulanır; gerçek mobil ağ veya fiziksel TURN testi değildir. Sadece donanım tercihinin reddini taklit eder, gerçek tarayıcı AVC çözücüsünün varsayılan yapılandırmaya dönüp kare sunmasını denetler. Tık → renk testi gerçek kontrol taşımaları ve tarayıcı sunumu kullanır; sentetik yardımcı girişte renk değiştirir, parmak temasının başlangıcını, gerçek Mac uygulaması çizimini ve fiziksel ekran ışığını ölçmez. Uzun oturum testinde Chromium CDP ile GC sonrası JS heap, DOM düğümleri/dinleyiciler, süreç CPU süresi ve toplam RSS izlenir; RSS ortak bellek sayfalarını çift sayabilir. Bu ölçümler yalnızca yalıtılmış Mac test ortamını temsil eder, iPhone pil/ısı tasarrufu veya uzun saatler boyunca sızıntısızlık garantisi değildir.

## Dosya aktarımı

Panel başlığındaki dosya simgesi doğrudan cihazın doğal dosya seçicisini açar. Dosya, fotoğraf veya kamera seçenekleri cihaz tarafından sunulur. Aktarım sırasında ekran kontrolü açık kalır; macOS izin penceresini kullanıcı doğrudan onaylayabilir. 64 MiB/dosya, en çok 10 dosya; mevcut dosyalar korunur.
