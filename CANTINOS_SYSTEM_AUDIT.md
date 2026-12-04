# CantinOS — Kapsamlı Sistem Denetimi ve Analiz Raporu

**Tarih:** 2026-12-04  
**Kapsam:** Kasa (POS), Mutfak Ekranı (KDS), Müşteri Bekleme Ekranı, Online Sipariş Arayüzü, Yönetici Paneli, Veritabanı Şeması (`database/migrations/`), Edge Function (`supabase/functions/`) ve Demo Motoru (`src/lib/mock-rpc.ts`).

---

## 1. Mevcut Durum ve Modüller Arası Entegrasyon Denetimi

### 1.1 Veri Akışı (Status Geçişleri ve Kopukluklar)
Sistemdeki ana sipariş yaşam döngüsü `NEW` → `PREPARING` → `READY` → `DELIVERED` (veya `CANCELLED`) adımlarından oluşur. Modüller arası incelemede **4 somut entegrasyon kopukluğu** tespit edilmiştir:

1. **Kasiyerin `NEW` ve `PREPARING` siparişlerini canlıda görememesi:**
   - Arayüzde `src/features/cashier/ReadyOrdersPanel.tsx` içinde `Hazırlanıyor (PREPARING)` sekmesi ve sayacı bulunmasına rağmen, `database/migrations/0007_staff_order_rpcs.sql` içindeki `staff_orders` RPC'si `CASHIER` rolüne yalnızca `order_status = 'READY'` olan veya açık sorunu (`cleared_at is null`) bulunan siparişleri döndürür.
   - Sonuç olarak canlı Supabase modunda sorunsuz hazırlanmakta olan siparişler kasiyer ekranına düşmez.
2. **Demo modu ile canlı SQL arasında kasa sipariş başlangıç durumu farkı:**
   - Canlı SQL (`0007_staff_order_rpcs.sql` / `0012_stock_management.sql`) kasa siparişini `NEW` olarak başlatırken, demo motoru (`src/lib/mock-rpc.ts`) `PREPARING` olarak başlatmaktadır.
3. **Bekleme ekranında `NEW` siparişlerin görünmemesi:**
   - `database/migrations/0005_public_rpcs.sql` içindeki `public_display_orders()` yalnızca `PREPARING` ve `READY` durumlarını döndürür. Mutfak "Hazırlamaya Başla" diyene kadar sipariş numarası TV'de görünmediği için müşteri siparişinin iletildiğinden emin olamaz.
4. **Hazırlama gerektirmeyen ürünlerin mutfağa düşmesi ve kategori ikonu kaybı:**
   - `CANTINOS_PRODUCT_DECISIONS.md` belgesinde yalnızca paketli ürün (Su, Ayran vb.) içeren siparişlerin mutfağı atlayıp doğrudan `READY` olması planlanmış olsa da, mevcut kodda tüm siparişler `NEW` olarak mutfağa gider.
   - `database/migrations/0008_staff_admin_rpcs.sql` içindeki `staff_categories_admin` RPC'si `icon` sütununu döndürmemektedir; canlıda kategori düzenlenip kaydedildiğinde ikon bilgisi kaybolma riski taşır.

### 1.2 Gerçek Zamanlılık (Real-Time) ve Bağlantı Dayanıklılığı
- **Mevcut mekanizma:** WebSocket / Supabase Realtime kullanılmamaktadır. Tüm canlı ekranlar `src/lib/polling.ts` içindeki `usePolling` hook'u ile **2.500 ms (`LIVE_INTERVAL_MS`)** aralıklı HTTP/RPC yoklaması yapar; aynı cihaz/tarayıcıdaki sekmeler ise `BroadcastChannel('cantinos_live_sync')` ve `storage` olayı üzerinden anlık tetiklenir.
- **Bağlantı kesilmesi ve sayfa yenileme davranışı:**
  - `usePolling` hata anında önceki veriyi (`data`) korur ve `inFlightRef` ile üst üste istek çakışmasını önler.
  - Ancak `navigator.onLine` çevrimdışı engelleyicisi veya artan bekleme süresi (exponential backoff) yoktur; internet kesildiğinde her 2,5 saniyede bir başarısız ağ isteği yapılmaya devam eder.
  - Sekme arka plana alındığında (`visibilitychange === 'hidden'`) polling durur; mutfak tableti başka bir pencereye geçerse geri dönene kadar yeni sipariş sesi çalmaz.
  - `src/features/kitchen/useKitchenSound.ts` içindeki `AudioContext`, sayfa yenilendikten sonra ilk kullanıcı etkileşimine (`pointerdown`/`keydown`) kadar `suspended` kalır. Mutfak sayfası yenilenip ekrana dokunulmadan bırakılırsa `Ses Açık` görünse dahi bip sesi çalmaz.

