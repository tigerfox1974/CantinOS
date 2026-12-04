import { minutesSince } from '../../lib/format'
import type { StaffOrder } from '../../types/domain'

export const KITCHEN_SOUND_STORAGE_KEY = 'cantinos.kitchen.sound'

export const DEFAULT_WARNING_MINUTES = 5
export const DEFAULT_LATE_MINUTES = 10

export type KitchenUrgency = 'normal' | 'attention' | 'late'

export interface KitchenThresholds {
  warningMinutes: number
  lateMinutes: number
}

export const DEFAULT_THRESHOLDS: KitchenThresholds = {
  warningMinutes: DEFAULT_WARNING_MINUTES,
  lateMinutes: DEFAULT_LATE_MINUTES,
}

function toTime(value: string): number {
  const time = new Date(value).getTime()
  return Number.isNaN(time) ? 0 : time
}

/** Öncelikli siparişler önce, sonra teslim saatine, en son oluşturma saatine göre sıralar. */
export function sortKitchenOrders(orders: StaffOrder[]): StaffOrder[] {
  return [...orders].sort((a, b) => {
    if (a.priorityOverride !== b.priorityOverride) return a.priorityOverride ? -1 : 1
    const targetDiff = toTime(a.targetDeliveryAt) - toTime(b.targetDeliveryAt)
    if (targetDiff !== 0) return targetDiff
    return toTime(a.createdAt) - toTime(b.createdAt)
  })
}

export interface KitchenColumns {
  newOrders: StaffOrder[]
  preparing: StaffOrder[]
  ready: StaffOrder[]
}

/** Sunucu yalnız aktif siparişleri döndürür; yine de kapalı durumlar süzülür. */
export function groupKitchenOrders(orders: StaffOrder[]): KitchenColumns {
  const columns: KitchenColumns = { newOrders: [], preparing: [], ready: [] }
  for (const order of orders) {
    if (order.status === 'NEW') columns.newOrders.push(order)
    else if (order.status === 'PREPARING') columns.preparing.push(order)
    else if (order.status === 'READY') columns.ready.push(order)
  }
  columns.newOrders = sortKitchenOrders(columns.newOrders)
  columns.preparing = sortKitchenOrders(columns.preparing)
  columns.ready = sortKitchenOrders(columns.ready)
  return columns
}

export function kitchenUrgency(elapsedMinutes: number, thresholds: KitchenThresholds): KitchenUrgency {
  if (elapsedMinutes >= thresholds.lateMinutes) return 'late'
  if (elapsedMinutes >= thresholds.warningMinutes) return 'attention'
  return 'normal'
}

export function orderElapsedMinutes(order: StaffOrder, now: Date): number {
  return minutesSince(order.createdAt, now)
}

export function isScheduledOrder(order: StaffOrder): boolean {
  if (order.deliveryLabel.toLocaleLowerCase('tr-TR').startsWith('hemen')) return false
  return toTime(order.targetDeliveryAt) - toTime(order.createdAt) > 60_000
}

/**
 * Hemen teslim siparişlerde oluşturulma süresini, ileri teslim saatli siparişlerde
 * hedef teslim saatine kalan/geçen süreyi dikkate alarak aciliyet durumunu belirler.
 */
export function orderUrgencyForOrder(
  order: StaffOrder,
  now: Date,
  thresholds: KitchenThresholds,
): KitchenUrgency {
  if (order.status === 'READY' || order.status === 'CANCELLED') return 'normal'

  if (isScheduledOrder(order)) {
    const minutesPastTarget = Math.floor((now.getTime() - toTime(order.targetDeliveryAt)) / 60_000)
    if (minutesPastTarget >= 0) return 'late'
    if (minutesPastTarget >= -thresholds.warningMinutes) return 'attention'
    return 'normal'
  }

  return kitchenUrgency(orderElapsedMinutes(order, now), thresholds)
}

