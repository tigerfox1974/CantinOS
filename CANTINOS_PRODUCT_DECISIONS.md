# CantinOS — Ürün Kararları ve Geliştirme Kapsamı

Bu belge, proje geliştirme görüşmelerinde kesinleşen ürün kararlarını tek yerde toplar. Teknik uygulama planı bu kararları esas almalıdır.

## 1. Ürün amacı ve kullanım ortamı

- CantinOS, şimdilik **tek şubeli** bir kantin yönetim sistemidir.
- Müşteri menüsüne hem doğrudan bağlantıdan hem kantindeki QR koddan ulaşır.
- Müşteriler çoğunlukla kendi telefonlarını kullanır.
- Mutfak ve kasa tablet/bilgisayar kullanır; bekleme ekranı TV'de çalışır.
- Kasada QR/barkod okuyucu veya kamera bulunabilir.
- Saat dilimi `Asia/Nicosia` olarak kalacaktır.
- Arayüz ve operasyon dili Türkçedir.

## 2. Roller ve yetkiler

İlk gerçek kullanımta planlanan ekip:

- 2 mutfak çalışanı
- 2 kasiyer
- 2 yönetici

### Müşteri

- Misafir olarak, giriş yapmadan sipariş verebilir.
- İsterse müşteri hesabı oluşturabilir.
- Misafir siparişleri daha sonra bir müşteri hesabına aktarılmaz.
- Giriş yapılmış hesapla oluşturulan siparişler; geçmiş, puan ve favori özelliklerine dâhil olur.

### Mutfak

- Ortak sipariş kuyruğundan çalışır; siparişler belirli bir mutfak çalışanına atanmaz.
- Yalnızca sipariş numarası, hedef teslim saati, ürünler ve notları görür.
- Müşteri adı, telefon, ödeme ve fiyat verilerini görmez.
- Siparişi iptal etmez veya düzenlemez; yalnızca sorun bildirir.

### Kasiyer

- `NEW`, `PREPARING` ve `READY` durumundaki tüm aktif siparişleri görür.
- Siparişi yalnızca `READY` durumundayken teslim eder.
- Kayıtlı müşteriyi müşteri numarası, telefon, e-posta veya QR/barkod ile bulabilir.
- Müşterinin adı, puanı ve sipariş geçmişini görebilir.
- Yönetici yokken, mutfağın bildirdiği sorunları çözebilir ve ödeme öncesinde sipariş/ürün iptali yapabilir.
- Stok ekleme ve stok düzeltme yapabilir; tüm hareketler kayda geçer.

### Yönetici

- Ürün, kategori, teslim saati, stok ve online sipariş ayarlarını yönetir.
- Ürünü geçici olarak "tükendi" durumuna alma yetkisi yalnızca yöneticidedir.
- Sorunlu siparişlerde iptal veya kısmi devam kararını verir.
- Ayrıntılı raporlar, Excel dışa aktarma, müşteri listesi ve denetim kayıtları yalnızca yöneticilere açıktır.
- Gün sonu kasa kapanışını yapar.

## 3. Müşteri hesabı

Müşteri hesabı herkese açıktır; yalnızca belirli bir okulun öğrencileriyle sınırlı değildir.

### Kayıt bilgileri

- Zorunlu: ad-soyad, telefon, e-posta, şifre.
- İsteğe bağlı: okul numarası.
- Her kayıtlı müşteriye sistemin ürettiği, değişmeyen bir müşteri numarası verilir. Örnek: `C-10001`.
- Müşteri kendi ad-soyad, telefon ve e-posta bilgilerini sonradan güncelleyebilir.

### Hesap özellikleri

- Sipariş geçmişi yalnızca giriş yapılmış hesapla verilen siparişlerden oluşur.
- Kasadan müşterinin hesabına işlenen siparişler de müşterinin kendi geçmişinde görünür.
- Favoriler iki kaynakla oluşur:
  - müşterinin elle seçtiği favoriler;
  - sistemin sipariş geçmişinden çıkardığı sık alınan ürünler.
- Müşteri hesabı QR/barkod gösterir.
- Müşteri puanı, yalnızca kayıtlı müşterinin **teslim edilmiş** siparişi sonrasında kazanılır.
- Puan bakiyesi hesapta görünür.
- Puan harcama, indirim, kupon veya ücretsiz ürün kuralları daha sonraki sürümde kararlaştırılacaktır.