### 1.3 Stok ve Bakiye Tutarlılığı
- **Canlı PostgreSQL stok kilitlemesi:** `database/migrations/0012_stock_management.sql` içindeki `private.apply_stock_delta` fonksiyonu `SELECT ... FOR UPDATE` satır kilidi ve `ORDER BY product_id` sıralaması ile aynı anda Kasa ve Online kanaldan son 1 ürüne gelen siparişlerde **race condition ve eksi stok riskini veritabanı seviyesinde engeller**.
- **Tespit edilen finansal ve sepet tutarsızlıkları:**
  1. **Günlük Özet vs. Kasa Kapanışı kapsam farkı:** `database/migrations/0009_reports.sql` içindeki `staff_daily_summary` o gün alınan tüm ödemeleri `cashCollections` olarak toplarken, `staff_close_cash_day` yalnızca `DELIVERED` durumundaki siparişlerin ödemelerini `expected_cash` hesabına katar. Peşin ödenip henüz teslim edilmemiş siparişler varken Genel Bakış ile Gün Sonu Kapanışı rakamları farklı çıkabilir.
  2. **Demo motoru finansal özeti:** `src/lib/mock-rpc.ts` içindeki `staff_daily_summary` ve `staff_analytics_report` iade tutarlarını (`refunds: 0` sabit) düşmemektedir.
  3. **Kasa ödeme anı stok yarışı:** Kasiyer fiziksel nakdi alıp para üstünü verdikten sonra "Siparişi Tamamla" butonuna bastığı salisede son ürün online kanaldan satılırsa işlem reddedilir ve kasiyerin elden nakit iade yapması gerekir.

---

## 2. Gözden Kaçan Kritik Eksikler ve Hata Senaryoları (Edge Cases)

### 2.1 İptal / İade / Değişiklik
- **Mutfakta hazırlanmakta (`PREPARING`) olan siparişin iptal/düzeltilmesi:** Yönetici `OrdersTab` üzerinden `PREPARING` durumundaki bir siparişi iptal ettiğinde (`staff_cancel_order`) veya içeriğini değiştirdiğinde (`staff_adjust_order`), sipariş mutfak ekranından bir sonraki poll'da sessizce kaybolur veya güncellenir. Mutfağa *"İptal edildi, hazırlamayı durdur"* veya *"İçerik güncellendi"* uyarısı verilmediği için yanlış üretim / malzeme israfı yaşanabilir.
- **Kısmi düzeltme sonrası fazla ödeme:** Ödenmiş siparişte `staff_adjust_order` tutarı düşürdüğünde `paidAmount > totalAmount` oluşsa bile `payment_status` otomatik `REFUND_PENDING` olarak işaretlenmez; yalnızca teslim edilmeye çalışıldığında `private.require_settled` tarafından engellenir.
- **Teslim alınmayan (no-show) siparişler:** Müşterinin almaya gelmediği `READY` siparişler için manuel "Teslim Alınmadı" kapatma ve ürüne göre stok iade akışı henüz yoktur.
- **İstemci saati bağımlılığı:** `src/features/customer/CheckoutForm.tsx` özel teslim saati doğrulamasında sunucu saati (`Asia/Nicosia`) yerine müşterinin cihaz saatini (`localTime()`) kullanır.

### 2.2 Yetkilendirme ve Güvenlik
- **Güçlü yanlar:** `database/migrations/0010_rls_and_grants.sql` tüm tablolarda RLS açıp doğrudan tablo yetkilerini kapatmıştır; tüm personel RPC'leri `SECURITY DEFINER` + `private.require_staff` ile SHA-256 token hash'i ve rol kontrolü yapar. Mutfak rolüne müşteri adı, telefon ve fiyat verisi sunucuda filtrelenir (`staff_order_json(..., false)`). `upload-product-image` Edge Function'ı `MANAGER` rolünü ve PNG/JPEG dosya imzasını doğrular.
- **Sertleştirme gereken noktalar:**
  1. **Online sipariş spam / stok kilitleme (DoS) riski:** `create_online_order` herkese (`anon`) açıktır; rate-limit, bot koruması veya aynı telefon adına eşzamanlı aktif sipariş sınırı yoktur.
  2. **Brute-force oturum koruması:** `staff_login` (`0006_staff_auth.sql`) ardışık hatalı giriş denemelerini sınırlandırmaz.
  3. **CORS ve CSP:** `supabase/functions/upload-product-image/index.ts` içinde `Access-Control-Allow-Origin: '*'` açıktır; `vercel.json` içinde `Content-Security-Policy` başlığı bulunmamaktadır.

