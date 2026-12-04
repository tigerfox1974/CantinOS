import type { AvailabilityStatus, StockMovementType, StockProductSummary, StockRestockRule } from '../types/domain'

export interface StockBadgeSource {
  availabilityStatus: AvailabilityStatus
  trackStock?: boolean
  stockQuantity?: number | null
  lowStockThreshold?: number | null
}

/**
 * Ürün satışta ve stok takibi açıksa, stok uyarı limitine (veya altına)
 * düşüldüğünde kalan adedi döndürür; aksi halde null döner.
 */
export function getLowStockCount(item: StockBadgeSource): number | null {
  if (item.availabilityStatus !== 'ACTIVE' || !item.trackStock) return null
  if (typeof item.stockQuantity !== 'number' || typeof item.lowStockThreshold !== 'number') return null
  if (item.stockQuantity <= 0) return null
  if (item.stockQuantity <= item.lowStockThreshold) return item.stockQuantity
  return null
}

/**
 * Stok takibi açıksa mevcut stokla sınırlı maksimum sipariş adedini döndürür.
 */
export function getAvailableStockLimit(item: StockBadgeSource, maxCap: number): number {
  if (!item.trackStock || typeof item.stockQuantity !== 'number') return maxCap
  return Math.min(maxCap, Math.max(0, item.stockQuantity))
}

export const STOCK_MOVEMENT_LABELS: Record<StockMovementType, string> = {
  RESTOCK: 'Teslimat Girişi',
  ORDER_RESERVE: 'Sipariş Düşümü',
  ORDER_CANCEL_RETURN: 'İptal İadesi',
  ORDER_REFUND_RETURN: 'Ödeme İadesi',
  WASTE: 'Zayi / Bozulma',
  TREAT: 'İkram',
  STAFF_CONSUMPTION: 'Personel Tüketimi',
  COUNT_CORRECTION: 'Sayım Düzeltmesi',
  MANUAL_ZERO: 'Stok Sıfırlama',
}

export const STOCK_RESTOCK_RULE_LABELS: Record<StockRestockRule, string> = {
  ALWAYS: 'Her zaman stoğa geri ekle',
  IF_NOT_PREPARING: 'Hazırlık başladıysa ekleme',
  MANAGER_DECIDES: 'Yönetici karar versin',
}

export interface ProcurementSuggestion {
  productId: string
  productName: string
  categoryName: string
  currentStock: number
  lowStockThreshold: number
  targetStock: number
  suggestedOrderQty: number
  isOutOfStock: boolean
}

/**
 * Stok takibi açık ve kritik seviye veya altına düşen aktif/kapalı ürünler için
 * otomatik satın alma / tedarik öneri listesi üretir.
 */
export function buildProcurementList(products: StockProductSummary[]): ProcurementSuggestion[] {
  return products
    .filter(
      (p) =>
        p.trackStock &&
        p.availabilityStatus !== 'ARCHIVED' &&
        p.stockQuantity <= p.lowStockThreshold,
    )
    .map((p) => {
      const current = Math.max(0, p.stockQuantity)
      const targetStock = Math.max(p.lowStockThreshold * 3, 10)
      const suggestedOrderQty = Math.max(1, targetStock - current)
      return {
        productId: p.id,
        productName: p.name,
        categoryName: p.categoryName,
        currentStock: p.stockQuantity,
        lowStockThreshold: p.lowStockThreshold,
        targetStock,
        suggestedOrderQty,
        isOutOfStock: p.stockQuantity <= 0,
      }
    })
    .sort(
      (a, b) =>
        Number(b.isOutOfStock) - Number(a.isOutOfStock) ||
        a.currentStock - b.currentStock ||
        a.productName.localeCompare(b.productName, 'tr-TR'),
    )
}