## 4. Sipariş ve teslim akışı

### Sipariş numarası

- Sipariş numarası sistem genelinde sürekli artan ve tekil kalır.
- Müşteri ve bekleme ekranında `#1048` biçiminde gösterilir.
- Günlük olarak yeniden `1`den başlamaz.

### Teslim zamanı

- Yalnızca gün içi sipariş alınır; ileri günler için ön sipariş yoktur.
- Yönetici teslim saatlerini ekler, düzenler, sıralar ve geçici olarak açıp kapatır.
- Müşteri aktif teslim saatlerinden birini seçebilir.
- Müşteri ayrıca gün içinde özel bir saat seçebilir.
- Özel saatler 5 dakikalık aralıklarla seçilir: `10:30`, `10:35`, `10:40` gibi.
- Teslim saatlerinde kapasite sınırı uygulanmaz; yoğunlukta da müşteri aynı saati seçebilir.

### Sıra ve tahmini süre

- Müşteriye, yalnızca seçtiği aynı teslim saati içindeki sırası gösterilir.
- Tahmin kesin dakika geri sayımı olarak verilmez.
- Uygun biçim: tahmini hazır olma zaman aralığı. Örnek: `Tahmini hazır olma: 10:28–10:32`.
- Yoğunluk/gecikme için ayrıca müşteri bildirimi gösterilmesi zorunlu değildir.

### Müşteri iptali

- Sipariş kendiliğinden iptal edilmez.
- Müşteri takip ekranındaki iptal düğmesine bilinçli olarak basar.
- İptal yalnızca ilk 30 saniye içinde ve sipariş `NEW`/beklemede iken mümkündür.
- Mutfak siparişi `PREPARING` durumuna aldığı anda müşteri iptali kapanır; 30 saniye dolmamış olsa da iptal edilemez.
- Müşteri siparişi düzenlemez; gerekiyorsa uygun süre içinde iptal eder ve yeni sipariş oluşturur.

### Ödeme ve iptal sınırı

- Online siparişlerde ödeme teslim sırasında nakit veya kartla alınır.
- Online kartla ödeme kapsam dışıdır.
- İptal veya ürün çıkarma yalnızca ödeme alınmadan önce yapılabilir.
- Ödeme alındıktan sonra hiçbir rol iade veya iptal yapamaz.
- Bu nedenle kasiyer ödeme almadan önce sipariş içeriğini kesinleştirir.

### Teslim alınmayan sipariş

- Seçilen teslim saatinden 15 dakika sonra sipariş için dikkat çekici uyarı görünür.
- Sistem siparişi otomatik olarak "teslim alınmadı" diye kapatmaz.
- Kasiyer veya yönetici siparişin gerçekten teslim alınmadığını manuel olarak kesinleştirir.
- Teslim alınmayan siparişte stok, ürün bazındaki geri ekleme kuralına göre güncellenir.

## 5. Kısmi sipariş sorunu ve iptali

Bir siparişte bazı ürünler hazırlanamazken diğerleri mevcut olabilir. Örnek: tost ekmeği yoktur, ayran stoktadır.

- Mutfak yalnızca sorunu bildirir.
- Yönetici normalde, yönetici yoksa kasiyer sorunu çözer.
- Sistem tüm siparişi otomatik iptal etmez.
- Mevcut ürünlerle sipariş devam eder.
- Müşteri takip ekranında hangi ürünün hazırlanamadığı açıkça görünür.
- Müşteri siparişini kasada gördüğünde, ödeme öncesinde:
  - yalnızca hazırlanamayan ürünü;
  - başka bir ürünü;
  - veya tüm siparişi iptal ettirebilir.
- Kasiyer işlem için iptal nedenini kaydeder.
- Sipariş tutarı kalan ürünlere göre otomatik yeniden hesaplanır.
- Müşteri takip ekranı güncel ürünleri ve iptal edilen kalemleri gösterir.

## 6. Ürün türleri ve mutfak akışı

### Hazırlama gerektirmeyen ürünler

Ayran, bisküvi vb. paketli ürünler için:

- Sipariş yalnızca bu ürünlerden oluşuyorsa mutfak adımı atlanır ve sipariş doğrudan `READY` olur.
- Siparişte hem tost hem ayran varsa sipariş, hazırlanacak ürün hazır olana kadar `PREPARING` kalır; ayran teslim için bekletilir.

### Ürün kapanması

- Tükenen veya geçici kapatılan ürün menüden gizlenmez.
- Müşteriye `Tükendi` durumuyla gösterilir ve sepete eklenemez.
- Ürünü manuel olarak `Tükendi` durumuna yalnızca yönetici alabilir.

### Hızlı seçenekler

- Örnek: `Domatessiz`, `Ketçapsız`, `Mayonezsiz`.
- İlk sürümde yalnızca mutfağa iletilen notlardır; fiyat değiştirmezler.
- Kategori ikonları ve ürün hızlı seçenekleri gerçek Supabase ortamında yönetim ekranından yeniden okunurken kaybolmayacak şekilde düzeltilmelidir.

## 7. Stok yönetimi

### Temel model

- İlk sürüm ürün bazlı sürekli stok sistemi kullanır.
- Önceki günün kalan stoğu sonraki güne taşınır.
- Yönetici veya kasiyer yeni teslimat geldikçe miktar ekler.
- Malzeme/reçete bazlı stok daha sonraki aşamadır.

Örnek:

```text
Ayran mevcut stok: 8
Yeni teslimat: +24
Yeni stok: 32
```

### Sipariş ve stok ilişkisi

- Stok sipariş oluşturulunca rezerve edilir; teslim anına kadar başka siparişe satılamaz.
- Sipariş iptal edilirse uygun ürünlerin stoğu geri açılır.
- Teslim edildiğinde rezervasyon kesin satışa dönüşür.
- Teslim alınmayan siparişler için stok, ürün kuralına göre geri açılır.

### Sipariş dışı hareketler

- Bozulma/zayi, ikram, personel tüketimi ve sayım farkı ayrı stok hareketi olarak kaydedilir.
- Her stok hareketinde kullanıcı, zaman, miktar ve neden bulunur.

### İptalde stoğa geri ekleme kuralı

Her ürün için yöneticinin seçtiği bir geri ekleme kuralı bulunur:

```text
Her zaman ekle
  Ayran, paketli bisküvi gibi yeniden satılabilir ürünler.

Hazırlık başladıysa ekleme
  Tost, sıcak yemek gibi hazırlanmış ürünler.

Yönetici karar versin
  Duruma göre değişen ürünler.
```

- Sipariş `NEW` durumundayken iptal edilirse tüm kalemler geri eklenir.
- `PREPARING` veya `READY` sonrası iptallerde ürünün geri ekleme kuralı kullanılır.

## 8. Raporlama, kasa ve denetim

### Yalnızca yöneticinin göreceği raporlar

- Günlük, haftalık ve aylık ciro.
- Nakit ve kart tahsilatları.
- İptal ve ödeme öncesi ürün çıkarma kayıtları.
- En çok ve en az satan ürünler.
- Stok durumu, stok hareketleri, tükenen ürünler ve kritik stoklar.
- Teslim saati yoğunluğu.
- Hazırlama süreleri.
- Teslim alınmayan siparişler.
- Personel bazlı işlem özetleri: kasiyer ödeme/iptal işlemleri, mutfak durum değişimleri.
- Excel dışa aktarma.

### Kasa kapanışı

- Gün sonunda yönetici gerçek nakit tutarını girer.
- Sistem beklenen nakitle gerçek nakdi karşılaştırır.
- Nakit-kart ayrımı görünür.
- Kasa farkı aynı gün incelenebilir.

### İşlem geçmişi

Yöneticiler şu değişikliklerin kimin tarafından, ne zaman ve gerekçeyle yapıldığını görebilir:

- ürün fiyatı ve ürün durumu değişiklikleri;
- kategori ve teslim saati değişiklikleri;
- stok hareketleri;
- sipariş ve ürün kalemi iptalleri;
- müşteri hesabına bağlı kasa işlemleri.

### Tarihsel veri kuralı

- Ürün fiyatı değişirse yalnızca yeni siparişleri etkiler.
- Eski siparişlerdeki ürün, fiyat ve ilgili rapor bilgileri değişmeden kalır.

## 9. Çevrimdışı davranış ve PWA