### 2.3 Yoğun Saat Dayanıklılığı (Teneffüs / Öğle Arası Darboğazları)
- **Termal fiş yazdırma kesintisi:** `src/features/cashier/ReceiptModal.tsx` `window.print()` kullandığından ve hem satış hem teslimat sonrası otomatik açıldığından yoğun teneffüslerde kasiyer akışını yavaşlatır.
- **2,5 sn'lik tam payload polling yükü:** Aynı anda 200 öğrenci menü/takip ekranını açık tuttuğunda saniyede ~160+ RPC çağrısı oluşur ve her çağrı tam JSON listesini serileştirip döndürür.
- **QR / Barkod okutma eksikliği:** Müşteri veya ürün okutma için kamera/USB barkod okuyucu akışı henüz yoktur.

---

## 3. UX (Kullanıcı Deneyimi) ve Operasyonel İyileştirmeler

### 3.1 Kasa (POS) — Tablet POS ve PC/Laptop İkili Gerçekliği
> **Önemli Mimari Not (Tablet POS vs. PC/Laptop):** Kasa bir **dokunmatik tablet** olarak kullanıldığında `F1`/`F2`/`Enter` gibi klavye kısayolları fiziksel klavye olmadan çalışmaz ve tek başına çözüm değildir. Bu nedenle Kasa hızlandırması **dokunmatik tablet öncelikli (Touch-First)** tasarlanmalı; klavye kısayolları yalnızca PC/Laptop kullanılan yerler için ikincil bonus olarak sunulmalıdır.

- **Tablet POS (Dokunmatik) için öncelikli iyileştirmeler:**
  1. **Tek Dokunuşla Hızlı Satış (1-Tap Checkout):** Mevcut yapıda `Ürün -> Ödeme Yöntemi Seç -> (Nakitse tutar seç) -> Siparişi Tamamla -> Fiş Modalını Kapat` adımları gerekir. Tablet kullanımında büyük alt sabit (sticky) butonlarla doğrudan **`💵 Tam Nakit (Hemen Bitir)`** ve **`💳 Kart (Hemen Bitir)`** aksiyonları sunulursa (para üstü gerekiyorsa ayrı `Nakit Para Üstü Hesapla` butonuyla) tek satış **1 dokunuşa** iner.
  2. **Fiş Modalını Otomatik Aç Tercihi:** Kasiyer ekranında `Fişi Otomatik Aç` anahtarı (açık/kapalı) eklenerek fiş istemeyen yoğun teneffüslerde modal kapatma tıklaması ortadan kaldırılmalıdır (son fişe tek tıkla ulaşım yine kalır).
  3. **Sık Satılanlar / Hızlı Şerit:** En çok satılan 6–8 ürünün kategori değişmeden üstte büyük dokunmatik karolar olarak sabitlenmesi.
  4. **Sabit Bölünmüş Görünüm Seçeneği:** Geniş tablet/monitörlerde Teslimat İstasyonu çekmecesinin isteğe bağlı olarak sağda sabit panel açılabilmesi.
- **PC/Laptop için ek katman:** Fiziksel klavye kullanan kasalar için ayarlanabilir/opsiyonel `F1` (Nakit), `F2` (Kart), `Enter` (Onayla), `Esc` (Temizle) kısayolları dokunmatik düzeni bozmadan desteklenir.

### 3.2 Mutfak & Bekleme Ekranı
- **İleri saatli siparişlerde hatalı "Gecikiyor" uyarısı:** `src/features/kitchen/kitchen-utils.ts` içindeki `orderElapsedMinutes` süreyi `createdAt`'tan hesapladığı için, sabah 09:00'da Öğle Arası (12:20) için verilen sipariş 09:11'de kırmızı **"Gecikiyor"** uyarısı verir. Süre hesabı `Hemen` siparişlerde `createdAt`, ileri teneffüs/özel saat siparişlerinde `targetDeliveryAt` yakınlığına göre yapılmalıdır.
- **Toplu Üretim Özeti (Batch Prep):** Mutfak sütunlarının üstünde aktif siparişlerde toplam kaç adet tost/sandviç hazırlanacağını gösteren özet şerit yoktur.
- **Ses kilidi uyarısı:** Tarayıcı `AudioContext`'i engellediğinde mutfak ekranında görünür bir *"Sesli uyarıyı etkinleştirmek için ekrana dokunun"* banner'ı gösterilmelidir.
- **Bekleme Ekranı:** `NEW` siparişlerin "Sırada / Alınanlar" olarak görünmesi, çok sayıda hazır siparişte font ölçekleme ve opsiyonel hazır anons/ding sesi eklenebilir.

