import { describe, expect, it } from 'vitest'
import { getAvailableStockLimit, getLowStockCount } from './stock'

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
})
