# CantinOS — Geliştirme, Güncelleme ve İlerleme Planı

**Referans Rapor:** [CANTINOS_SYSTEM_AUDIT.md](file:///c:/Users/user/CantinOS/CANTINOS_SYSTEM_AUDIT.md)  
**Ürün Kararları:** [CANTINOS_PRODUCT_DECISIONS.md](file:///c:/Users/user/CantinOS/CANTINOS_PRODUCT_DECISIONS.md)  
**Son Güncelleme:** 2026-12-04

> Bu belge, sistem denetim raporunda tespit edilen eksikler ve iyileştirmeler doğrultusunda geliştirme sürecini yönetmek ve ilerlemeyi adım adım takip etmek için oluşturulmuştur. Her madde tamamlandıkça `[x]` olarak işaretlenir ve **İlerleme Günlüğü** bölümüne tarih/not eklenir.

---

## İlerleme Özeti

| Aşama | Hedef | Toplam Görev | Tamamlanan | Durum |
|---|---|---|---|---|
| **Aşama 1** | Kritik Düzeltmeler & Güvenlik (Canlı Öncesi) | 9 | 9 | ✅ Tamamlandı |
| **Aşama 2** | Operasyonel İyileştirmeler (Tablet POS, Hız & Kararlılık) | 10 | 10 | ✅ Tamamlandı |
| **Aşama 3** | Yeni Özellikler & Katma Değer | 7 | 4 | 🗓️ 3.4–3.7 Tamamlandı (3.1–3.3 İleride) |

---

## Aşama 1 — Kritik Düzeltmeler & Güvenlik (Canlıya Çıkmadan Önce)

Amaç: Canlı kullanımda veri tutarsızlığına, yanlış mutfak alarmına, güvenlik açığına veya modüller arası kopukluğa yol açacak acil sorunları çözmek.

### 1.1 Veri Akışı ve Modül Tutarlılığı
- [x] **1.1.1 Kasa (`CASHIER`) sipariş görünürlüğü:** `0007_staff_order_rpcs.sql` / `0013_stage1_fixes.sql` içindeki `staff_orders` RPC'sini karar belgesine uygun olarak `NEW`, `PREPARING` ve `READY` aktif siparişlerini döndürecek şekilde güncelle (`ReadyOrdersPanel.tsx` sekmesiyle uyumlu).
- [x] **1.1.2 Demo motoru (`mock-rpc.ts`) durum & finans eşitlemesi:**
  - `staff_create_cashier_order` başlangıç durumunu SQL ile aynı (`NEW`) yap.
  - `staff_daily_summary` ve `staff_analytics_report` içinde iadeleri (`refunds`) gerçek veriden hesapla ve rol geçiş kontrollerini SQL ile hizala.
- [x] **1.1.3 Kategori ikonunun DB'de döndürülmesi:** `0013_stage1_fixes.sql` içindeki `staff_categories_admin` çıktısına `'icon', c.icon` alanını ekle.
- [x] **1.1.4 Günlük Özet vs. Gün Sonu Kapanış finansal uyumu:** `0013_stage1_fixes.sql` ve `OverviewTab.tsx` içinde `staff_daily_summary` ve `staff_close_cash_day` arasındaki peşin alınmış ama henüz `DELIVERED` olmamış sipariş farkını açıkça ayrıştır (`deliveredCashCollections`, `deliveredCardCollections`, `undeliveredPaidTotal`).

### 1.2 Mutfak Kritik Uyarıları ve Zamanlama
- [x] **1.2.1 İleri teslim saatli siparişlerde gecikme hesabı:** `src/features/kitchen/kitchen-utils.ts` içinde `orderUrgencyForOrder` ve `orderRemainingToTargetMinutes` ile `Hemen` siparişlerde `createdAt`, ileri teneffüs/özel saat siparişlerinde `targetDeliveryAt` yakınlığına göre aciliyet hesapla.
- [x] **1.2.2 Mutfakta iptal/değişiklik bildirimi:** Yönetici `PREPARING` aşamasındaki bir siparişi iptal ettiğinde veya düzenlediğinde mutfak ekranında sesli/görsel *"İptal edildi / Güncellendi"* uyarı banner'ı göster (`0013_stage1_fixes.sql`, `mock-rpc.ts`, `KitchenPage.tsx`).
- [x] **1.2.3 Mutfak ses kilidi (Autoplay) uyarısı:** `useKitchenSound.ts` ve `KitchenPage.tsx` içinde `AudioContext` `suspended` durumundayken ekrana belirgin *"Sesli uyarıyı etkinleştirmek için ekrana dokunun"* uyarısı ekle.

### 1.3 Güvenlik Sertleştirme
- [x] **1.3.1 Online sipariş spam / rate-limit koruması:** `create_online_order` RPC'sine aynı telefon numarası için kısa süre/eşzamanlı aktif sipariş sınırı (`5`) ekle (`0013_stage1_fixes.sql` + `mock-rpc.ts`).
- [x] **1.3.2 Oturum, CORS ve CSP sertleştirme:**
  - `staff_login` içine ardışık hatalı deneme koruması (5 hata → 1 dk bekleme) ekle.
  - `supabase/functions/upload-product-image/index.ts` içindeki `Access-Control-Allow-Origin` değerini `ALLOWED_ORIGIN` ortam değişkenine bağla (lokalde `*` fallback).
  - `vercel.json` güvenlik başlıklarına uyumlu `Content-Security-Policy` ekle.

**Aşama 1 Doğrulama Kriterleri:**
- Kasa ekranında canlı modda `Hazırlanıyor` ve `Hazır` siparişler sorunsuz listelenir.
- Sabah verilen öğle arası siparişi öğle saatine yaklaşmadan "Gecikiyor" uyarısı vermez.
- Aynı telefonla art arda sahte online sipariş spam'i DB tarafından engellenir.
- `npm run schema:build`, `npm run build` ve `npm test` hatasız geçer.

---

## Aşama 2 — Operasyonel İyileştirmeler (Tablet POS, Hız & Kararlılık)

Amaç: Teneffüs yoğunluğunda hem **dokunmatik tablet POS** hem **PC/Laptop** kurulumlarında maksimum hız sağlamak, ağ/çevrimdışı dayanıklılığı artırmak ve müşteri akışını pürüzsüzleştirmek.

### 2.1 Kasa (POS) — Tablet Öncelikli (Touch-First) Hızlandırma
> **Tasarım İlkesi:** Kasa cihazı **dokunmatik tablet** olduğunda `F1`/`F2`/`Enter` klavye kısayolları tek başına işe yaramaz. Bu yüzden tüm temel hızlandırmalar **dokunmatik ekran** üzerinden tek dokunuşla çalışacak şekilde tasarlanır; klavye kısayolları yalnızca PC/Laptop kullanılan yerler için ikincil katman olarak eklenir.

- [x] **2.1.1 Tablet POS Tek Dokunuşla Ödeme (1-Tap Checkout):**
  - Sepet doluysa ekranın alt sabit alanında büyük dokunmatik butonlar sun (`48px+` yükseklik):
    - **`💵 Tam Nakit (Satışı Bitir)`** → Tek dokunuşta tam tutarla nakit satışı kapatır.
    - **`💳 Kart (Satışı Bitir)`** → Tek dokunuşta kart satışını kapatır.
    - **`💵 Nakit (Para Üstü Hesapla)`** → Para üstü verilecekse hızlı banknot pad'ini (`50`, `100`, `200`, `500`) açar.
- [x] **2.1.2 "Fişi Otomatik Aç" ayarı ve hızlı yazdırma:** Kasa üst çubuğuna aç/kapa anahtarı ekle; kapalıyken her satış/teslimatta modal açılıp ekranı kilitlemesin, bunun yerine köşede tek tık **"Son Fişi Yazdır"** kısayolu dursun.
- [x] **2.1.3 Sabit Bölünmüş Görünüm & Hızlı Ürün Şeridi:** Geniş tablet/monitörde Teslimat İstasyonu'nu sağda sabit tutabilme seçeneği ve en sık satılan 6–8 ürün için üstte hızlı erişim şeridi.
- [x] **2.1.4 PC/Laptop için opsiyonel klavye kısayolları:** Fiziksel klavye bağlı kasalarda isteğe bağlı `F1` (Tam Nakit), `F2` (Kart), `Enter` (Onayla), `Esc` (Temizle) kısayolları (dokunmatik tabletlerde gizli/engelsiz).
- [x] **2.1.5 Kasa salt-okunur "Bugünkü Son Teslim Edilenler" görünümü:** Kasa Teslimatlar panelinde bugünkü son 25 teslim edilmiş siparişi salt-okunur listeleyip sonradan fiş yazdırma (`🧾 Fiş`) imkânı sun (iptal/iade/değişiklik yetkisi yöneticide kalır).

### 2.2 Sipariş Akışı ve Müşteri Deneyimi
- [x] **2.2.1 Hazırlama gerektirmeyen ürünlerin otomatik `READY` olması:** `products.requires_prep` alanı ekle; yalnızca `requires_prep = false` olan ürünlerden oluşan siparişler mutfağa düşmeden doğrudan `READY` olarak açılsın (kasa/online dahil).
- [x] **2.2.2 Müşteri "Aktif Siparişlerim" & Tek Tık İptal (30 sn):**
  - Sipariş sonrası gizli takip bağlantısını tarayıcı `localStorage`'ında (son 24 saat) sakla ve müşteri menüsünün üstünde *"Aktif Siparişiniz #1004 — Takip Et"* çubuğu göster.
  - `NEW` durumundaki siparişi ilk 30 saniyede iptal etme (`public_cancel_order`) ve stokları geri ekleme akışını ekle.
- [x] **2.2.3 Müşteri menüsünde `quickModifiers` & Sunucu Saati:**
  - `ProductCard` / `CartPanel` içinde ürünün `quickModifiers` seçeneklerini müşteriye tek tık hapları olarak sun.
  - Özel teslim saati doğrulamasını istemci saati yerine sunucu `Asia/Nicosia` saatine hizala.
- [x] **2.2.4 Teslim Alınmayan (No-Show) Sipariş Kapatma & Kısmi Düzeltmede İade Durumu:**
  - Hedef saatinden 15+ dk geçmiş `READY` siparişlerde uyarı göster ve Kasiyer/Yöneticiye *"Teslim Alınmadı"* kapatma aksiyonu (+ ürün kuralına göre stok geri ekleme) ver.
  - `staff_adjust_order` sonrası `paidAmount > totalAmount` olursa `payment_status = 'REFUND_PENDING'` olarak işaretle.

### 2.3 Gerçek Zamanlılık ve Ağ Dayanıklılığı
- [x] **2.3.1 Hibrit Supabase Realtime + Çevrimdışı (Offline) Koruması:**
  - `usePolling` içine `navigator.onLine` dinleyicisi ve hata anında exponential backoff ekle; internet yokken personel işlem butonlarını kilitleyip *"Bağlantı yok"* uyarısı göster.
  - `orders` ve `products` değişiklikleri için Supabase Realtime aboneliği ekle (bağlantı koparsa otomatik polling'e dön; Bekleme Ekranı dahil `NEW` siparişleri de opsiyonel "Sırada" sütununda göster).

**Aşama 2 Doğrulama Kriterleri:**
- Dokunmatik tablette (klavyesiz) tek bir sipariş 2 dokunuşta (`Ürün + Tam Nakit/Kart`) fiş modalı beklemeden tamamlanır.
- Yalnız Su + Bisküvi siparişi mutfak ekranına düşmeden doğrudan `READY` olur.
- İnternet kesildiğinde butonlar güvenli şekilde kilitlenir, bağlantı gelince veriler otomatik yenilenir.

---

## Aşama 3 — Yeni Özellikler & Katma Değer (Üst Seviye Sürüm)

Amaç: Ürünü okul kantini ve veli/öğrenci ekosistemi için benzersiz kılan ileri özellikleri eklemek.

### İleride Geliştirilecek Maddeler (Backlog)
- [ ] **3.1 Öğrenci / Müşteri Hesabı, Ön Ödemeli Bakiye & Veli Harcama Limiti** *(İleride Geliştirilecek)*:
  - `customer_accounts` ve değiştirilemez `wallet_ledger` tabloları.
  - Müşteri numarası (`C-10001`), QR/barkod kartı, geçmiş siparişler, favoriler ve teslim sonrası puan kazanımı.
  - Günlük/haftalık harcama limiti ve kasada kamera/USB barkod okuyucu ile tek okutma ödeme.
- [ ] **3.2 Alerjen, İçerik ve Kalori Etiketleri** *(İleride Geliştirilecek)*:
  - Ürün kartlarında ve formda alerjen uyarıları (glüten, süt, fındık vb.) ve kalori bilgisi.
- [ ] **3.3 Kombo / Fırsat Menüleri** *(İleride Geliştirilecek)*:
  - Örn. "Kaşarlı Tost + Ayran" kombo ürün tanımı ve sipariş anında her bileşenin stoğundan otomatik düşüm.

### Tamamlanan Maddeler (3.4–3.7)
- [x] **3.4 Mutfak Toplu Üretim Sayacı (Batch Prep) & Dinamik Tahmini Hazırlık Süresi:**
  - Mutfak üst bandında bekleyen toplam ürün özeti (`12× Kaşarlı Tost`, `5× Karışık Tost`).
  - Geçmiş hazırlama sürelerine göre müşteriye gerçekçi sıra ve tahmini hazır olma zaman aralığı (`12:18–12:22`).
- [x] **3.5 Bekleme Ekranı (TV) İyileştirmeleri:**
  - Yeni hazır siparişte opsiyonel sesli ding uyarısı, çoklu siparişte otomatik font/ızgara ölçekleme ve "Alınanlar (`NEW`)" göstergesi.
- [x] **3.6 PWA Kurulum Desteği:**
  - `vite-plugin-pwa` ile Müşteri, Kasa, Mutfak ve Yönetim ekranlarının telefon/tabletlere uygulama olarak kurulabilmesi.
- [x] **3.7 Gelişmiş İşletme Analitiği:**
  - Teneffüs yoğunluk ısı haritası, zayi/ikram maliyet raporu ve kritik stoklara göre otomatik tedarik/satın alma listesi (Excel dışa aktarım dahil).

---

## İlerleme Günlüğü

| Tarih | Aşama / Madde | Yapılan İşlem | Doğrulama |
|---|---|---|---|
| 2026-12-04 | Başlangıç | Sistem denetimi tamamlandı ([CANTINOS_SYSTEM_AUDIT.md](file:///c:/Users/user/CantinOS/CANTINOS_SYSTEM_AUDIT.md)) ve 3 aşamalı geliştirme planı oluşturuldu. | Salt okunur inceleme tamamlandı |
| 2026-12-04 | Aşama 1 (1.1–1.3) | Kasa `NEW`/`PREPARING` görünürlüğü, demo-SQL eşitlemesi, kategori ikonu, özet/kapanış ayrımı, mutfak slot zamanlama & iptal/ses uyarıları, online spam & login kilidi, Edge Function CORS ve Vercel CSP eklendi (`0013_stage1_fixes.sql`). | `schema:build`, `npm run build`, `vitest run` doğrulandı |
| 2026-12-04 | Aşama 2 (2.1–2.3) | Tablet POS 1-dokunuş ödeme, Oto Fiş & Son Fiş kısayolu, sabit teslime hazır paneli, hızlı ürün şeridi, F1/F2/Esc kısayolları, kasa salt-okunur `DELIVERED_TODAY`, `requires_prep` otomatik `READY`, müşteri 30 sn iptali & son siparişler çubuğu, `quickModifiers`, no-show kapatma ve hibrit Realtime + offline/backoff koruması eklendi (`0014_stage2_operational.sql`). | `schema:build` (14 migration), `npm run build`, `vitest run` (32/32 test) doğrulandı |
| 2026-12-04 | Aşama 3 (3.4–3.7) | Mutfak toplu üretim sayacı (`summarizeBatchPrep`) & dinamik tahmini hazırlık süresi/sıra konumu, bekleme TV ekranı ding sesi & otomatik ölçekleme, `vite-plugin-pwa` kurulumu (`manifest` + ikonlar + `InstallAppButton`), teneffüs ısı haritası, zayi/ikram maliyet raporu ve otomatik tedarik/satın alma Excel dışa aktarımı eklendi (`0015_stage3_ops.sql`). | `schema:build` (15 migration), `npm run build` (PWA SW), `vitest run` (36/36 test) doğrulandı |
| 2026-11-30 | Altyapı (Ön Çalışma) | Ürün bazlı stok takibi, uyarı limiti (`Son X adet`), otomatik `Tükendi`, `stock_movements` günlüğü ve 3 iade kuralı eklendi (`0012_stock_management.sql`). | `schema:build`, `npm run build`, `vitest run` (29/29 test) |