- CantinOS tüm roller için kurulabilir PWA olacaktır.
- Müşteri telefona; mutfak, kasa ve yönetim cihazlara uygulama gibi kurabilir.
- İnternet bağlantısı yokken hiçbir sipariş, stok, ödeme, teslim veya yönetim işlemi yapılmaz.
- Müşteri son görülen menüyü yalnızca inceleyebilir; sipariş veremez.
- Personel ekranlarında işlem düğmeleri kapanır ve bağlantı uyarısı görünür.
- Bağlantı gelince güncel veri yeniden yüklenir.
- Sepetin cihazda kısa süreli korunması isteğe bağlı kullanıcı deneyimi geliştirmesidir; sipariş tamamlanınca sepet temizlenir.

## 10. Kapsam dışı veya sonraya bırakılanlar

- Online kart ödemesi.
- Ödeme sonrası iade ve iptal.
- Kampanya, indirim ve saat bazlı dinamik fiyat.
- Çoklu şube/okul yönetimi.
- İleri günler için ön sipariş.
- Harici SMS, WhatsApp veya e-posta bildirimleri.
- Mutfak çalışanına sipariş atama.
- Vardiya giriş/çıkış takibi.
- Ürün alerjen/içerik bilgileri.
- Fiyatı değiştiren ürün seçenekleri.
- Otomatik fiziksel fiş yazdırma; mevcut manuel yazdırma yeterlidir.
- Malzeme/reçete bazlı stok.

## 11. Açık ama geliştirmeyi engellemeyen kararlar

Bu konular daha sonraki sürüm planında netleştirilebilir:

1. Puanın neye dönüştürüleceği: indirim, kupon, ücretsiz ürün veya başka ödül.
2. Puan kazanım oranı ve olası geçerlilik süresi.
3. ~~Kritik stok eşiğinin ürün bazında tanımlanıp tanımlanmayacağı.~~ *(Netleştirildi ve uygulandı: her ürün için ayrı `low_stock_threshold` uyarı limiti tanımlanır, varsayılan 5; satış noktalarında kritik eşik ve altında `Son X adet` gösterilir.)*
4. Sepetin cihazda ne kadar süre korunacağı.
5. Müşteri hesabı doğrulama, şifre yenileme ve hesap silme deneyiminin ayrıntıları.
6. Özel teslim saati için tahmini hazırlama aralığının kesin hesaplama yöntemi.

## 12. Mevcut projede düzeltilmesi gereken doğrulanmış noktalar

1. Yönetim ekranının gerçek Supabase yanıtı kategori `icon` bilgisini ve ürün `quickModifiers` bilgisini döndürmüyor. Sayfa yenilenip ürün/kategori tekrar kaydedildiğinde bu veriler kaybolabilir.
2. Kasiyer ekranında "Hazırlanıyor" sekmesi bulunmasına rağmen normal `NEW` ve `PREPARING` siparişleri arka uçta kasiyere gönderilmiyor. Kasiyer görünürlüğü `NEW`, `PREPARING`, `READY` olacak biçimde düzeltilmelidir.
3. Mevcut iade akışı, bu belgedeki "ödeme sonrasında iade/iptal yok" kararına göre kaldırılmalı veya devre dışı bırakılmalıdır.
4. Mevcut sipariş modeline müşteri hesabı, müşteri numarası, puan, favoriler, kısmi sorun çözümü ve teslim alınmama durumları eklenmelidir. *(Ürün bazlı stok takibi, stok 0 olunca otomatik `Tükendi`, stok uyarı limiti, stok hareket günlüğü ve iptal/iade geri ekleme kuralları eklendi.)*

## 13. Stok uygulaması güncel durum incelemesi — 1 Aralık 2026

Bu bölüm, `dbe4af2` numaralı stok geliştirmesi sonrasında mevcut kodun okunarak incelenmesiyle hazırlanmıştır. İnceleme sırasında stok kodları değiştirilmemiştir.

### 13.1 İncelenen stok bileşenleri

