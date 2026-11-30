import type { AvailabilityStatus, StockMovementType, StockRestockRule } from '../types/domain'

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
