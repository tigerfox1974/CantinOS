import { describe, expect, it } from 'vitest'
import { buildProcurementList, getAvailableStockLimit, getLowStockCount } from './stock'

describe('stok yardımcı fonksiyonları', () => {
  it('uyarı limitinde veya altında kalan adedi döndürür', () => {
    expect(
      getLowStockCount({
        availabilityStatus: 'ACTIVE',
        trackStock: true,
        stockQuantity: 5,
        lowStockThreshold: 5,
      }),
    ).toBe(5)

    expect(
      getLowStockCount({
        availabilityStatus: 'ACTIVE',
        trackStock: true,
        stockQuantity: 2,
        lowStockThreshold: 5,
      }),
    ).toBe(2)

    expect(
      getLowStockCount({
        availabilityStatus: 'ACTIVE',
        trackStock: true,
        stockQuantity: 6,
        lowStockThreshold: 5,
      }),
    ).toBeNull()

    expect(
      getLowStockCount({
        availabilityStatus: 'CLOSED',
        trackStock: true,
        stockQuantity: 2,
        lowStockThreshold: 5,
      }),
    ).toBeNull()

    expect(
      getLowStockCount({
        availabilityStatus: 'ACTIVE',
        trackStock: false,
        stockQuantity: 0,
        lowStockThreshold: 5,
      }),
    ).toBeNull()
  })

  it('maksimum sipariş sınırını stok takibine göre hesaplar', () => {
    expect(
      getAvailableStockLimit({ availabilityStatus: 'ACTIVE', trackStock: true, stockQuantity: 3 }, 50),
    ).toBe(3)
    expect(
      getAvailableStockLimit({ availabilityStatus: 'ACTIVE', trackStock: true, stockQuantity: 100 }, 50),
    ).toBe(50)
    expect(
      getAvailableStockLimit({ availabilityStatus: 'ACTIVE', trackStock: false, stockQuantity: 0 }, 50),
    ).toBe(50)
  })

  it('kritik veya tükenen ürünler için otomatik tedarik listesi üretir', () => {
    const suggestions = buildProcurementList([
      {
        id: '1',
        categoryId: 'c1',
        categoryName: 'İçecek',
        name: 'Su',
        availabilityStatus: 'CLOSED',
        availabilityNote: 'Tükendi',
        requiresPrep: false,
        trackStock: true,
        stockQuantity: 0,
        lowStockThreshold: 5,
        stockRestockRule: 'ALWAYS',
        autoClosedByStock: true,
      },
      {
        id: '2',
        categoryId: 'c1',
        categoryName: 'İçecek',
        name: 'Ayran',
        availabilityStatus: 'ACTIVE',
        availabilityNote: null,
        requiresPrep: false,
        trackStock: true,
        stockQuantity: 3,
        lowStockThreshold: 4,
        stockRestockRule: 'ALWAYS',
        autoClosedByStock: false,
      },
      {
        id: '3',
        categoryId: 'c1',
        categoryName: 'Tostlar',
        name: 'Kaşarlı Tost',
        availabilityStatus: 'ACTIVE',
        availabilityNote: null,
        requiresPrep: true,
        trackStock: true,
        stockQuantity: 20,
        lowStockThreshold: 5,
        stockRestockRule: 'IF_NOT_PREPARING',
        autoClosedByStock: false,
      },
    ])

    expect(suggestions).toHaveLength(2)
    expect(suggestions[0].productName).toBe('Su')
    expect(suggestions[0].isOutOfStock).toBe(true)
    expect(suggestions[0].suggestedOrderQty).toBe(15)
    expect(suggestions[1].productName).toBe('Ayran')
    expect(suggestions[1].suggestedOrderQty).toBe(9)
  })
})