- `database/migrations/0012_stock_management.sql`
- `database/schema.sql`
- `database/seed.demo.sql`
- `src/components/StockManagementModal.tsx`
- `src/features/manager/catalog/ProductFormModal.tsx`
- `src/features/manager/CatalogTab.tsx`
- `src/features/manager/OverviewTab.tsx`
- `src/features/manager/reports/ReportsTab.tsx`
- `src/features/manager/orders/RestockDecisionList.tsx`
- `src/features/cashier/CashierPage.tsx`
- `src/features/cashier/ReadyOrdersPanel.tsx`
- müşteri ürün kartı, sepet ve ödeme formu
- `src/lib/api.ts`, `src/lib/mock-rpc.ts`, `src/lib/stock.ts`
- TypeScript alan tipleri, Vitest testleri ve SQL kabul senaryosu

### 13.2 Tamamlanmış stok özellikleri

#### Veritabanı ve veri bütünlüğü

- Ürüne aşağıdaki alanlar eklenmiştir:
  - stok takibini açma/kapatma;
  - kullanılabilir stok miktarı;
  - ürün bazlı kritik stok eşiği;
  - iptalde stoğa geri ekleme kuralı;
  - ürünün stok nedeniyle otomatik kapandığını belirten işaret.
- Negatif stok ve negatif kritik eşik veritabanı kısıtlarıyla engellenmiştir.
- Stok hareketleri ayrı ve değiştirilemez `stock_movements` tablosunda tutulmaktadır.
- Ürün, tarih ve sipariş bağlantısı için gerekli temel indeksler eklenmiştir.
- Stok hareket tablosunda RLS açıktır; doğrudan tablo yetkileri geri alınmıştır.
- Sipariş oluşturulurken ürünler kimlik sırasına göre kilitlenerek stok atomik biçimde düşülmektedir. Aynı son ürünü iki kişinin eşzamanlı almaya çalışması durumunda fazla satışın önlenmesi hedeflenmiştir.
- Stok 0 olduğunda ürün otomatik olarak `CLOSED / Tükendi` olur.
- Yalnızca stok nedeniyle otomatik kapanmış ürün, yeniden stok eklenince otomatik satışa açılır. Manuel kapatılmış ürün kendiliğinden açılmaz.

#### Stok hareketleri

Aşağıdaki hareket türleri uygulanmıştır:

- yeni teslimat/stok girişi;
- sipariş rezervasyonu;
- sipariş iptalinde geri dönüş;
- ödeme iadesinde geri dönüş;
- zayi/bozulma;
- ikram;
- personel tüketimi;
- sayım düzeltmesi;
- manuel stok sıfırlama.

Her hareket; önceki miktar, değişim, sonraki miktar, ürün, personel, sipariş bağlantısı, zaman ve isteğe bağlı not tutmaktadır.

#### Yönetici ve kasiyer arayüzleri

- Ürün formunda stok takibi, ilk miktar, kritik eşik ve geri ekleme kuralı ayarlanabilmektedir.
- Katalog ekranında stok adedi, kritik eşik, tükenme ve otomatik/manüel kapanma durumu görülmektedir.
- Stok yönetim modalında ürün arama, yalnız kritik ürünleri filtreleme, stok ekleme, sayım düzeltme, zayi, ikram, personel tüketimi ve sıfırlama işlemleri bulunmaktadır.
- Stok hareket geçmişi personel ve not bilgisiyle gösterilmektedir.
- Stok modalına hem yönetici hem kasiyer ulaşabilmektedir.
- Yönetici genel bakış ekranında kritik stok sayısı gösterilmektedir.
- Rapor ekranında güncel kritik/tükenen ürünler ve son 50 stok hareketi gösterilmektedir.

#### Müşteri ve kasa deneyimi

- Müşteri menüsünde kritik eşik ve altındaki ürünlerde `Son X adet` bilgisi gösterilmektedir.
- Ürün kartı ve sepet, mevcut stoktan fazla adet seçilmesini önlemektedir.
- Menü canlı güncellendiğinde sepetteki stok bilgisi de güncellenmektedir.
- Sunucu tarafı kontrolü istemci kontrolünden bağımsızdır; istemci atlatılsa bile yetersiz stokta sipariş reddedilir.
- Kasa siparişinde de stok rezervasyonu uygulanmaktadır.

#### Demo ve test desteği