export function orderRemainingToTargetMinutes(order: StaffOrder, now: Date): number | null {
  if (!isScheduledOrder(order)) return null
  const diff = Math.ceil((toTime(order.targetDeliveryAt) - now.getTime()) / 60_000)
  return diff > 0 ? diff : null
}

/** Sunucudan gelen eşikleri güvenli aralığa çeker; geçersiz değerde varsayılan kullanılır. */
export function normalizeThresholds(raw: {
  kitchenWarningMinutes: number
  kitchenLateMinutes: number
}): KitchenThresholds {
  const rawWarning = Number.isFinite(raw.kitchenWarningMinutes)
    ? Math.round(raw.kitchenWarningMinutes)
    : DEFAULT_WARNING_MINUTES
  const warningMinutes = Math.max(1, rawWarning)

  const rawLate = Number.isFinite(raw.kitchenLateMinutes) ? Math.round(raw.kitchenLateMinutes) : DEFAULT_LATE_MINUTES
  const lateMinutes = Math.max(warningMinutes + 1, rawLate)

  return { warningMinutes, lateMinutes }
}

export interface BatchPrepItem {
  productId: string
  productName: string
  totalQuantity: number
  preparingQuantity: number
  newQuantity: number
}

/**
 * Mutfakta bekleyen (`NEW` ve `PREPARING`) siparişlerdeki ürünleri toplu üretim
 * sayacı olarak birleştirir; örn. `12× Kaşarlı Tost (5 hazırlanıyor · 7 yeni)`.
 */
export function summarizeBatchPrep(orders: StaffOrder[]): BatchPrepItem[] {
  const map = new Map<string, BatchPrepItem>()
  for (const order of orders) {
    if (order.status !== 'NEW' && order.status !== 'PREPARING') continue
    for (const item of order.items) {
      const existing = map.get(item.productId)
      const prepAdd = order.status === 'PREPARING' ? item.quantity : 0
      const newAdd = order.status === 'NEW' ? item.quantity : 0
      if (existing) {
        existing.totalQuantity += item.quantity
        existing.preparingQuantity += prepAdd
        existing.newQuantity += newAdd
      } else {
        map.set(item.productId, {
          productId: item.productId,
          productName: item.productName,
          totalQuantity: item.quantity,
          preparingQuantity: prepAdd,
          newQuantity: newAdd,
        })
      }
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => b.totalQuantity - a.totalQuantity || a.productName.localeCompare(b.productName, 'tr-TR'),
  )
}

/**
 * Geçmiş ortalama hazırlama süresi ve aktif mutfak kuyruğuna göre
 * gerçekçi tahmini hazırlık aralığı (dakika) hesaplar.
 */
export function estimateKitchenWaitRange(
  orders: StaffOrder[],
  averagePrepMinutes?: number | null,
): { minMinutes: number; maxMinutes: number; activeQueueCount: number } {
  const activeQueueCount = orders.filter((o) => o.status === 'NEW' || o.status === 'PREPARING').length
  const baseMinutes =
    typeof averagePrepMinutes === 'number' && Number.isFinite(averagePrepMinutes)
      ? Math.min(12, Math.max(2, Math.round(averagePrepMinutes)))
      : 4
  const queuePenalty = activeQueueCount > 0 ? Math.floor((activeQueueCount - 1) / 3) * 2 : 0
  const minMinutes = Math.max(2, baseMinutes + queuePenalty)
  const maxMinutes = minMinutes + Math.max(3, Math.round(baseMinutes * 0.5))
  return { minMinutes, maxMinutes, activeQueueCount }
}

export function readSoundPreference(): boolean {
  try {
    return localStorage.getItem(KITCHEN_SOUND_STORAGE_KEY) === 'on'
  } catch {
    return false
  }
}

export function saveSoundPreference(enabled: boolean): void {
  try {
    localStorage.setItem(KITCHEN_SOUND_STORAGE_KEY, enabled ? 'on' : 'off')
  } catch {
    // Depolama kapalıysa tercih yalnız bu oturum için geçerli olur.
  }
}
