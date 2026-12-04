import { beforeEach, describe, expect, it } from 'vitest'
import { publicApi, staffAdminApi, staffAuthApi, staffOrderApi, staffStockApi } from './api'
import { resetDemoStore } from './mock-rpc'

describe('yerel mock rpc motoru', () => {
  beforeEach(() => {
    resetDemoStore()
  })

  it('kamusal menüyü ve kategorileri döndürür', async () => {
    const menu = await publicApi.getMenu()
    expect(menu.onlineOrderingEnabled).toBe(true)
    expect(menu.categories.length).toBeGreaterThan(0)
    expect(menu.categories[0].products.length).toBeGreaterThan(0)
  })

  it('demo personel hesabı ile oturum açabilir', async () => {
    const loginRes = await staffAuthApi.login('kasa@cantinos.demo', 'Kasa123!')
    expect(loginRes.token).toBeDefined()
    expect(loginRes.staff.role).toBe('CASHIER')
    expect(loginRes.staff.displayName).toBe('Demo Kasa')

    const me = await staffAuthApi.me(loginRes.token)
    expect(me.displayName).toBe('Demo Kasa')
  })

  it('geçersiz parolada hata fırlatır', async () => {
    await expect(staffAuthApi.login('kasa@cantinos.demo', 'yanlis')).rejects.toThrow(
      'E-posta veya parola hatalı.',
    )
  })

  it('online sipariş oluşturup takip edebilir', async () => {
    const menu = await publicApi.getMenu()
    const firstProduct = menu.categories[0].products[0]

    const orderRes = await publicApi.createOnlineOrder({
      customerName: 'Test Müşteri',
      customerPhone: '0555 123 4567',
      delivery: { type: 'NOW' },
      items: [{ productId: firstProduct.id, quantity: 2 }],
    })

    expect(orderRes.orderNumber).toBeGreaterThanOrEqual(1001)
    expect(orderRes.totalAmount).toBe(firstProduct.price * 2)

    const trackRes = await publicApi.trackOrder(orderRes.orderNumber, orderRes.trackingToken)
    expect(trackRes).not.toBeNull()
    expect(trackRes?.order?.orderNumber).toBe(orderRes.orderNumber)
    expect(trackRes?.order?.items[0].productName).toBe(firstProduct.name)
  })

  it('kasa personeli sipariş oluşturup durum güncelleyebilir', async () => {
    const loginRes = await staffAuthApi.login('kasa@cantinos.demo', 'Kasa123!')
    const menu = await publicApi.getMenu()
    const prod = menu.categories[0].products[0]

    const cashierOrder = await staffOrderApi.createCashierOrder(loginRes.token, {
      paymentMethod: 'CASH',
      receivedAmount: prod.price * 2,
      items: [{ productId: prod.id, quantity: 1 }],
    })

    expect(cashierOrder.orderNumber).toBeGreaterThanOrEqual(1001)
    expect(cashierOrder.changeAmount).toBe(prod.price)

    const list = await staffOrderApi.list(loginRes.token)
    expect(list.some((o) => o.orderNumber === cashierOrder.orderNumber)).toBe(true)
  })

  it('sekme ve canlı senkronizasyon sipariş durumunu otomatik anında yansıtır', async () => {
    const kitchenLogin = await staffAuthApi.login('mutfak@cantinos.demo', 'Mutfak123!')
    const menu = await publicApi.getMenu()
    const prod = menu.categories[0].products[0]

    // 1. Müşteri online sipariş verir
    const created = await publicApi.createOnlineOrder({
      customerName: 'Ayşe Canlı',
      customerPhone: '0555 999 8877',
      delivery: { type: 'NOW' },
      items: [{ productId: prod.id, quantity: 1 }],
    })

    // 2. Mutfak tarafında sipariş anında görünür
    const kitchenOrders = await staffOrderApi.list(kitchenLogin.token)
    const foundInKitchen = kitchenOrders.find((o) => o.orderNumber === created.orderNumber)
    expect(foundInKitchen).toBeDefined()
    expect(foundInKitchen?.status).toBe('NEW')

    // 3. Mutfak siparişi "PREPARING" durumuna alır
    await staffOrderApi.setStatus(kitchenLogin.token, foundInKitchen!.id, 'PREPARING')

    // 4. Müşteri takip ekranı ve TV bekleme ekranı durumu anında güncel görür
    const track = await publicApi.trackOrder(created.orderNumber, created.trackingToken)
    expect(track?.order?.status).toBe('PREPARING')

    const displayOrders = await publicApi.displayOrders()
    expect(displayOrders.some((d) => d.orderNumber === created.orderNumber && d.status === 'PREPARING')).toBe(true)
  })

  it('stok 0 olunca ürünü otomatik Tükendi yapar, stok üstü siparişi engeller ve teslimatta yeniden açar', async () => {
    const manager = await staffAuthApi.login('yonetici@cantinos.demo', 'Yonetici123!')
    const cashier = await staffAuthApi.login('kasa@cantinos.demo', 'Kasa123!')

    // Poğaça başlangıçta 3 adet, uyarı limiti 5
    const menuBefore = await publicApi.getMenu()
    const pogaca = menuBefore.categories.flatMap((c) => c.products).find((p) => p.name === 'Poğaça')!
    expect(pogaca.trackStock).toBe(true)
    expect(pogaca.stockQuantity).toBe(3)

    // Stok üstü sipariş engellenir
    await expect(
      publicApi.createOnlineOrder({
        customerName: 'Ali Stok',
        customerPhone: '0555 111 2233',
        delivery: { type: 'NOW' },
        items: [{ productId: pogaca.id, quantity: 4 }],
      }),
    ).rejects.toThrow(/yeterli stok yok/i)

    // Son 3 adedi kasadan sat -> otomatik CLOSED + 'Tükendi' olmalı
    await staffOrderApi.createCashierOrder(cashier.token, {
      paymentMethod: 'CARD',
      items: [{ productId: pogaca.id, quantity: 3 }],
    })

    const menuAfterEmpty = await publicApi.getMenu()
    const pogacaEmpty = menuAfterEmpty.categories.flatMap((c) => c.products).find((p) => p.id === pogaca.id)!
    expect(pogacaEmpty.availabilityStatus).toBe('CLOSED')
    expect(pogacaEmpty.availabilityNote).toBe('Tükendi')
    expect(pogacaEmpty.stockQuantity).toBe(0)

    // Kasiyer +12 teslimat ekleyince otomatik yeniden ACTIVE açılır
    await staffStockApi.adjust(cashier.token, pogaca.id, 'RESTOCK', 12, 'Sabah teslimatı')
    const menuAfterRestock = await publicApi.getMenu()
    const pogacaReopened = menuAfterRestock.categories.flatMap((c) => c.products).find((p) => p.id === pogaca.id)!
    expect(pogacaReopened.availabilityStatus).toBe('ACTIVE')
    expect(pogacaReopened.stockQuantity).toBe(12)

    // Yönetici manuel kapattıysa stok eklense bile kapalı kalır
    await staffAdminApi.setProductAvailability(manager.token, pogaca.id, 'CLOSED', 'Bakım', true)
    await staffStockApi.adjust(cashier.token, pogaca.id, 'RESTOCK', 5, 'Ek teslimat')
    const adminProducts = await staffAdminApi.adminProducts(manager.token)
    const pogacaAdmin = adminProducts.find((p) => p.id === pogaca.id)!
    expect(pogacaAdmin.availabilityStatus).toBe('CLOSED')
    expect(pogacaAdmin.stockQuantity).toBe(17)
  })

  it('iptal ve iadede 3 stok geri ekleme kuralını doğru uygular', async () => {
    const manager = await staffAuthApi.login('yonetici@cantinos.demo', 'Yonetici123!')
    const kitchen = await staffAuthApi.login('mutfak@cantinos.demo', 'Mutfak123!')
    const cashier = await staffAuthApi.login('kasa@cantinos.demo', 'Kasa123!')

    const prods = await staffAdminApi.adminProducts(manager.token)
    const ayran = prods.find((p) => p.name === 'Ayran')! // ALWAYS
    const tost = prods.find((p) => p.name === 'Kaşarlı Tost')! // IF_NOT_PREPARING
    const ton = prods.find((p) => p.name === 'Ton Balıklı Sandviç')! // MANAGER_DECIDES

    const order = await publicApi.createOnlineOrder({
      customerName: 'İade Test',
      customerPhone: '0555 222 3344',
      delivery: { type: 'NOW' },
      items: [
        { productId: ayran.id, quantity: 2 },
        { productId: tost.id, quantity: 1 },
        { productId: ton.id, quantity: 1 },
      ],
    })

    // Mutfak siparişi PREPARING aşamasına geçirsin
    await staffOrderApi.setStatus(kitchen.token, order.orderId, 'PREPARING')

    // Kasa ödeme alsın (tam iade senaryosu için)
    const orders = await staffOrderApi.list(cashier.token)
    const target = orders.find((o) => o.id === order.orderId)!
    await staffOrderApi.takePayment(cashier.token, target.id, 'CARD')

    // Yönetici Ton Balıklı Sandviç seçilmeden iptal ederse:
    // Ayran (ALWAYS) +2 döner, Tost (IF_NOT_PREPARING, PREPARING olduğu için) dönmez, Ton (MANAGER_DECIDES, seçilmediği için) dönmez
    await staffOrderApi.cancel(manager.token, target.id, 'Müşteri vazgeçti', [])

    const afterCancel = await staffAdminApi.adminProducts(manager.token)
    expect(afterCancel.find((p) => p.id === ayran.id)!.stockQuantity).toBe(ayran.stockQuantity)
    expect(afterCancel.find((p) => p.id === tost.id)!.stockQuantity).toBe(tost.stockQuantity - 1)
    expect(afterCancel.find((p) => p.id === ton.id)!.stockQuantity).toBe(ton.stockQuantity - 1)

    // İptal edilmiş siparişe sonradan iade yapılınca stok ikinci kez geri eklenmez
    await staffOrderApi.refund(manager.token, target.id, 'CARD', target.totalAmount, 'İade tamamlandı')
    const afterRefund = await staffAdminApi.adminProducts(manager.token)
    expect(afterRefund.find((p) => p.id === ayran.id)!.stockQuantity).toBe(ayran.stockQuantity)
  })

  it('Aşama 1: spam, hatalı giriş kilidi, mutfak iptal görünürlüğü ve özet iade tutarlarını uygular', async () => {
    const manager = await staffAuthApi.login('yonetici@cantinos.demo', 'Yonetici123!')
    const kitchen = await staffAuthApi.login('mutfak@cantinos.demo', 'Mutfak123!')
    const cashier = await staffAuthApi.login('kasa@cantinos.demo', 'Kasa123!')

    const menu = await publicApi.getMenu()
    const tost = menu.categories.flatMap((c) => c.products).find((p) => p.name === 'Karışık Tost')!

    // 1. Aynı telefonla en fazla 5 aktif/ardışık online sipariş açılabilir
    const createdIds: string[] = []
    for (let i = 0; i < 5; i++) {
      const res = await publicApi.createOnlineOrder({
        customerName: `Spam Test ${i}`,
        customerPhone: '0555 888 7766',
        delivery: { type: 'NOW' },
        items: [{ productId: tost.id, quantity: 1 }],
      })
      createdIds.push(res.orderId)
    }

    await expect(
      publicApi.createOnlineOrder({
        customerName: 'Spam Test 6',
        customerPhone: '05558887766',
        delivery: { type: 'NOW' },
        items: [{ productId: tost.id, quantity: 1 }],
      }),
    ).rejects.toThrow(/çok fazla aktif veya ardışık sipariş/i)

    // 2. Kasiyer NEW siparişleri de aktif listede görür
    const cashierOrders = await staffOrderApi.list(cashier.token)
    expect(cashierOrders.some((o) => o.id === createdIds[0] && o.status === 'NEW')).toBe(true)

    // 3. Yönetici siparişi iptal edince mutfak yakın iptali bildirim için görür
    await staffOrderApi.cancel(manager.token, createdIds[0], 'Test iptali')
    const kitchenOrders = await staffOrderApi.list(kitchen.token)
    const cancelledInKitchen = kitchenOrders.find((o) => o.id === createdIds[0])
    expect(cancelledInKitchen?.status).toBe('CANCELLED')

    // 4. 5 hatalı giriş denemesi hesabı geçici kilitler
    for (let i = 0; i < 5; i++) {
      await expect(staffAuthApi.login('kasa@cantinos.demo', 'yanlis-parola')).rejects.toThrow(
        /E-posta veya parola hatalı/i,
      )
    }
    await expect(staffAuthApi.login('kasa@cantinos.demo', 'Kasa123!')).rejects.toThrow(
      /Çok fazla hatalı giriş denemesi/i,
    )
  })

  it('Aşama 2: hazırlıksız ürün direkt READY, 30 sn müşteri iptali, no-show ve DELIVERED_TODAY listesi', async () => {
    const manager = await staffAuthApi.login('yonetici@cantinos.demo', 'Yonetici123!')
    const kitchen = await staffAuthApi.login('mutfak@cantinos.demo', 'Mutfak123!')
    const cashier = await staffAuthApi.login('kasa@cantinos.demo', 'Kasa123!')

    const menu = await publicApi.getMenu()
    const allProducts = menu.categories.flatMap((c) => c.products)
    const su = allProducts.find((p) => p.name === 'Su')!
    const tost = allProducts.find((p) => p.name === 'Karışık Tost')!
    expect(su.requiresPrep).toBe(false)
    expect(tost.requiresPrep).toBe(true)

    // 1. Yalnız hazırlıksız ürün içeren online ve kasa siparişleri direkt READY açılır
    const onlineDrink = await publicApi.createOnlineOrder({
      customerName: 'Hızlı Su',
      customerPhone: '0555 333 2211',
      delivery: { type: 'NOW' },
      items: [{ productId: su.id, quantity: 1 }],
    })
    const trackedDrink = await publicApi.trackOrder(onlineDrink.orderNumber, onlineDrink.trackingToken)
    expect(trackedDrink?.order?.status).toBe('READY')

    const cashierDrink = await staffOrderApi.createCashierOrder(cashier.token, {
      paymentMethod: 'CASH',
      receivedAmount: su.price,
      items: [{ productId: su.id, quantity: 1 }],
    })
    const cashierActive = await staffOrderApi.list(cashier.token, 'ACTIVE')
    expect(cashierActive.find((o) => o.id === cashierDrink.orderId)?.status).toBe('READY')

    // 2. Kasiyer bu siparişi teslim edip DELIVERED_TODAY içinde salt-okunur görebilir
    await staffOrderApi.setStatus(cashier.token, cashierDrink.orderId, 'DELIVERED')
    const deliveredToday = await staffOrderApi.list(cashier.token, 'DELIVERED_TODAY')
    expect(deliveredToday.some((o) => o.id === cashierDrink.orderId && o.status === 'DELIVERED')).toBe(true)

    // 3. Kasiyer hazır kalmış onlineDrink siparişini No-Show (Teslim Alınmadı) olarak kapatabilir
    await staffOrderApi.markNoShow(cashier.token, onlineDrink.orderId)
    const trackedNoShow = await publicApi.trackOrder(onlineDrink.orderNumber, onlineDrink.trackingToken)
    expect(trackedNoShow?.order?.status).toBe('CANCELLED')

    // 4. Hazırlık gerektiren NEW online sipariş 30 sn içinde müşteri tarafından iptal edilebilir
    const stockBefore = (await staffAdminApi.adminProducts(manager.token)).find((p) => p.id === su.id)!.stockQuantity
    const mixOrder = await publicApi.createOnlineOrder({
      customerName: 'İptal Test',
      customerPhone: '0555 444 5566',
      delivery: { type: 'NOW' },
      items: [
        { productId: su.id, quantity: 2 },
        { productId: tost.id, quantity: 1 },
      ],
    })
    await publicApi.cancelOrder(mixOrder.orderNumber, mixOrder.trackingToken)
    const cancelledTrack = await publicApi.trackOrder(mixOrder.orderNumber, mixOrder.trackingToken)
    expect(cancelledTrack?.order?.status).toBe('CANCELLED')
    const stockAfterCancel = (await staffAdminApi.adminProducts(manager.token)).find((p) => p.id === su.id)!.stockQuantity
    expect(stockAfterCancel).toBe(stockBefore)

    // 5. Mutfak PREPARING aşamasına aldıktan sonra müşteri 30 sn iptali reddedilir
    const prepOrder = await publicApi.createOnlineOrder({
      customerName: 'Mutfak Başladı',
      customerPhone: '0555 777 8899',
      delivery: { type: 'NOW' },
      items: [{ productId: tost.id, quantity: 1 }],
    })
    await staffOrderApi.setStatus(kitchen.token, prepOrder.orderId, 'PREPARING')
    await expect(publicApi.cancelOrder(prepOrder.orderNumber, prepOrder.trackingToken)).rejects.toThrow(
      /hazırlanmaya başlandığı|iptal edilemez/i,
    )
  })

  it('Aşama 3: tahmini hazırlık süresi, sıra konumu, ısı haritası ve zayi/ikram maliyet raporu', async () => {
    const manager = await staffAuthApi.login('yonetici@cantinos.demo', 'Yonetici123!')
    const menu = await publicApi.getMenu()
    expect(typeof menu.estimatedWaitMinMinutes).toBe('number')
    expect(typeof menu.estimatedWaitMaxMinutes).toBe('number')

    const allProducts = menu.categories.flatMap((c) => c.products)
    const tost = allProducts.find((p) => p.name === 'Karışık Tost')!
    const trackedProd = allProducts.find((p) => p.trackStock && (p.stockQuantity ?? 0) >= 2)!

    const created = await publicApi.createOnlineOrder({
      customerName: 'Sıra Takip',
      customerPhone: '0555 900 1122',
      delivery: { type: 'NOW' },
      items: [{ productId: tost.id, quantity: 1 }],
    })
    const tracked = await publicApi.trackOrder(created.orderNumber, created.trackingToken)
    expect(tracked?.order?.queuePosition).toBeGreaterThanOrEqual(1)
    expect(tracked?.order?.estimatedMinMinutes).toBeGreaterThanOrEqual(2)
    expect(tracked?.order?.estimatedReadyStartAt).toBeTruthy()
    expect(tracked?.order?.estimatedReadyEndAt).toBeTruthy()

    // Zayi kaydı girilince analytics.wasteTreatSummary maliyeti yansıtır
    await staffStockApi.adjust(manager.token, trackedProd.id, 'WASTE', -2, 'Hasarlı ürün')
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Nicosia',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())

    const report = await staffAdminApi.analytics(manager.token, { from: today, to: today })
    expect(Array.isArray(report.breakHeatmap)).toBe(true)
    expect(report.breakHeatmap?.length).toBeGreaterThan(0)
    expect(report.wasteTreatSummary?.wasteQuantity).toBeGreaterThanOrEqual(2)
    expect(report.wasteTreatSummary?.wasteCost).toBeCloseTo(trackedProd.price * 2, 1)
  })
})