- Demo verileri stok alanlarıyla genişletilmiştir.
- Demo RPC katmanı gerçek veritabanındaki temel stok davranışlarını taklit etmektedir.
- Stok yardımcıları ve temel demo stok akışları için Vitest testleri eklenmiştir.
- 1 Aralık 2026 incelemesinde 7 test dosyasındaki toplam 29 Vitest testi geçmiştir.
- TypeScript `--noEmit` denetimi hata vermeden tamamlanmıştır.

### 13.3 İş kararlarıyla çelişen mevcut davranışlar

#### Kasiyerin ürünü manuel olarak `Tükendi` yapabilmesi

Kararlaştırılan iş kuralı: kasiyer stok ekleme ve stok düzeltme yapabilir; ürünü manuel `Tükendi` durumuna alma yetkisi yalnızca yöneticide olmalıdır.

Mevcut uygulamada ise:

- kasiyer stok modalından `Stoğu Sıfırla (Tükendi Yap)` işlemini kullanabilir;
- kasiyer sipariş ekranından ürünü doğrudan tükendi işaretleyebilir;
- veritabanındaki `staff_adjust_stock` ve `staff_mark_product_out_of_stock` RPC'leri bu işlemlere `CASHIER` rolünü de kabul eder.

Gerekli geliştirme:

- kasiyer için manuel sıfırlama ve doğrudan `Tükendi` işlemleri arayüzden kaldırılmalıdır;
- yetki yalnız arayüzde değil RPC içinde de `MANAGER` rolüyle sınırlandırılmalıdır;
- kasiyerin normal teslimat, sayım, zayi, ikram ve personel tüketimi işlemleri korunmalıdır.

#### Ödeme sonrası iade akışının devam etmesi

Kesinleşen ürün kararı: ödeme alındıktan sonra iade veya iptal yapılmayacaktır.

Mevcut stok geliştirmesinde ise ödeme iadesi için `ORDER_REFUND_RETURN`, iade RPC'si ve yönetici iade modalı geliştirilmiştir. Bu yapı son ürün kararıyla çelişmektedir.

Gerekli geliştirme:

- ödeme sonrası iade arayüzü ve RPC erişimi kaldırılmalı veya devre dışı bırakılmalıdır;
- stok geri dönüşü yalnız ödeme öncesi tam/kısmi iptal akışına bağlanmalıdır;
- geçmiş veritabanı kayıtları korunmalı, ancak yeni iade işlemi oluşturulmamalıdır.

#### Kasiyerin ödeme öncesi kısmi/tam iptal yetkisinin bulunmaması

Kararlaştırılan akışta yönetici yoksa kasiyer ödeme öncesinde sorunlu ürünü veya tüm siparişi iptal edebilmelidir. Mevcut uygulamada:

- `staff_cancel_order` yalnız yönetici rolünü kabul etmektedir;
- sipariş kalemlerini düzenleyen `staff_adjust_order` yalnız yönetici rolünü kabul etmektedir;
- kasiyer arayüzünde ürün bazlı ödeme öncesi iptal akışı yoktur.

Bu nedenle stok geri ekleme altyapısı bulunmasına rağmen kararlaştırılan kasiyer operasyonu tamamlanmamıştır.

### 13.4 Doğrulanmış hata ve riskler

#### Kritik: kısmi sipariş düzeltmesinden sonra tam iptalde stok geri dönmeyebilir

Sipariş düzenleme sırasında çıkarılan ürünler `ORDER_CANCEL_RETURN` hareketiyle stoğa eklenmektedir. Daha sonra aynı sipariş tamamen iptal edilirse `return_order_stock` fonksiyonu, siparişte daha önce herhangi bir `ORDER_CANCEL_RETURN` hareketi gördüğü için tüm işlemi sonlandırmaktadır.

Örnek:

```text
Sipariş: 1 tost + 1 ayran
Yönetici tostu siparişten çıkardı → tost stoğa döndü.
Daha sonra kalan ayranla birlikte sipariş tamamen iptal edildi.
Fonksiyon önceki tost hareketini gördüğü için ayranı stoğa döndürmeyebilir.
```

Gerekli geliştirme:

- idempotency kontrolü sipariş geneli yerine ürün ve iade edilen miktar bazında yapılmalıdır;
- her ürün için rezerve edilen, daha önce geri dönen ve hâlâ geri dönmesi gereken miktar hesaplanmalıdır;
- aynı iptal isteğinin iki kez çalışması çift stok artışına yol açmamalıdır.

