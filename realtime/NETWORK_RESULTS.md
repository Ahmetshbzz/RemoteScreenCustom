# Ağ ve oturum ölçüm raporu

**Referans:** `03109bc`. **Aday:** `dot/remote-network-adaptive` (ürün kodu `d1bc8ad`).
Mac bulut VM, gerçek Rust sunucusu ve Playwright Chromium/WebKit, ayrı loopback portu, gerçek VideoToolbox tarafından kodlanmış sentetik AVC, geçici test hesabı ve sahte yerel yardımcılar. Canlı panel, kullanıcının ekranı ve gerçek ses cihazları kullanılmadı.

## Kontrollü ağ

Tarayıcıdaki test katmanı kontrol RTT'sini 260 ms sabit tuttu; gerçek medya WebSocket'inde sırayı koruyarak 450 ms ek teslimat beklemesini uyguladı. İnternet, fiziksel telefon, gerçek TURN veya ağ cihazı emülasyonu değildir.

- `03109bc` gerçek Chromium paneli: **gerçek kuyruk olmadan** bütçe %100 → %85 → %70 → %55, çözünürlük seviyesi 5 → 4.
- Aday gerçek Chromium/WebKit paneli: aynı sabit RTT'de kalite komutu yok. Video beklemesi eklenince bütçe düştü, bekleme kalkınca sağlıklı durağan 4 FPS'te yavaş toparlandı.
- Son adayda Chromium ek kuyruk **0,0 → 454,7 → 0,0 ms**, bütçe %70 → %80; WebKit **1,0 → 457,6 → 0,0 ms**, bütçe %45 → %55 (kontrollü 450 ms gecikme). Bu göreli kuyruk göstergesi, mutlak uçtan uca gecikme değil.
- WebCodecs yapılandırmasında donanım tercihi gerçek tarayıcıya iletilir. Reddedilmesi taklit edildiğinde gerçek varsayılan AVC çözücüsüne dönüldü ve görüntü sunuldu. Bu, fiziksel iPhone donanım çözücüsünü doğrulamaz.
- Gerçek VideoToolbox yazılım kodlayıcısı, aynı deterministik 640×400/30 FPS görüntü dizisinde bitrate özelliği %100 → %45 değişince ölçülen 60+60 karede **0,489 → 0,331 Mb/s** (%32,3 daha az kodlanmış bayt). Bu özel sentetik içeriğin sonucu; gerçek masaüstü ve ağ yükü farklı olabilir.

## Oturum dayanıklılığı ve kaynaklar

İlk adayın (RTC hata/timeout sınırlaması dahil, son ölçüm-durum düzeltmelerinden önceki `dc6277d`) 120,05 saniyelik gerçek RTC koşusu:

- Yavaşlatılmış 2,3 saniyelik getStats sorgusunda aynı peer başına en fazla **1** bekleyen sorgu, **13** kontrol ping'i.
- **8** yeniden bağlantı; son durumda **1** aktif peer ve **1** açık WebSocket.
- GC sonrası JS heap 3,52 → 3,82 MiB; DOM düğümleri **542 → 542**, JS dinleyicileri **304 → 304**.
- Test tarayıcısı süreç CPU süresi / duvar saati (bir çekirdek yüzde 100) yaklaşık **%8,38**; toplam süreç RSS **406–434 MiB**.

Fiziksel iPhone sıcaklığı, batarya gücü ve gerçek termal davranışı ölçülmedi. Chromium RSS ortak sayfaları çift sayabilir; kısa testler saatlerce çalışmada sızıntı olmayacağını garanti etmez. İlk 120 saniye ve aşağıdaki eş koşullu 60 saniye ayrı örneklerdir, istatistiksel enerji karşılaştırması değildir.

### Eş koşullu 60 saniye, gerçek RTC

| Ölçüm | Referans 03109bc | Aday d1bc8ad |
|---|---:|---:|
| Ölçüm süresi | 60,05 sn | 60,053 sn |
| Aynı peer'da en çok geciken getStats | 3 | 1 |
| Testte kontrol ping'i | 13 | 10 |
| Tamamlanan yeniden bağlantı | 8 | 8 |
| Reconnect sonrası GC heap → son | 3,70 → 3,73 MiB | 3,65 → 3,78 MiB |
| Reconnect sonrası DOM düğümü → son | 521 → 521 | 542 → 542 |
| JS olay dinleyicisi → son | 305 → 305 | 304 → 304 |
| Açık peer/WebSocket, son | 1 / 1 | 1 / 1 |
| Toplam süreç RSS, örnek aralığı | 441–463 MiB | 405–412 MiB |
| Host süreç CPU, tek çekirdek % | 10,20 | 15,98 |
| Renderer görev süresi, tek çekirdek % | 0,88 | 1,04 |

Aday ortalama 11,77 sunum FPS'i (30 saniyede bir 5 saniyelik 60 FPS sentetik hareket patlaması, kalan sürede 4 FPS) üretti. Referans testte toplam sunum sayacı alınmadığı için kare başına CPU karşılaştırması yapılamaz. İlk 120 saniye aday CPU örneği %8,38 iken son 60 saniyede %15,98 çıktı; bu koşular **CPU veya enerji tasarrufunu kanıtlamıyor**. Daha düşük RSS de tek örnektir. Her iki sürümde steady-state DOM ve listener sayıları sabit; sızıntı bulgusu yok, eski sürümde de sızıntı iddiası yok. Adayın tarayıcı RTC çözücü verisi bilinmiyor; sentetik Mac kodlayıcısı yazılım.

## Sentetik tık → renk

Adayın gerçek panel probu ve gerçek kontrol taşıması; sahte yerel yardımcı tıklamada iki VideoToolbox görüntüsü arasında anında geçer. Beşer loopback denemesi:

| Taşıma | Örnekler, ms | Medyan | En yüksek |
|---|---|---:|---:|
| RTC | 23,1 / 5,3 / 7,0 / 10,7 / 6,7 | 7,0 ms | 23,1 ms |
| WS | 19,2 / 14,7 / 18,6 / 16,5 / 9,7 | 16,5 ms | 19,2 ms |

Bu ölçüm fiziksel parmak teması, gerçek macOS uygulaması çizimi, ekran ışığı, hücresel ağ, VPN veya internet tüneli gecikmesi değildir; eski sürümle latency A/B ölçümü yapılmadı.