### 3.3 Online Sipariş (Öğrenci / Müşteri)
- **Takip linki kaybı:** `OrderSuccessModal` kapatıldığında veya sayfa yenilendiğinde sipariş takip linki kaybolur; `localStorage`'da son siparişlerin ("Aktif Siparişlerim") tutulması gerekir.
- **Müşteri menüsünde hızlı seçenekler (`quickModifiers`):** Ürün kartında veya sepette müşteriye "Domatessiz, Ketçapsız" gibi tek tık seçilebilir haplar henüz sunulmuyor.
- **Sıra / tahmini hazırlık aralığı ve 30 sn iptal hakkı:** Karar belgesindeki bu iki özellik arayüz ve RPC tarafında henüz uygulanmamıştır.

---

## 4. Projeyi Üst Seviyeye Taşıyacak Yeni Özellik Önerileri

| # | Özellik Önerisi | Neden Gerekli? | Mevcut Mimariye Etkisi |
|---|---|---|---|
| 1 | **Öğrenci/Müşteri Hesabı, Ön Ödemeli Cüzdan ve Kasada QR/Barkod** | Teneffüste para üstü ve POS kuyruğunu %70 azaltır; veli harcama limiti, geçmiş ve puan takibi sağlar. | `customer_accounts`, `wallet_ledger` tabloları + QR input ve müşteri oturum RPC'leri eklenir; mevcut RPC yapısına tam uyumludur. |
| 2 | **Alerjen, İçerik ve Kalori Etiketleri** | Okul kantinlerinde glüten, fındık, süt gibi alerjen uyarıları sağlık ve veli güvenliği için kritiktir. | `products` tablosuna `allergens text[]`, `calories integer` eklenir; `ProductFormModal` ve `ProductCard` rozet gösterir (düşük efor). |
| 3 | **Hazırlık Gerektirmeyen Ürünlerin Otomatik `READY` Akışı** | Yalnız su/ayran/bisküvi alan müşterinin siparişi mutfağı gereksiz meşgul etmez. | `products.requires_prep boolean` eklenir; tüm kalemleri hazırlıksız olan siparişler başlangıçta `READY` oluşur. |
| 4 | **Kombo / Fırsat Menüleri (Örn. Tost + Ayran)** | Sepet ortalamasını ve tek dokunuşla sipariş hızını artırır. | `product_bundles` veya bileşenli ürün tipi eklenerek `apply_stock_delta` bileşen stoklarını düşecek şekilde genişletilir. |
| 5 | **PWA Kurulumu, Offline Koruma ve Supabase Realtime** | Tabletlere uygulama gibi kurulur; Wi-Fi kesintisinde butonlar güvenle kilitlenir ve polling trafiği %80+ azalır. | `vite-plugin-pwa`, `navigator.onLine` dinleyicisi ve `usePolling` içine Supabase Realtime (fallback polling ile) eklenir. |
| 6 | **Mutfak Toplu Üretim Sayacı (Batch Prep) & Tahmini Süre** | Mutfak aynı üründen toplam kaç adet pişireceğini tek bakışta görür; müşteri gerçekçi teslim aralığı alır. | Mevcut `orders` ve `order_items` verisinden hesaplanır; ek tablo gerektirmez. |
| 7 | **Zayi Maliyeti, Teneffüs Yoğunluk Isı Haritası & Satın Alma Listesi** | Yönetici hangi teneffüste neyin tükendiğini ve ertesi gün kaç adet stok alınacağını veriye dayalı görür. | Mevcut `stock_movements` ve `0009_reports.sql` analitik RPC'si üzerine yeni sorgular eklenir. |

---

## 5. Önceliklendirilmiş Geliştirme Yol Haritası (Özet)

- **Aşama 1 (Kritik Düzeltmeler & Güvenlik):** Online sipariş rate-limit/spam koruması, Kasa `NEW`/`PREPARING` görünürlüğü, Günlük Özet vs. Kapanış uyumu, `staff_categories_admin` ikon düzeltmesi, Mutfak iptal/değişiklik bildirimi, ileri slot gecikme hesabı düzeltmesi, Mutfak ses kilidi uyarısı, CORS/CSP/brute-force sıkılaştırması.
- **Aşama 2 (Operasyonel İyileştirmeler):** Tablet POS için 1-dokunuş hızlı ödeme + "Fişi Otomatik Aç" ayarı (+ PC için opsiyonel klavye kısayolları), `requires_prep` otomatik `READY` akışı, müşteri "Aktif Siparişlerim" + `quickModifiers` + 30 sn iptal + "Teslim Alınmadı" akışı, Supabase Realtime + offline koruma ve demo motoru eşitlemesi.
- **Aşama 3 (Yeni Özellikler & Katma Değer):** Müşteri hesabı/ön ödemeli bakiye/QR okutma, alerjen/kalori etiketleri, kombo menüler, mutfak Batch Prep sayacı, PWA ve gelişmiş zayi/yoğunluk analitiği.