#### SQL kabul testinde tanımsız değişken

Stok kabul senaryosu ürün oluştururken `v_cat_id` kullanmaktadır; testin tanımladığı kategori değişkeni ise `v_cat` adındadır. Bu nedenle stok SQL kabul bölümü mevcut hâliyle çalışmayabilir.

Gerekli geliştirme:

- `v_cat_id` kullanımı doğru değişkenle değiştirilmelidir;
- SQL kabul testi gerçek geçici/local Supabase veritabanında çalıştırılmalıdır;
- Vitest'in geçmesi, SQL kabul testinin geçtiği anlamına gelmemektedir.

#### Stok hareketi olmayan üründe yanlış hareketlerin gösterilmesi

Stok modalında seçilen ürüne ait hareket bulunamazsa, bileşen seçilen ürün için boş durum göstermek yerine diğer ürünlerin son hareketlerini göstermektedir. Bu durum kullanıcıya yanlış ürünün hareketlerini seçili ürüne aitmiş gibi gösterebilir.

Gerekli geliştirme: seçili ürünün hareketi yoksa yalnızca `Bu ürüne ait stok hareketi yok` mesajı gösterilmelidir.

#### Stok nedeni/açıklaması her işlemde zorunlu değil

Karar belgesinde stok hareketinin nedeninin kayda geçmesi istenmiştir. Mevcut arayüz ve RPC'de açıklama isteğe bağlıdır. Hareket türü temel nedeni verir; ancak sayım farkı, zayi, manuel sıfırlama ve olağan dışı düzeltmeler için ayrıntılı açıklama kaybolabilir.

Önerilen kural:

- yeni teslimatta not isteğe bağlı olabilir;
- sayım düzeltmesi, zayi, ikram, personel tüketimi ve manuel sıfırlamada açıklama zorunlu olmalıdır;
- doğrulama hem arayüzde hem RPC içinde yapılmalıdır.

### 13.5 Kısmen tamamlanmış veya eksik stok bağlantıları

#### Hazırlama gerektirmeyen ürün

Ayran/bisküvi gibi ürünlerin mutfak adımını atlayıp doğrudan `READY` olmasını sağlayacak ürün alanı ve sipariş durumu hesabı henüz yoktur. `stock_restock_rule`, ürünün yeniden stoğa konulup konulmayacağını belirler; ürünün hazırlanıp hazırlanmadığını belirlemez.

Gerekli alan örneği: `requiresPreparation` veya eşdeğer bir ürün özelliği.

#### Müşterinin 30 saniyelik iptali

Müşterinin `NEW` durumundaki siparişi ilk 30 saniye içinde iptal etmesi ve stok rezervasyonunun güvenli biçimde geri açılması henüz uygulanmamıştır.

#### Teslim alınmayan sipariş

Teslim saatinden 15 dakika sonra uyarı verme, kasiyer/yönetici tarafından `teslim alınmadı` olarak kesinleştirme ve ürün bazlı stok geri dönüşü henüz uygulanmamıştır.

#### Online sipariş adet sınırları

Kararlaştırılan sınır, online siparişte toplam en fazla 10 ürün ve aynı üründen en fazla 5 adettir. Mevcut müşteri ve SQL sınırı satır başına 50 adettir; toplam 10 sınırı yoktur. Stok miktarı yeterli olduğu sürece daha yüksek adet sipariş edilebilir.

#### Stok raporları

Mevcut rapor ekranı yalnız:

- güncel stok fotoğrafını;
- son 50 genel stok hareketini

göstermektedir. Rapor tarih filtresi stok hareketlerine uygulanmamaktadır ve stok hareketleri Excel çıktısına dâhil değildir.

Tam raporlama için gerekenler:

- tarih aralığına göre stok hareketi;
- ürün, kategori, hareket türü ve personel filtresi;
- dönem başı, giriş, satış/rezervasyon, diğer çıkışlar ve dönem sonu miktarı;
- zayi, ikram, personel tüketimi ve sayım farkı özetleri;
- Excel'e stok özeti ve stok hareket sayfaları.

### 13.6 Stok geliştirmesinde korunması gereken doğru teknik yaklaşımlar

