import { describe, expect, it } from 'vitest'
import type { StaffOrder } from '../../types/domain'
import {
  DEFAULT_THRESHOLDS,
  groupKitchenOrders,
  kitchenUrgency,
  normalizeThresholds,
  orderRemainingToTargetMinutes,
  orderUrgencyForOrder,
  sortKitchenOrders,
  summarizeBatchPrep,
  estimateKitchenWaitRange,
} from './kitchen-utils'

const mockOrder = (overrides: Partial<StaffOrder>): StaffOrder => ({
  id: 'o-1',
  orderNumber: 1001,
  source: 'ONLINE',
  customerName: 'Test',
  customerPhone: null,
  deliveryLabel: 'Hemen',
  targetDeliveryAt: '2026-11-19T12:00:00Z',
  generalNote: null,
  status: 'NEW',
  paymentStatus: 'WAITING',
  totalAmount: 50,
  paidAmount: 0,
  priorityOverride: false,
  priorityOverrideReason: null,
  cancellationReason: null,
  createdAt: '2026-11-19T11:50:00Z',
  updatedAt: '2026-11-19T11:50:00Z',
  deliveredAt: null,
  items: [],
  problems: [],
  payments: [],
  ...overrides,
})

describe('mutfak yardımcı fonksiyonları', () => {
  it('siparişleri durumlarına göre kolonlara ayırır', () => {
    const orders: StaffOrder[] = [
      mockOrder({ id: '1', orderNumber: 1001, status: 'NEW' }),
      mockOrder({ id: '2', orderNumber: 1002, status: 'PREPARING' }),
      mockOrder({ id: '3', orderNumber: 1003, status: 'READY' }),
      mockOrder({ id: '4', orderNumber: 1004, status: 'DELIVERED' }), // Mutfak kolonlarında listelenmez
    ]

    const cols = groupKitchenOrders(orders)
    expect(cols.newOrders).toHaveLength(1)
    expect(cols.preparing).toHaveLength(1)
    expect(cols.ready).toHaveLength(1)
  })

  it('öncelikli siparişleri en üste taşır', () => {
    const orders: StaffOrder[] = [
      mockOrder({ id: '1', orderNumber: 1001, priorityOverride: false }),
      mockOrder({ id: '2', orderNumber: 1002, priorityOverride: true }),
    ]

    const sorted = sortKitchenOrders(orders)
    expect(sorted[0].orderNumber).toBe(1002)
    expect(sorted[1].orderNumber).toBe(1001)
  })

  it('geçen süreye göre aciliyet durumunu doğru belirler', () => {
    expect(kitchenUrgency(2, DEFAULT_THRESHOLDS)).toBe('normal')
    expect(kitchenUrgency(6, DEFAULT_THRESHOLDS)).toBe('attention')
    expect(kitchenUrgency(11, DEFAULT_THRESHOLDS)).toBe('late')
  })

  it('geçersiz eşikleri güvenli varsayılanlara normalize eder', () => {
    const norm = normalizeThresholds({ kitchenWarningMinutes: 0, kitchenLateMinutes: -5 })
    expect(norm.warningMinutes).toBe(1)
    expect(norm.lateMinutes).toBe(2)
  })

  it('ileri saatli siparişlerde hedef saate göre aciliyet hesaplar', () => {
    const now = new Date('2026-12-04T09:30:00Z')
    const scheduledOrder = mockOrder({
      deliveryLabel: 'Öğle Arası',
      createdAt: '2026-12-04T09:00:00Z', // 30 dk önce verilmiş
      targetDeliveryAt: '2026-12-04T12:20:00Z', // Hedefe ~2 saat 50 dk var
    })
    expect(orderUrgencyForOrder(scheduledOrder, now, DEFAULT_THRESHOLDS)).toBe('normal')
    expect(orderRemainingToTargetMinutes(scheduledOrder, now)).toBe(170)

    const nearTarget = mockOrder({
      deliveryLabel: 'Öğle Arası',
      createdAt: '2026-12-04T09:00:00Z',
      targetDeliveryAt: '2026-12-04T09:33:00Z', // Hedefe 3 dk kaldı
    })
    expect(orderUrgencyForOrder(nearTarget, now, DEFAULT_THRESHOLDS)).toBe('attention')

    const pastTarget = mockOrder({
      deliveryLabel: 'Öğle Arası',
      createdAt: '2026-12-04T09:00:00Z',
      targetDeliveryAt: '2026-12-04T09:29:00Z', // Hedef saat 1 dk geçti
    })
    expect(orderUrgencyForOrder(pastTarget, now, DEFAULT_THRESHOLDS)).toBe('late')

    const immediateLate = mockOrder({
      deliveryLabel: 'Hemen',
      createdAt: '2026-12-04T09:15:00Z',
      targetDeliveryAt: '2026-12-04T09:15:00Z',
    })
    expect(orderUrgencyForOrder(immediateLate, now, DEFAULT_THRESHOLDS)).toBe('late')
  })

  it('bekleyen ürün toplu üretim sayacı ve tahmini bekleme aralığı üretir', () => {
    const orders: StaffOrder[] = [
      mockOrder({
        id: 'o-1',
        status: 'NEW',
        items: [
          {
            productId: 'p1',
            productName: 'Kaşarlı Tost',
            categoryName: 'Tostlar',
            unitPrice: 45,
            quantity: 3,
            lineNote: null,
            lineTotal: 135,
          },
        ],
      }),
      mockOrder({
        id: 'o-2',
        status: 'PREPARING',
        items: [
          {
            productId: 'p1',
            productName: 'Kaşarlı Tost',
            categoryName: 'Tostlar',
            unitPrice: 45,
            quantity: 2,
            lineNote: null,
            lineTotal: 90,
          },
        ],
      }),
      mockOrder({
        id: 'o-3',
        status: 'READY',
        items: [
          {
            productId: 'p2',
            productName: 'Su',
            categoryName: 'İçecekler',
            unitPrice: 10,
            quantity: 4,
            lineNote: null,
            lineTotal: 40,
          },
        ],
      }),
    ]

    const batch = summarizeBatchPrep(orders)
    expect(batch).toHaveLength(1)
    expect(batch[0].totalQuantity).toBe(5)
    expect(batch[0].preparingQuantity).toBe(2)
    expect(batch[0].newQuantity).toBe(3)

    const wait = estimateKitchenWaitRange(orders, 6)
    expect(wait.activeQueueCount).toBe(2)
    expect(wait.minMinutes).toBe(6)
    expect(wait.maxMinutes).toBeGreaterThan(wait.minMinutes)
  })
})