- Stok kontrolü yalnız istemciye bırakılmamalı; veritabanı işlemi içinde kalmalıdır.
- Ürün satırları `FOR UPDATE` ile kilitlenmeye devam etmelidir.
- Birden fazla ürün kilitlenirken sabit ürün kimliği sırası korunmalıdır; bu, kilitlenme/deadlock riskini azaltır.
- Stok rezervasyonu ile sipariş oluşturma aynı veritabanı transaction'ında kalmalıdır.
- Negatif stok veritabanı kısıtı ve RPC kontrolü birlikte korunmalıdır.
- Stok hareketleri değiştirilemez olmalı; düzeltme yeni ters hareketle yapılmalıdır.
- Manuel kapatılmış ürün, stok eklenince otomatik açılmamalıdır.
- Arayüz yetkilendirmesine güvenilmemeli; rol kontrolü RPC içinde uygulanmalıdır.

### 13.7 Gerekli stok test matrisi

#### Veritabanı/entegrasyon testleri

1. Aynı son ürünü iki eşzamanlı sipariş almaya çalıştığında yalnızca biri başarılı olmalıdır.
2. Yetersiz stokta siparişin tamamı geri alınmalı; yarım sipariş veya yarım stok hareketi kalmamalıdır.
3. Stok 0 olduğunda ürün otomatik kapanmalı, stok eklenince yalnız otomatik kapanmışsa açılmalıdır.
4. Manuel kapalı ürüne stok eklemek ürünü satışa açmamalıdır.
5. `ALWAYS`, `IF_NOT_PREPARING` ve `MANAGER_DECIDES` kuralları `NEW`, `PREPARING` ve `READY` durumlarında ayrı ayrı test edilmelidir.
6. Kısmi ürün çıkarma sonrasında tam iptal kalan tüm uygun ürünleri tam bir kez stoğa döndürmelidir.
7. Aynı iptal RPC'sinin tekrar çağrılması çift stok artışına yol açmamalıdır.
8. Kasiyer normal stok hareketi girebilmeli; manuel `Tükendi` yapamamalıdır.
9. Mutfak hiçbir stok yönetim RPC'sini kullanamamalıdır.
10. Online sipariş toplam 10 ve ürün başına 5 adet sınırını aşamamalıdır.

#### Arayüz testleri

1. Kritik ve tükenen ürün rozetleri müşteri, kasa ve yönetici ekranında doğru görünmelidir.
2. Menü canlı güncellenince sepet stok sınırı güncellenmelidir.
3. Seçili üründe hareket yoksa başka ürünlerin hareketleri gösterilmemelidir.
4. Kasiyer ekranında yöneticiye özel stok işlemleri görünmemelidir.
5. Zorunlu açıklama gereken hareketler açıklamasız gönderilememelidir.
6. Kısmi iptal sonrası yeni toplam ve stok geri dönüşü doğru gösterilmelidir.

### 13.8 Stok alanında geliştirme işi listesi

Bu liste genel proje önceliğini belirlemez; yalnızca stok alanında bulunan işlerin kapsamını kaydeder.

- Stok iade idempotency hatasını ürün/miktar bazında düzeltmek.
- SQL kabul testindeki `v_cat_id` hatasını düzeltmek ve testi gerçek local/geçici veritabanında çalıştırmak.
- Kasiyerin manuel `Tükendi` yetkisini hem arayüzden hem RPC'den kaldırmak.
- Ödeme sonrası iade akışını son ürün kararına göre kaldırmak/devre dışı bırakmak.
- Kasiyere ödeme öncesi ürün bazlı ve tam iptal yetkisi eklemek.
- Müşteri 30 saniyelik iptalini stok rezervasyonuyla birlikte uygulamak.
- Teslim alınmayan sipariş ve stok geri dönüşü akışını eklemek.
- Hazırlama gerektirmeyen ürün özelliğini ve otomatik `READY` davranışını eklemek.
- Online adet sınırlarını toplam 10 ve ürün başına 5 olarak uygulamak.
- Stok hareketi nedenlerini gerekli işlemlerde zorunlu yapmak.
- Stok modalındaki yanlış hareket listesi davranışını düzeltmek.
- Tarih ve filtre destekli ayrıntılı stok raporları ile Excel çıktısı eklemek.
- Yukarıdaki veritabanı ve arayüz testlerini otomatikleştirmek.

