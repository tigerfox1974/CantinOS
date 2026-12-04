import type {
  AdminCategory,
  AdminDeliverySlot,
  AdminProduct,
  AnalyticsFilters,
  AnalyticsReport,
  AvailabilityStatus,
  BreakHeatmapCell,
  CashClosing,
  CashierOrderResult,
  CategoryInput,
  DailySummary,
  DeliverySlot,
  DeliverySlotInput,
  LoginResult,
  OnlineOrderResult,
  OrderStatus,
  PaymentMethod,
  PaymentRecord,
  ProductInput,
  PublicMenu,
  StaffOrder,
  StaffSessionInfo,
  StockMovement,
  StockMovementType,
  StockProductSummary,
  StockRestockRule,
  TrackingOrder,
  TrackResult,
  WasteTreatItem,
} from '../types/domain'
import { AppError } from './errors'
import {
  INITIAL_CATEGORIES,
  INITIAL_DELIVERY_SLOTS,
  INITIAL_PRODUCTS,
  INITIAL_STAFF_ACCOUNTS,
  MockStaffAccount,
  getInitialOrders,
} from './mock-data'

const MOCK_STORAGE_KEY = 'cantinos_demo_store_v2'

interface MockStore {
  staffAccounts: MockStaffAccount[]
  sessions: Record<string, { staffId: string; expiresAt: string }>
  categories: AdminCategory[]
  products: AdminProduct[]
  deliverySlots: AdminDeliverySlot[]
  orders: StaffOrder[]
  trackingTokens: Record<string, string>
  cashClosings: CashClosing[]
  stockMovements: StockMovement[]
  loginAttempts: Record<string, { failedCount: number; lockedUntil: number; updatedAt: number }>
  kitchenWarningMinutes: number
  kitchenLateMinutes: number
  onlineOrderingEnabled: boolean
  businessTimezone: string
  nextOrderNumber: number
}

function loadInitialStore(): MockStore {
  const initialOrders = getInitialOrders()
  const tokens: Record<string, string> = {}
  for (const o of initialOrders) {
    tokens[o.id] = `token-demo-${o.orderNumber}`
  }

  return {
    staffAccounts: INITIAL_STAFF_ACCOUNTS,
    sessions: {},
    categories: INITIAL_CATEGORIES,
    products: INITIAL_PRODUCTS.map((p) => ({ ...p })),
    deliverySlots: INITIAL_DELIVERY_SLOTS,
    orders: initialOrders,
    trackingTokens: tokens,
    cashClosings: [],
    stockMovements: [],
    loginAttempts: {},
    kitchenWarningMinutes: 5,
    kitchenLateMinutes: 10,
    onlineOrderingEnabled: true,
    businessTimezone: 'Asia/Nicosia',
    nextOrderNumber: 1004,
  }
}

let memoryStore: MockStore | null = null
let broadcastChannel: BroadcastChannel | null = null

export function invalidateStore(): void {
  memoryStore = null
}

export function notifyLiveSync(): void {
  try {
    if (typeof window !== 'undefined') {
      if ('BroadcastChannel' in window) {
        if (!broadcastChannel) {
          try {
            broadcastChannel = new BroadcastChannel('cantinos_live_sync')
          } catch {
            broadcastChannel = null
          }
        }
        if (broadcastChannel) {
          broadcastChannel.postMessage({ type: 'SYNC', ts: Date.now() })
        }
      }
      window.dispatchEvent(new CustomEvent('cantinos_local_sync'))
    }
  } catch {
    // ignore
  }
}

function getStore(): MockStore {
  if (memoryStore) return memoryStore
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem('cantinos_demo_store_v1')
      const raw = window.localStorage.getItem(MOCK_STORAGE_KEY)
      if (raw) {
        memoryStore = JSON.parse(raw) as MockStore
        // Personel hesaplarını her zaman güncel kod tanımlarıyla eşitle
        memoryStore.staffAccounts = INITIAL_STAFF_ACCOUNTS
        memoryStore.stockMovements = memoryStore.stockMovements ?? []
        memoryStore.loginAttempts = memoryStore.loginAttempts ?? {}
        memoryStore.products = (memoryStore.products ?? []).map((p) => {
          const fallback = INITIAL_PRODUCTS.find((ip) => ip.id === p.id)
          return {
            ...p,
            requiresPrep: p.requiresPrep ?? fallback?.requiresPrep ?? true,
            trackStock: p.trackStock ?? fallback?.trackStock ?? false,
            stockQuantity: p.stockQuantity ?? fallback?.stockQuantity ?? 0,
            lowStockThreshold: p.lowStockThreshold ?? fallback?.lowStockThreshold ?? 5,
            stockRestockRule: p.stockRestockRule ?? fallback?.stockRestockRule ?? 'ALWAYS',
            autoClosedByStock: p.autoClosedByStock ?? false,
          }
        })
        return memoryStore
      }
    }
  } catch {
    // fallback
  }
  memoryStore = loadInitialStore()
  persistStore()
  return memoryStore
}

function persistStore(): void {
  if (!memoryStore || typeof window === 'undefined') return
  try {
    window.localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(memoryStore))
    notifyLiveSync()
  } catch {
    // quota
  }
}

export function resetDemoStore(): void {
  memoryStore = loadInitialStore()
  persistStore()
  notifyLiveSync()
}

function resolveStaff(token: string): MockStaffAccount {
  const store = getStore()
  const session = store.sessions[token]
  if (!session) {
    throw new AppError('Oturum bulunamadı. Lütfen yeniden giriş yapın.')
  }
  if (new Date(session.expiresAt) <= new Date()) {
    throw new AppError('Oturumunuzun süresi dolmuş. Lütfen yeniden giriş yapın.')
  }
  const staff = store.staffAccounts.find((s) => s.id === session.staffId)
  if (!staff) {
    throw new AppError('Personel hesabı bulunamadı.')
  }
  return staff
}

function aggregateItemQuantities(items: Array<{ productId: string; quantity: number }>): Map<string, number> {
  const map = new Map<string, number>()
  for (const item of items) {
    const qty = Math.max(1, Math.min(50, Math.trunc(item.quantity)))
    map.set(item.productId, (map.get(item.productId) ?? 0) + qty)
  }
  return map
}

function applyStockDelta(
  store: MockStore,
  product: AdminProduct,
  delta: number,
  movementType: StockMovementType,
  options: {
    orderId?: string | null
    orderNumber?: number | null
    note?: string | null
    staffName?: string | null
    nowIso: string
  },
): void {
  if (!product.trackStock) return

  const before = product.stockQuantity
  const after = before + delta
  if (after < 0) {
    throw new AppError(`${product.name} için yeterli stok yok (kalan: ${before} adet).`)
  }
  if (delta === 0 && movementType !== 'MANUAL_ZERO') return

  store.stockMovements.unshift({
    id: `sm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    productId: product.id,
    productName: product.name,
    movementType,
    delta,
    quantityBefore: before,
    quantityAfter: after,
    orderId: options.orderId ?? null,
    orderNumber: options.orderNumber ?? null,
    note: options.note?.trim() || null,
    staffName: options.staffName ?? null,
    createdAt: options.nowIso,
  })

  product.stockQuantity = after
  if (after === 0 && product.availabilityStatus === 'ACTIVE') {
    product.availabilityStatus = 'CLOSED'
    product.availabilityNote = 'Tükendi'
    product.availabilityNotePublic = true
    product.autoClosedByStock = true
  } else if (after > 0 && product.availabilityStatus === 'CLOSED' && product.autoClosedByStock) {
    product.availabilityStatus = 'ACTIVE'
    product.availabilityNote = null
    product.availabilityNotePublic = true
    product.autoClosedByStock = false
  }
}

function assertStockAvailable(store: MockStore, qtyMap: Map<string, number>): void {
  for (const [productId, neededQty] of qtyMap.entries()) {
    const product = store.products.find((p) => p.id === productId)
    if (!product) throw new AppError('Ürün bulunamadı.')
    if (product.trackStock && product.stockQuantity < neededQty) {
      throw new AppError(`${product.name} için yeterli stok yok (kalan: ${product.stockQuantity} adet).`)
    }
  }
}

function returnOrderStock(
  store: MockStore,
  order: StaffOrder,
  previousStatus: OrderStatus,
  movementType: 'ORDER_CANCEL_RETURN' | 'ORDER_REFUND_RETURN',
  restockProductIds: string[] | null | undefined,
  note: string,
  staffName: string,
  nowIso: string,
): void {
  const alreadyReturned = store.stockMovements.some(
    (m) =>
      m.orderId === order.id &&
      (m.movementType === 'ORDER_CANCEL_RETURN' || m.movementType === 'ORDER_REFUND_RETURN'),
  )
  if (alreadyReturned) return

  const qtyMap = aggregateItemQuantities(order.items)
  for (const [productId, qty] of qtyMap.entries()) {
    const product = store.products.find((p) => p.id === productId)
    if (!product || !product.trackStock) continue

    let shouldReturn = false
    if (product.stockRestockRule === 'ALWAYS') {
      shouldReturn = true
    } else if (product.stockRestockRule === 'IF_NOT_PREPARING') {
      shouldReturn = previousStatus === 'NEW'
    } else if (product.stockRestockRule === 'MANAGER_DECIDES') {
      shouldReturn = Array.isArray(restockProductIds) && restockProductIds.includes(productId)
    }

    if (shouldReturn && qty > 0) {
      applyStockDelta(store, product, qty, movementType, {
        orderId: order.id,
        orderNumber: order.orderNumber,
        note,
        staffName,
        nowIso,
      })
    }
  }
}

function getKitchenAvgPrepMinutes(store: MockStore): number {
  const durations = store.orders
    .filter((o) => o.status === 'DELIVERED' && o.deliveredAt)
    .map((o) => (new Date(o.deliveredAt!).getTime() - new Date(o.createdAt).getTime()) / 60_000)
    .filter((m) => Number.isFinite(m) && m >= 1 && m <= 60)
  if (durations.length === 0) return 4
  const avg = durations.reduce((sum, m) => sum + m, 0) / durations.length
  return Math.min(12, Math.max(2, Math.round(avg)))
}

const HEATMAP_DAYS: Array<{ dow: number; label: string }> = [
  { dow: 1, label: 'Pzt' },
  { dow: 2, label: 'Sal' },
  { dow: 3, label: 'Çar' },
  { dow: 4, label: 'Per' },
  { dow: 5, label: 'Cum' },
]

const NICOSIA_PARTS_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Nicosia',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  weekday: 'short',
  hourCycle: 'h23',
})

const WEEKDAY_TO_DOW: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
}

function getNicosiaDateParts(iso: string): { date: string; hour: number; dow: number } {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) {
    return { date: '', hour: 12, dow: 1 }
  }
  const parts = NICOSIA_PARTS_FMT.formatToParts(d)
  const year = parts.find((p) => p.type === 'year')?.value ?? '2026'
  const month = parts.find((p) => p.type === 'month')?.value ?? '01'
  const day = parts.find((p) => p.type === 'day')?.value ?? '01'
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '12')
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon'
  return {
    date: `${year}-${month}-${day}`,
    hour: Number.isFinite(hour) ? hour : 12,
    dow: WEEKDAY_TO_DOW[weekday] ?? 1,
  }
}

export async function mockRpc<T>(name: string, params: Record<string, unknown> = {}): Promise<T> {
  const store = getStore()
  const now = new Date()

  switch (name) {
    case 'get_public_menu': {
      const activeCategories = store.categories
        .filter((c) => !c.isArchived)
        .sort((a, b) => a.sortOrder - b.sortOrder)

      const categories = activeCategories
        .map((cat) => {
          const prods = store.products
            .filter((p) => p.categoryId === cat.id && p.availabilityStatus !== 'ARCHIVED')
            .sort((a, b) => a.sortOrder - b.sortOrder)
            .map((p) => ({
              id: p.id,
              name: p.name,
              description: p.description,
              price: p.price,
              imageUrl: p.imageUrl,
              sortOrder: p.sortOrder,
              availabilityStatus: p.availabilityStatus,
              availabilityNote:
                p.availabilityStatus === 'CLOSED' && p.availabilityNotePublic
                  ? p.availabilityNote
                  : null,
              quickModifiers: p.quickModifiers ?? [],
              requiresPrep: p.requiresPrep,
              trackStock: p.trackStock,
              stockQuantity: p.trackStock ? p.stockQuantity : null,
              lowStockThreshold: p.trackStock ? p.lowStockThreshold : null,
            }))

          return {
            id: cat.id,
            name: cat.name,
            sortOrder: cat.sortOrder,
            icon: cat.icon ?? null,
            products: prods,
          }
        })
        .filter((c) => c.products.length > 0)

      const activeQueueCount = store.orders.filter(
        (o) => o.status === 'NEW' || o.status === 'PREPARING',
      ).length
      const avgPrep = getKitchenAvgPrepMinutes(store)
      const queuePenalty = activeQueueCount > 0 ? Math.floor((activeQueueCount - 1) / 3) * 2 : 0
      const estimatedWaitMinMinutes = Math.max(2, avgPrep + queuePenalty)
      const estimatedWaitMaxMinutes = estimatedWaitMinMinutes + Math.max(3, Math.round(avgPrep * 0.5))

      const menu: PublicMenu = {
        onlineOrderingEnabled: store.onlineOrderingEnabled,
        estimatedWaitMinMinutes,
        estimatedWaitMaxMinutes,
        activeQueueCount,
        categories,
      }
      return menu as T
    }

    case 'get_public_delivery_slots': {
      const slots: DeliverySlot[] = store.deliverySlots
        .filter((s) => s.active)
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((s) => ({
          id: s.id,
          label: s.label,
          targetTime: s.targetTime,
          targetAt: new Date(now.toDateString() + ' ' + s.targetTime).toISOString(),
          sortOrder: s.sortOrder,
          available: true,
        }))
      return slots as T
    }

    case 'create_online_order': {
      if (!store.onlineOrderingEnabled) {
        throw new AppError('Online sipariş şu an kapalıdır.')
      }
      const customerName = String(params.p_customer_name || '').trim()
      const customerPhone = String(params.p_customer_phone || '').trim()
      const delivery = params.p_delivery as { type: 'NOW' | 'SLOT' | 'CUSTOM'; slotId?: string; time?: string }
      const generalNote = params.p_note ? String(params.p_note).trim() : null
      const rawItems = (params.p_items || []) as Array<{
        productId: string
        quantity: number
        lineNote?: string
      }>

      if (!customerName) throw new AppError('Ad ve soyad zorunludur.')
      if (!customerPhone) throw new AppError('Telefon numarası zorunludur.')
      if (rawItems.length === 0) throw new AppError('Sepetiniz boş.')

      const phoneDigits = customerPhone.replace(/\D/g, '')
      if (phoneDigits.length >= 7) {
        const recentCount = store.orders.filter((o) => {
          if (o.source !== 'ONLINE') return false
          const oDigits = (o.customerPhone ?? '').replace(/\D/g, '')
          if (oDigits !== phoneDigits) return false
          const isActive = o.status === 'NEW' || o.status === 'PREPARING' || o.status === 'READY'
          const isRecent = now.getTime() - new Date(o.createdAt).getTime() < 5 * 60 * 1000
          return isActive || isRecent
        }).length
        if (recentCount >= 5) {
          throw new AppError(
            'Bu telefon numarası ile çok fazla aktif veya ardışık sipariş var. Lütfen biraz bekleyin.',
          )
        }
      }

      let totalAmount = 0
      const items = rawItems.map((item) => {
        const product = store.products.find((p) => p.id === item.productId)
        if (!product || product.availabilityStatus !== 'ACTIVE') {
          throw new AppError(`Seçilen ürün (${item.productId}) artık siparişe uygun değil.`)
        }
        const unitPrice = product.price
        const quantity = Math.max(1, Math.min(50, Math.trunc(item.quantity)))
        const lineTotal = Math.round(unitPrice * quantity * 100) / 100
        totalAmount += lineTotal
        return {
          productId: product.id,
          productName: product.name,
          categoryName: product.categoryName,
          unitPrice,
          quantity,
          lineNote: item.lineNote ? item.lineNote.slice(0, 200) : null,
          lineTotal,
        }
      })

      const qtyMap = aggregateItemQuantities(items)
      assertStockAvailable(store, qtyMap)

      let deliveryLabel = 'Hemen / İlk Fırsatta'
      let targetDeliveryAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString()

      if (delivery.type === 'SLOT' && delivery.slotId) {
        const slot = store.deliverySlots.find((s) => s.id === delivery.slotId)
        if (slot) {
          deliveryLabel = slot.label
          targetDeliveryAt = new Date(now.toDateString() + ' ' + slot.targetTime).toISOString()
        }
      }

      const orderNumber = store.nextOrderNumber++
      const orderId = `order-${Date.now()}-${orderNumber}`
      const trackingToken = Math.random().toString(36).substring(2, 10) + Math.random().toString(36).substring(2, 10)

      for (const [productId, neededQty] of qtyMap.entries()) {
        const product = store.products.find((p) => p.id === productId)!
        applyStockDelta(store, product, -neededQty, 'ORDER_RESERVE', {
          orderId,
          orderNumber,
          note: `Online sipariş #${orderNumber}`,
          nowIso: now.toISOString(),
        })
      }

      const needsPrep = items.some((item) => {
        const prod = store.products.find((p) => p.id === item.productId)
        return prod ? prod.requiresPrep : true
      })

      const order: StaffOrder = {
        id: orderId,
        orderNumber,
        source: 'ONLINE',
        status: needsPrep ? 'NEW' : 'READY',
        paymentStatus: 'WAITING',
        totalAmount: Math.round(totalAmount * 100) / 100,
        paidAmount: 0,
        deliveryLabel,
        targetDeliveryAt,
        customerName,
        customerPhone,
        generalNote,
        priorityOverride: false,
        priorityOverrideReason: null,
        cancellationReason: null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        deliveredAt: null,
        items,
        problems: [],
        payments: [],
      }

      store.orders.unshift(order)
      store.trackingTokens[orderId] = trackingToken
      persistStore()

      const result: OnlineOrderResult = {
        orderId,
        orderNumber,
        trackingToken,
        trackingPath: `/takip/${orderNumber}/${trackingToken}`,
        totalAmount: order.totalAmount,
        deliveryLabel,
        targetDeliveryAt,
        createdAt: order.createdAt,
      }
      return result as T
    }

    case 'track_order': {
      const orderNumber = Number(params.p_order_number)
      const token = String(params.p_tracking_token || '')

      const order = store.orders.find((o) => o.orderNumber === orderNumber)
      if (!order || store.trackingTokens[order.id] !== token) {
        return { expired: false, order: null } as T
      }

      let queuePosition: number | null = null
      let estimatedMinMinutes: number | null = null
      let estimatedMaxMinutes: number | null = null
      let estimatedReadyStartAt: string | null = null
      let estimatedReadyEndAt: string | null = null

      if (order.status === 'NEW' || order.status === 'PREPARING') {
        const orderTarget = new Date(order.targetDeliveryAt).getTime()
        const ahead = store.orders.filter((o) => {
          if (o.id === order.id || (o.status !== 'NEW' && o.status !== 'PREPARING')) return false
          const oTarget = new Date(o.targetDeliveryAt).getTime()
          return oTarget < orderTarget || (oTarget === orderTarget && o.orderNumber < order.orderNumber)
        }).length
        const avgPrep = getKitchenAvgPrepMinutes(store)
        const base = order.status === 'PREPARING' ? Math.max(2, Math.round(avgPrep * 0.6)) : avgPrep
        queuePosition = ahead + 1
        estimatedMinMinutes = Math.max(2, base + Math.floor(ahead / 3) * 2)
        estimatedMaxMinutes = estimatedMinMinutes + Math.max(3, Math.round(avgPrep * 0.5))
        const anchorMs = Math.max(now.getTime(), orderTarget)
        estimatedReadyStartAt = new Date(anchorMs + estimatedMinMinutes * 60_000).toISOString()
        estimatedReadyEndAt = new Date(anchorMs + estimatedMaxMinutes * 60_000).toISOString()
      }

      const trackingOrder: TrackingOrder = {
        orderNumber: order.orderNumber,
        status: order.status,
        paymentStatus: order.paymentStatus,
        totalAmount: order.totalAmount,
        deliveryLabel: order.deliveryLabel,
        targetDeliveryAt: order.targetDeliveryAt,
        generalNote: order.generalNote,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        deliveredAt: order.deliveredAt,
        queuePosition,
        estimatedMinMinutes,
        estimatedMaxMinutes,
        estimatedReadyStartAt,
        estimatedReadyEndAt,
        items: order.items.map((i) => ({
          productName: i.productName,
          quantity: i.quantity,
          lineNote: i.lineNote,
          unitPrice: i.unitPrice,
          lineTotal: i.lineTotal,
        })),
      }

      const isExpired =
        order.deliveredAt !== null &&
        now.getTime() - new Date(order.deliveredAt).getTime() > 60 * 60 * 1000

      const result: TrackResult = {
        expired: isExpired,
        order: isExpired ? null : trackingOrder,
      }
      return result as T
    }

    case 'public_cancel_order': {
      const orderNumber = Number(params.p_order_number)
      const token = String(params.p_tracking_token || '').trim()

      const order = store.orders.find((o) => o.orderNumber === orderNumber)
      if (!order || store.trackingTokens[order.id] !== token) {
        throw new AppError('Sipariş bulunamadı.')
      }
      if (order.status === 'CANCELLED') {
        throw new AppError('Bu sipariş zaten iptal edilmiş.')
      }
      if (order.status !== 'NEW') {
        throw new AppError('Siparişiniz mutfakta hazırlanmaya başlandığı için iptal edilemez.')
      }
      if (now.getTime() - new Date(order.createdAt).getTime() > 30_000) {
        throw new AppError('30 saniyelik iptal süresi dolmuştur.')
      }

      order.status = 'CANCELLED'
      order.cancellationReason = 'Müşteri ilk 30 saniye içinde iptal etti'
      order.updatedAt = now.toISOString()

      const restockAll = Array.from(new Set(order.items.map((i) => i.productId)))
      returnOrderStock(
        store,
        order,
        'NEW',
        'ORDER_CANCEL_RETURN',
        restockAll,
        `Müşteri 30 sn iptali #${order.orderNumber}`,
        'Müşteri',
        now.toISOString(),
      )

      persistStore()
      return true as T
    }

    case 'public_display_orders': {
      const display = store.orders
        .filter((o) => o.status === 'NEW' || o.status === 'PREPARING' || o.status === 'READY')
        .map((o) => ({
          orderNumber: o.orderNumber,
          status: o.status,
          updatedAt: o.updatedAt,
        }))
      return display as T
    }

    case 'staff_login': {
      const email = String(params.p_email || '').trim().toLowerCase()
      const password = String(params.p_password || '')
      if (!email || !password) {
        throw new AppError('E-posta ve parola zorunludur.')
      }

      const attempt = store.loginAttempts[email]
      if (attempt && attempt.lockedUntil > now.getTime()) {
        throw new AppError('Çok fazla hatalı giriş denemesi. Lütfen 1 dakika sonra tekrar deneyin.')
      }

      const normalize = (val: string) => val.replace('@okulbufesi.demo', '@cantinos.demo').toLowerCase()
      const normalizedInput = normalize(email)

      const account = store.staffAccounts.find((a) => {
        return (
          (a.email.toLowerCase() === email || normalize(a.email) === normalizedInput) &&
          a.password === password
        )
      })

      if (!account) {
        const expiredWindow = !attempt || now.getTime() - attempt.updatedAt > 5 * 60 * 1000
        const nextFailed = expiredWindow ? 1 : attempt.failedCount + 1
        store.loginAttempts[email] = {
          failedCount: nextFailed >= 5 ? 0 : nextFailed,
          lockedUntil: nextFailed >= 5 ? now.getTime() + 60 * 1000 : 0,
          updatedAt: now.getTime(),
        }
        persistStore()
        throw new AppError('E-posta veya parola hatalı.')
      }

      delete store.loginAttempts[email]

      const token = `session-token-${account.id}-${Date.now()}`
      const expiresAt = new Date(now.getTime() + 12 * 60 * 60 * 1000).toISOString()

      store.sessions[token] = { staffId: account.id, expiresAt }
      persistStore()

      const result: LoginResult = {
        token,
        expiresAt,
        staff: {
          id: account.id,
          email: account.email,
          displayName: account.displayName,
          role: account.role,
        },
      }
      return result as T
    }

    case 'staff_logout': {
      const token = String(params.p_token || '')
      delete store.sessions[token]
      persistStore()
      return true as T
    }

    case 'staff_me': {
      const staff = resolveStaff(String(params.p_token || ''))
      const info: StaffSessionInfo = {
        id: staff.id,
        email: staff.email,
        displayName: staff.displayName,
        role: staff.role,
      }
      return info as T
    }

    case 'staff_orders': {
      const staff = resolveStaff(String(params.p_token || ''))
      const mode = (params.p_mode as 'ACTIVE' | 'ALL' | 'DELIVERED_TODAY') || 'ACTIVE'
      const search = params.p_search ? String(params.p_search).trim().toLowerCase() : null

      let list = [...store.orders]

      if (staff.role === 'KITCHEN') {
        list = list.filter(
          (o) =>
            o.status === 'NEW' ||
            o.status === 'PREPARING' ||
            o.status === 'READY' ||
            (o.status === 'CANCELLED' &&
              now.getTime() - new Date(o.updatedAt).getTime() <= 3 * 60 * 1000),
        )
      } else if (staff.role === 'CASHIER') {
        if (mode === 'DELIVERED_TODAY') {
          const todayPrefix = now.toISOString().slice(0, 10)
          list = list
            .filter(
              (o) =>
                o.status === 'DELIVERED' &&
                o.deliveredAt !== null &&
                o.deliveredAt.slice(0, 10) === todayPrefix,
            )
            .sort((a, b) => new Date(b.deliveredAt!).getTime() - new Date(a.deliveredAt!).getTime())
            .slice(0, 25)
        } else {
          list = list.filter(
            (o) => o.status === 'NEW' || o.status === 'PREPARING' || o.status === 'READY',
          )
        }
      } else if (mode === 'ACTIVE') {
        list = list.filter((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED')
      }

      if (search) {
        list = list.filter(
          (o) =>
            String(o.orderNumber).includes(search) ||
            (o.customerName && o.customerName.toLowerCase().includes(search)),
        )
      }

      // Mutfak rolü gizliliği: Fiyat, ödeme ve müşteri iletişim bilgisi gizlenir
      if (staff.role === 'KITCHEN') {
        list = list.map((o) => ({
          ...o,
          customerName: null,
          customerPhone: null,
          totalAmount: 0,
          paidAmount: 0,
          payments: [],
          items: o.items.map((i) => ({
            ...i,
            unitPrice: 0,
            lineTotal: 0,
          })),
        }))
      }

      return list as T
    }

    case 'staff_create_cashier_order': {
      const staff = resolveStaff(String(params.p_token || ''))
      if (staff.role !== 'CASHIER' && staff.role !== 'MANAGER') {
        throw new AppError('Yalnızca kasa ve yönetici sipariş oluşturabilir.')
      }

      const rawItems = (params.p_items || []) as Array<{
        productId: string
        quantity: number
        lineNote?: string
      }>
      const paymentMethod = params.p_payment_method as PaymentMethod
      const receivedAmount = params.p_received_amount ? Number(params.p_received_amount) : 0
      const customerName = params.p_customer_name ? String(params.p_customer_name).trim() : null
      const generalNote = params.p_note ? String(params.p_note).trim() : null

      if (rawItems.length === 0) throw new AppError('Sepetiniz boş.')

      let totalAmount = 0
      const items = rawItems.map((item) => {
        const product = store.products.find((p) => p.id === item.productId)
        if (!product || product.availabilityStatus === 'ARCHIVED') throw new AppError('Ürün bulunamadı.')
        if (product.availabilityStatus !== 'ACTIVE') {
          throw new AppError(`${product.name} şu anda satışta değil.`)
        }
        const unitPrice = product.price
        const quantity = Math.max(1, Math.min(50, Math.trunc(item.quantity)))
        const lineTotal = Math.round(unitPrice * quantity * 100) / 100
        totalAmount += lineTotal
        return {
          productId: product.id,
          productName: product.name,
          categoryName: product.categoryName,
          unitPrice,
          quantity,
          lineNote: item.lineNote ? item.lineNote.slice(0, 200) : null,
          lineTotal,
        }
      })

      totalAmount = Math.round(totalAmount * 100) / 100

      const qtyMap = aggregateItemQuantities(items)
      assertStockAvailable(store, qtyMap)

      if (paymentMethod === 'CASH' && receivedAmount < totalAmount) {
        throw new AppError('Alınan nakit para toplam tutardan az olamaz.')
      }

      const changeAmount =
        paymentMethod === 'CASH' ? Math.round((receivedAmount - totalAmount) * 100) / 100 : 0

      const orderNumber = store.nextOrderNumber++
      const orderId = `order-${Date.now()}-${orderNumber}`

      for (const [productId, neededQty] of qtyMap.entries()) {
        const product = store.products.find((p) => p.id === productId)!
        applyStockDelta(store, product, -neededQty, 'ORDER_RESERVE', {
          orderId,
          orderNumber,
          note: `Kasa siparişi #${orderNumber}`,
          staffName: staff.displayName,
          nowIso: now.toISOString(),
        })
      }

      const payment: PaymentRecord = {
        id: `pay-${Date.now()}`,
        paymentType: 'PAYMENT',
        paymentMethod,
        amount: totalAmount,
        receivedAmount: paymentMethod === 'CASH' ? receivedAmount : totalAmount,
        changeAmount,
        createdAt: now.toISOString(),
        createdByName: staff.displayName,
        note: null,
      }

      const needsPrep = items.some((item) => {
        const prod = store.products.find((p) => p.id === item.productId)
        return prod ? prod.requiresPrep : true
      })

      const order: StaffOrder = {
        id: orderId,
        orderNumber,
        source: 'CASHIER',
        status: needsPrep ? 'NEW' : 'READY',
        paymentStatus: 'PAID',
        totalAmount,
        paidAmount: totalAmount,
        deliveryLabel: 'Kasadan Teslim',
        targetDeliveryAt: now.toISOString(),
        customerName,
        customerPhone: null,
        generalNote,
        priorityOverride: false,
        priorityOverrideReason: null,
        cancellationReason: null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        deliveredAt: null,
        items,
        problems: [],
        payments: [payment],
      }

      store.orders.unshift(order)
      persistStore()

      const result: CashierOrderResult = {
        orderId,
        orderNumber,
        totalAmount,
        receivedAmount: payment.receivedAmount ?? totalAmount,
        changeAmount,
        paymentMethod,
        cashierName: staff.displayName,
        createdAt: now.toISOString(),
        items: items.map((i) => ({
          productName: i.productName,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          lineTotal: i.lineTotal,
        })),
      }
      return result as T
    }

    case 'staff_set_order_status': {
      const staff = resolveStaff(String(params.p_token || ''))
      const orderId = String(params.p_order_id || '')
      const nextStatus = String(params.p_status || '') as OrderStatus

      const order = store.orders.find((o) => o.id === orderId)
      if (!order) throw new AppError('Sipariş bulunamadı.')

      if (order.status === 'DELIVERED' || order.status === 'CANCELLED') {
        throw new AppError('Bu sipariş kapanmış; durumu değiştirilemez.')
      }

      if (staff.role === 'KITCHEN') {
        const allowed =
          (order.status === 'NEW' && nextStatus === 'PREPARING') ||
          (order.status === 'PREPARING' && nextStatus === 'READY') ||
          (order.status === 'READY' && nextStatus === 'PREPARING')
        if (!allowed) throw new AppError('Mutfak bu durum geçişini yapamaz.')
      } else if (staff.role === 'CASHIER') {
        if (!(order.status === 'READY' && nextStatus === 'DELIVERED')) {
          throw new AppError('Kasa yalnız hazır siparişi teslim edebilir.')
        }
      }

      if (nextStatus === 'DELIVERED' && order.paymentStatus !== 'PAID') {
        throw new AppError('Ödemesi alınmamış sipariş teslim edilemez.')
      }

      order.status = nextStatus
      order.updatedAt = now.toISOString()
      if (nextStatus === 'DELIVERED') {
        order.deliveredAt = now.toISOString()
      }
      persistStore()
      return true as T
    }

    case 'staff_take_payment': {
      const staff = resolveStaff(String(params.p_token || ''))
      const orderId = String(params.p_order_id || '')
      const method = params.p_method as PaymentMethod
      const receivedAmount = params.p_received_amount ? Number(params.p_received_amount) : 0
      const note = params.p_note ? String(params.p_note) : null

      const order = store.orders.find((o) => o.id === orderId)
      if (!order) throw new AppError('Sipariş bulunamadı.')

      if (method === 'CASH' && receivedAmount < order.totalAmount) {
        throw new AppError('Alınan nakit tutar toplamdan düşük olamaz.')
      }

      const changeAmount =
        method === 'CASH' ? Math.round((receivedAmount - order.totalAmount) * 100) / 100 : 0

      order.paymentStatus = 'PAID'
      order.paidAmount = order.totalAmount
      order.payments.push({
        id: `pay-${Date.now()}`,
        paymentType: 'PAYMENT',
        paymentMethod: method,
        amount: order.totalAmount,
        receivedAmount: method === 'CASH' ? receivedAmount : order.totalAmount,
        changeAmount,
        createdAt: now.toISOString(),
        createdByName: staff.displayName,
        note,
      })
      order.updatedAt = now.toISOString()
      persistStore()

      return {
        paidAmount: order.totalAmount,
        changeAmount,
        paymentStatus: 'PAID',
      } as T
    }

    case 'staff_refund_order': {
      const staff = resolveStaff(String(params.p_token || ''))
      if (staff.role !== 'MANAGER') {
        throw new AppError('Bu işlem için yönetici yetkisi gerekir.')
      }
      const orderId = String(params.p_order_id || '')
      const reason = String(params.p_reason || '').trim()
      const method = params.p_method as PaymentMethod
      const amount = Number(params.p_amount)
      const restockProductIds = (params.p_restock_product_ids as string[] | null | undefined) ?? null

      const order = store.orders.find((o) => o.id === orderId)
      if (!order) throw new AppError('Sipariş bulunamadı.')
      if (!reason) throw new AppError('İade nedeni zorunludur.')
      if (amount <= 0 || amount > order.paidAmount + 0.005) {
        throw new AppError('İade tutarı geçersiz.')
      }

      const remaining = Math.round((order.paidAmount - amount) * 100) / 100
      order.paidAmount = Math.max(0, remaining)
      if (order.status === 'CANCELLED') {
        order.paymentStatus = remaining <= 0.005 ? 'REFUNDED' : 'REFUND_PENDING'
      } else if (remaining <= 0.005) {
        order.paymentStatus = 'REFUNDED'
      } else if (remaining >= order.totalAmount - 0.005) {
        order.paymentStatus = 'PAID'
      } else {
        order.paymentStatus = 'REFUND_PENDING'
      }

      order.payments.push({
        id: `ref-${Date.now()}`,
        paymentType: 'REFUND',
        paymentMethod: method,
        amount: Math.abs(amount),
        receivedAmount: null,
        changeAmount: null,
        createdAt: now.toISOString(),
        createdByName: staff.displayName,
        note: reason,
      })

      if (remaining <= 0.005 && order.status !== 'CANCELLED') {
        returnOrderStock(
          store,
          order,
          order.status,
          'ORDER_REFUND_RETURN',
          restockProductIds,
          `Sipariş iadesi #${order.orderNumber} (${reason})`,
          staff.displayName,
          now.toISOString(),
        )
      }

      order.updatedAt = now.toISOString()
      persistStore()
      return true as T
    }

    case 'staff_cancel_order': {
      const staff = resolveStaff(String(params.p_token || ''))
      if (staff.role !== 'MANAGER') {
        throw new AppError('Bu işlem için yönetici yetkisi gerekir.')
      }
      const orderId = String(params.p_order_id || '')
      const reason = String(params.p_reason || '').trim()
      const restockProductIds = (params.p_restock_product_ids as string[] | null | undefined) ?? null

      const order = store.orders.find((o) => o.id === orderId)
      if (!order) throw new AppError('Sipariş bulunamadı.')
      if (order.status === 'DELIVERED') throw new AppError('Teslim edilmiş sipariş iptal edilemez.')
      if (order.status === 'CANCELLED') throw new AppError('Bu sipariş zaten iptal edilmiş.')
      if (!reason) throw new AppError('İptal nedeni zorunludur.')

      const prevStatus = order.status
      order.status = 'CANCELLED'
      if (order.paidAmount > 0.005) {
        order.paymentStatus = 'REFUND_PENDING'
      }
      order.cancellationReason = reason
      order.updatedAt = now.toISOString()

      returnOrderStock(
        store,
        order,
        prevStatus,
        'ORDER_CANCEL_RETURN',
        restockProductIds,
        `Sipariş iptali #${order.orderNumber} (${reason})`,
        staff.displayName,
        now.toISOString(),
      )

      persistStore()
      return true as T
    }

    case 'staff_mark_no_show': {
      const staff = resolveStaff(String(params.p_token || ''))
      if (staff.role !== 'CASHIER' && staff.role !== 'MANAGER') {
        throw new AppError('Bu işlem için yetkiniz yok.')
      }
      const orderId = String(params.p_order_id || '')
      const restockProductIds = (params.p_restock_product_ids as string[] | null | undefined) ?? null

      const order = store.orders.find((o) => o.id === orderId)
      if (!order) throw new AppError('Sipariş bulunamadı.')
      if (order.status !== 'READY') {
        throw new AppError('Yalnız hazır durumdaki siparişler teslim alınmadı olarak kapatılabilir.')
      }

      order.status = 'CANCELLED'
      if (order.paidAmount > 0.005) {
        order.paymentStatus = 'REFUND_PENDING'
      }
      order.cancellationReason = 'Teslim alınmadı'
      order.updatedAt = now.toISOString()

      returnOrderStock(
        store,
        order,
        'READY',
        'ORDER_CANCEL_RETURN',
        restockProductIds,
        `Teslim alınmadı #${order.orderNumber}`,
        staff.displayName,
        now.toISOString(),
      )

      persistStore()
      return true as T
    }

    case 'staff_adjust_order': {
      const staff = resolveStaff(String(params.p_token || ''))
      if (staff.role !== 'MANAGER') {
        throw new AppError('Bu işlem için yönetici yetkisi gerekir.')
      }
      const orderId = String(params.p_order_id || '')
      const reason = String(params.p_reason || '').trim()
      const rawItems = (params.p_items || []) as Array<{
        productId: string
        quantity: number
        lineNote?: string
      }>

      const order = store.orders.find((o) => o.id === orderId)
      if (!order) throw new AppError('Sipariş bulunamadı.')
      if (order.status === 'DELIVERED' || order.status === 'CANCELLED') {
        throw new AppError('Kapanmış sipariş düzeltilemez.')
      }
      if (!reason) throw new AppError('Düzeltme nedeni zorunludur.')
      if (rawItems.length === 0) throw new AppError('Sepetinizde en az bir ürün olmalıdır.')

      const oldMap = aggregateItemQuantities(order.items)
      const newMap = aggregateItemQuantities(rawItems)

      for (const item of rawItems) {
        const product = store.products.find((p) => p.id === item.productId)
        if (!product || product.availabilityStatus === 'ARCHIVED') {
          throw new AppError('Ürün bulunamadı veya satışta değil.')
        }
        const hadBefore = (oldMap.get(product.id) ?? 0) > 0
        if (product.availabilityStatus === 'CLOSED' && !hadBefore) {
          throw new AppError(`${product.name} şu anda satışta değil.`)
        }
      }

      const deltaByProduct = new Map<string, number>()
      for (const productId of new Set([...oldMap.keys(), ...newMap.keys()])) {
        const oldQty = oldMap.get(productId) ?? 0
        const newQty = newMap.get(productId) ?? 0
        const delta = oldQty - newQty
        if (delta !== 0) {
          const product = store.products.find((p) => p.id === productId)
          if (product && product.trackStock && product.stockQuantity + delta < 0) {
            throw new AppError(`${product.name} için yeterli stok yok (kalan: ${product.stockQuantity} adet).`)
          }
          deltaByProduct.set(productId, delta)
        }
      }

      for (const [productId, delta] of deltaByProduct.entries()) {
        const product = store.products.find((p) => p.id === productId)
        if (!product) continue
        applyStockDelta(store, product, delta, delta < 0 ? 'ORDER_RESERVE' : 'ORDER_CANCEL_RETURN', {
          orderId: order.id,
          orderNumber: order.orderNumber,
          note: `Sipariş düzeltme #${order.orderNumber} (${reason})`,
          staffName: staff.displayName,
          nowIso: now.toISOString(),
        })
      }

      let total = 0
      order.items = rawItems.map((item) => {
        const product = store.products.find((p) => p.id === item.productId)!
        const quantity = Math.max(1, Math.min(50, Math.trunc(item.quantity)))
        const lineTotal = Math.round(product.price * quantity * 100) / 100
        total += lineTotal
        return {
          productId: product.id,
          productName: product.name,
          categoryName: product.categoryName,
          unitPrice: product.price,
          quantity,
          lineNote: item.lineNote ? item.lineNote.slice(0, 200) : null,
          lineTotal,
        }
      })
      order.totalAmount = Math.round(total * 100) / 100
      if (order.paidAmount > order.totalAmount + 0.005) {
        order.paymentStatus = 'REFUND_PENDING'
      } else if (order.paidAmount > 0.005 && Math.abs(order.paidAmount - order.totalAmount) <= 0.005) {
        order.paymentStatus = 'PAID'
      } else if (order.paidAmount < order.totalAmount - 0.005) {
        order.paymentStatus = 'WAITING'
      }
      order.updatedAt = now.toISOString()
      persistStore()
      return { totalAmount: order.totalAmount } as T
    }

    case 'staff_report_problem': {
      const staff = resolveStaff(String(params.p_token || ''))
      const orderId = String(params.p_order_id || '')
      const problemType = String(params.p_problem_type || '')
      const note = String(params.p_note || '')

      const order = store.orders.find((o) => o.id === orderId)
      if (!order) throw new AppError('Sipariş bulunamadı.')

      order.problems.push({
        id: `prob-${Date.now()}`,
        problemType: problemType as any,
        note,
        reportedAt: now.toISOString(),
        reportedByName: staff.displayName,
        informedAt: null,
        informedByName: null,
        clearedAt: null,
        clearedByName: null,
      })
      order.updatedAt = now.toISOString()
      persistStore()
      return true as T
    }

    case 'staff_mark_informed': {
      const staff = resolveStaff(String(params.p_token || ''))
      const problemId = String(params.p_problem_id || '')

      for (const order of store.orders) {
        const p = order.problems.find((pr) => pr.id === problemId)
        if (p) {
          p.informedAt = now.toISOString()
          p.informedByName = staff.displayName
          order.updatedAt = now.toISOString()
          persistStore()
          return true as T
        }
      }
      return true as T
    }

    case 'staff_clear_problem': {
      const staff = resolveStaff(String(params.p_token || ''))
      const problemId = String(params.p_problem_id || '')

      for (const order of store.orders) {
        const p = order.problems.find((pr) => pr.id === problemId)
        if (p) {
          p.clearedAt = now.toISOString()
          p.clearedByName = staff.displayName
          order.updatedAt = now.toISOString()
          persistStore()
          return true as T
        }
      }
      return true as T
    }

    case 'staff_set_priority_override': {
      resolveStaff(String(params.p_token || ''))
      const orderId = String(params.p_order_id || '')
      const priority = Boolean(params.p_priority)
      const reason = params.p_reason ? String(params.p_reason) : null

      const order = store.orders.find((o) => o.id === orderId)
      if (!order) throw new AppError('Sipariş bulunamadı.')

      order.priorityOverride = priority
      order.priorityOverrideReason = reason
      order.updatedAt = now.toISOString()
      persistStore()
      return true as T
    }

    case 'staff_daily_summary': {
      resolveStaff(String(params.p_token || ''))
      const activeOrders = store.orders.filter(
        (o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED',
      ).length
      const preparingOrders = store.orders.filter((o) => o.status === 'PREPARING').length
      const readyOrders = store.orders.filter((o) => o.status === 'READY').length
      const waitingPaymentOrders = store.orders.filter(
        (o) => o.paymentStatus === 'WAITING' && o.status !== 'CANCELLED',
      ).length

      let totalCollections = 0
      let cashRevenue = 0
      let cardRevenue = 0
      let totalRefunds = 0
      let deliveredCash = 0
      let deliveredCard = 0
      let deliveredRevenue = 0
      let undeliveredPaid = 0

      for (const order of store.orders) {
        if (order.status === 'DELIVERED') {
          deliveredRevenue += order.totalAmount
        } else if (order.status !== 'CANCELLED' && order.paidAmount > 0.005) {
          undeliveredPaid += order.paidAmount
        }

        for (const p of order.payments) {
          if (p.paymentType === 'PAYMENT') {
            totalCollections += p.amount
            if (p.paymentMethod === 'CASH') {
              cashRevenue += p.amount
              if (order.status === 'DELIVERED') deliveredCash += p.amount
            }
            if (p.paymentMethod === 'CARD') {
              cardRevenue += p.amount
              if (order.status === 'DELIVERED') deliveredCard += p.amount
            }
          } else if (p.paymentType === 'REFUND') {
            totalCollections -= p.amount
            totalRefunds += p.amount
            if (p.paymentMethod === 'CASH') {
              cashRevenue -= p.amount
              if (order.status === 'DELIVERED') deliveredCash -= p.amount
            }
            if (p.paymentMethod === 'CARD') {
              cardRevenue -= p.amount
              if (order.status === 'DELIVERED') deliveredCard -= p.amount
            }
          }
        }
      }

      const latestClosing = store.cashClosings[store.cashClosings.length - 1] || null

      const summary: DailySummary = {
        businessDate: now.toISOString().split('T')[0],
        activeOrders,
        preparingOrders,
        readyOrders,
        waitingPaymentOrders,
        collections: Math.round(totalCollections * 100) / 100,
        revenue: Math.round(deliveredRevenue * 100) / 100,
        cashCollections: Math.round(cashRevenue * 100) / 100,
        cardCollections: Math.round(cardRevenue * 100) / 100,
        deliveredCashCollections: Math.round(deliveredCash * 100) / 100,
        deliveredCardCollections: Math.round(deliveredCard * 100) / 100,
        undeliveredPaidTotal: Math.round(undeliveredPaid * 100) / 100,
        refunds: Math.round(totalRefunds * 100) / 100,
        averagePrepMinutes: 8,
        cashDifference: latestClosing ? latestClosing.differenceAmount : null,
        openProblems: store.orders.reduce((sum, o) => sum + o.problems.filter((pr) => !pr.clearedAt).length, 0),
        onlineOrderingEnabled: store.onlineOrderingEnabled,
        cashClosed: Boolean(latestClosing),
        cashClosedAt: latestClosing ? latestClosing.closedAt : null,
      }
      return summary as T
    }

    case 'staff_analytics_report': {
      resolveStaff(String(params.p_token || ''))
      const filters = (params.p_filters ?? {}) as AnalyticsFilters
      const fromDate = filters.from || '2000-01-01'
      const toDate = filters.to || '2099-12-31'

      const filteredOrders = store.orders.filter((order) => {
        const { date } = getNicosiaDateParts(order.createdAt)
        if (date < fromDate || date > toDate) return false
        if (filters.source && order.source !== filters.source) return false
        if (
          filters.categoryId &&
          !order.items.some((item) => {
            const prod = store.products.find((p) => p.id === item.productId)
            return prod?.categoryId === filters.categoryId
          })
        ) {
          return false
        }
        if (
          filters.paymentMethod &&
          !order.payments.some((p) => p.paymentMethod === filters.paymentMethod)
        ) {
          return false
        }
        return true
      })

      let totalCash = 0
      let totalCard = 0
      let totalRefunds = 0
      let deliveredRevenue = 0
      const productMap = new Map<string, { name: string; quantity: number; revenue: number }>()
      const categoryMap = new Map<string, { name: string; quantity: number; revenue: number }>()
      const hourlyMap = new Map<number, { hour: number; orders: number; revenue: number }>()
      const heatmapMap = new Map<string, { orders: number; revenue: number }>()
      const dailyMap = new Map<string, { date: string; orders: number; revenue: number }>()
      const monthlyMap = new Map<string, { month: string; orders: number; revenue: number }>()

      for (let h = 0; h < 24; h++) {
        hourlyMap.set(h, { hour: h, orders: 0, revenue: 0 })
      }

      for (const order of filteredOrders) {
        if (order.status === 'DELIVERED') {
          deliveredRevenue += order.totalAmount
          const dParts = getNicosiaDateParts(order.deliveredAt ?? order.createdAt)
          if (dParts.date >= fromDate && dParts.date <= toDate) {
            const dEntry = dailyMap.get(dParts.date) ?? { date: dParts.date, orders: 0, revenue: 0 }
            dEntry.orders += 1
            dEntry.revenue = Math.round((dEntry.revenue + order.totalAmount) * 100) / 100
            dailyMap.set(dParts.date, dEntry)

            const monthKey = dParts.date.slice(0, 7)
            const mEntry = monthlyMap.get(monthKey) ?? { month: monthKey, orders: 0, revenue: 0 }
            mEntry.orders += 1
            mEntry.revenue = Math.round((mEntry.revenue + order.totalAmount) * 100) / 100
            monthlyMap.set(monthKey, mEntry)
          }
        }

        if (order.status !== 'CANCELLED') {
          const { hour, dow } = getNicosiaDateParts(order.createdAt)
          const hEntry = hourlyMap.get(hour)!
          hEntry.orders += 1
          hEntry.revenue = Math.round((hEntry.revenue + order.totalAmount) * 100) / 100

          const hmKey = `${dow}-${hour}`
          const hmEntry = heatmapMap.get(hmKey) ?? { orders: 0, revenue: 0 }
          hmEntry.orders += 1
          hmEntry.revenue = Math.round((hmEntry.revenue + order.totalAmount) * 100) / 100
          heatmapMap.set(hmKey, hmEntry)

          for (const item of order.items) {
            const pEntry = productMap.get(item.productName) ?? {
              name: item.productName,
              quantity: 0,
              revenue: 0,
            }
            pEntry.quantity += item.quantity
            pEntry.revenue = Math.round((pEntry.revenue + item.lineTotal) * 100) / 100
            productMap.set(item.productName, pEntry)

            const cEntry = categoryMap.get(item.categoryName) ?? {
              name: item.categoryName,
              quantity: 0,
              revenue: 0,
            }
            cEntry.quantity += item.quantity
            cEntry.revenue = Math.round((cEntry.revenue + item.lineTotal) * 100) / 100
            categoryMap.set(item.categoryName, cEntry)
          }
        }

        for (const p of order.payments) {
          if (filters.paymentMethod && p.paymentMethod !== filters.paymentMethod) continue
          if (p.paymentType === 'PAYMENT') {
            if (p.paymentMethod === 'CASH') totalCash += p.amount
            if (p.paymentMethod === 'CARD') totalCard += p.amount
          } else if (p.paymentType === 'REFUND') {
            totalRefunds += p.amount
            if (p.paymentMethod === 'CASH') totalCash -= p.amount
            if (p.paymentMethod === 'CARD') totalCard -= p.amount
          }
        }
      }

      const breakHeatmap: BreakHeatmapCell[] = []
      for (const day of HEATMAP_DAYS) {
        for (let hour = 7; hour <= 18; hour++) {
          const hit = heatmapMap.get(`${day.dow}-${hour}`)
          breakHeatmap.push({
            dayOfWeek: day.dow,
            dayLabel: day.label,
            hour,
            orders: hit?.orders ?? 0,
            revenue: hit?.revenue ?? 0,
          })
        }
      }

      let wasteQuantity = 0
      let wasteCost = 0
      let treatQuantity = 0
      let treatCost = 0
      let staffQuantity = 0
      let staffCost = 0
      const wasteItemMap = new Map<string, WasteTreatItem>()

      for (const m of store.stockMovements) {
        if (m.movementType !== 'WASTE' && m.movementType !== 'TREAT' && m.movementType !== 'STAFF_CONSUMPTION') {
          continue
        }
        const { date } = getNicosiaDateParts(m.createdAt)
        if (date < fromDate || date > toDate) continue
        const prod = store.products.find((p) => p.id === m.productId)
        if (filters.categoryId && prod?.categoryId !== filters.categoryId) continue
        const qty = Math.abs(m.delta)
        const unitPrice = prod?.price ?? 0
        const cost = Math.round(qty * unitPrice * 100) / 100
        if (m.movementType === 'WASTE') {
          wasteQuantity += qty
          wasteCost += cost
        } else if (m.movementType === 'TREAT') {
          treatQuantity += qty
          treatCost += cost
        } else {
          staffQuantity += qty
          staffCost += cost
        }
        const wKey = `${m.movementType}:${m.productId}`
        const existing = wasteItemMap.get(wKey)
        if (existing) {
          existing.quantity += qty
          existing.estimatedCost = Math.round((existing.estimatedCost + cost) * 100) / 100
        } else {
          wasteItemMap.set(wKey, {
            movementType: m.movementType,
            productId: m.productId,
            productName: m.productName,
            quantity: qty,
            unitPrice,
            estimatedCost: cost,
          })
        }
      }

      const report: AnalyticsReport = {
        topProducts: Array.from(productMap.values())
          .sort((a, b) => b.revenue - a.revenue || b.quantity - a.quantity)
          .slice(0, 20),
        categoryDistribution: Array.from(categoryMap.values()).sort((a, b) => b.revenue - a.revenue),
        hourly: Array.from(hourlyMap.values()),
        breakHeatmap,
        dailyRevenue: Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
        monthlyRevenue: Array.from(monthlyMap.values()).sort((a, b) => a.month.localeCompare(b.month)),
        wasteTreatSummary: {
          wasteQuantity,
          wasteCost: Math.round(wasteCost * 100) / 100,
          treatQuantity,
          treatCost: Math.round(treatCost * 100) / 100,
          staffQuantity,
          staffCost: Math.round(staffCost * 100) / 100,
          totalCost: Math.round((wasteCost + treatCost + staffCost) * 100) / 100,
          items: Array.from(wasteItemMap.values()).sort(
            (a, b) => b.estimatedCost - a.estimatedCost || b.quantity - a.quantity,
          ),
        },
        paymentSummary: {
          collections: Math.round((totalCash + totalCard) * 100) / 100,
          revenue: Math.round(deliveredRevenue * 100) / 100,
          refunds: Math.round(totalRefunds * 100) / 100,
          cash: Math.round(totalCash * 100) / 100,
          card: Math.round(totalCard * 100) / 100,
        },
        orders: filteredOrders.map((o) => ({
          orderNumber: o.orderNumber,
          createdAt: o.createdAt,
          deliveredAt: o.deliveredAt,
          source: o.source,
          status: o.status,
          paymentStatus: o.paymentStatus,
          totalAmount: o.totalAmount,
          customerName: o.customerName,
        })),
        cashClosings: store.cashClosings.filter(
          (c) => c.businessDate >= fromDate && c.businessDate <= toDate,
        ),
      }
      return report as T
    }

    case 'staff_list_cash_closings': {
      resolveStaff(String(params.p_token || ''))
      return store.cashClosings as T
    }

    case 'staff_close_cash_day': {
      const staff = resolveStaff(String(params.p_token || ''))
      const date = String(params.p_date || now.toISOString().split('T')[0])
      const actualCash = Number(params.p_actual_cash)
      const note = params.p_note ? String(params.p_note) : null

      let expectedCash = 0
      let expectedCard = 0
      for (const order of store.orders) {
        if (order.status !== 'DELIVERED') continue
        for (const p of order.payments) {
          if (p.paymentType === 'PAYMENT') {
            if (p.paymentMethod === 'CASH') expectedCash += p.amount
            if (p.paymentMethod === 'CARD') expectedCard += p.amount
          } else if (p.paymentType === 'REFUND') {
            if (p.paymentMethod === 'CASH') expectedCash -= p.amount
            if (p.paymentMethod === 'CARD') expectedCard -= p.amount
          }
        }
      }
      expectedCash = Math.round(expectedCash * 100) / 100
      expectedCard = Math.round(expectedCard * 100) / 100

      const closing: CashClosing = {
        id: `close-${Date.now()}`,
        businessDate: date,
        expectedCash,
        expectedCard,
        actualCash,
        differenceAmount: Math.round((actualCash - expectedCash) * 100) / 100,
        closedAt: now.toISOString(),
        closedByName: staff.displayName,
        note,
        deliveredOrders: store.orders.filter((o) => o.status === 'DELIVERED').length,
        averagePrepMinutes: 8,
      }

      store.cashClosings.push(closing)
      persistStore()
      return closing as T
    }

    case 'staff_categories_admin': {
      resolveStaff(String(params.p_token || ''))
      const categories: AdminCategory[] = store.categories.map((cat) => ({
        ...cat,
        productCount: store.products.filter(
          (p) => p.categoryId === cat.id && p.availabilityStatus !== 'ARCHIVED',
        ).length,
      }))
      return categories as T
    }

    case 'staff_manage_category': {
      resolveStaff(String(params.p_token || ''))
      const action = String(params.p_action || '')
      const payload = params.p_category as CategoryInput

      if (action === 'CREATE') {
        const id = `cat-${Date.now()}`
        const newCat: AdminCategory = {
          id,
          name: payload.name,
          sortOrder: payload.sortOrder ?? 10,
          isArchived: false,
          productCount: 0,
          icon: payload.icon ?? null,
        }
        store.categories.push(newCat)
        persistStore()
        notifyLiveSync()
        return { id } as T
      } else if (action === 'UPDATE') {
        const cat = store.categories.find((c) => c.id === payload.id)
        if (!cat) throw new AppError('Kategori bulunamadı.')
        cat.name = payload.name
        if (payload.sortOrder !== undefined) cat.sortOrder = payload.sortOrder
        if (payload.icon !== undefined) cat.icon = payload.icon
        persistStore()
        notifyLiveSync()
        return { id: cat.id } as T
      } else if (action === 'ARCHIVE') {
        const cat = store.categories.find((c) => c.id === payload.id)
        if (!cat) throw new AppError('Kategori bulunamadı.')
        cat.isArchived = true
        persistStore()
        notifyLiveSync()
        return { id: cat.id } as T
      }
      return { id: payload.id || 'ok' } as T
    }

    case 'staff_products_admin': {
      resolveStaff(String(params.p_token || ''))
      return store.products.map((p) => ({
        ...p,
        quickModifiers: p.quickModifiers ? [...p.quickModifiers] : [],
      })) as T
    }

    case 'staff_save_product': {
      const staff = resolveStaff(String(params.p_token || ''))
      if (staff.role !== 'MANAGER') {
        throw new AppError('Bu işlem için yönetici yetkisi gerekir.')
      }
      const p = params.p_product as ProductInput

      const category = store.categories.find((c) => c.id === p.categoryId)
      const categoryName = category ? category.name : 'Genel'

      if (p.id) {
        const existing = store.products.find((prod) => prod.id === p.id)
        if (!existing) throw new AppError('Ürün bulunamadı.')

        const prevQty = existing.stockQuantity
        const nextTrack = p.trackStock !== undefined ? Boolean(p.trackStock) : existing.trackStock
        const nextQty =
          p.stockQuantity !== undefined ? Math.max(0, Math.trunc(p.stockQuantity)) : existing.stockQuantity
        const nextThreshold =
          p.lowStockThreshold !== undefined
            ? Math.max(0, Math.trunc(p.lowStockThreshold))
            : existing.lowStockThreshold
        const nextRule: StockRestockRule = p.stockRestockRule ?? existing.stockRestockRule

        existing.categoryId = p.categoryId
        existing.categoryName = categoryName
        existing.name = p.name
        existing.description = p.description ?? null
        existing.price = p.price
        existing.sortOrder = p.sortOrder ?? 10
        if (p.imageUrl !== undefined) existing.imageUrl = p.imageUrl
        if (p.quickModifiers !== undefined) existing.quickModifiers = p.quickModifiers
        if (p.requiresPrep !== undefined) existing.requiresPrep = Boolean(p.requiresPrep)

        if (p.availabilityStatus) {
          existing.availabilityStatus = p.availabilityStatus
          if (p.availabilityStatus === 'ACTIVE') {
            existing.availabilityNote = null
            existing.autoClosedByStock = false
          } else if (p.availabilityStatus === 'CLOSED') {
            existing.autoClosedByStock = false
          }
        }

        existing.trackStock = nextTrack
        existing.stockQuantity = nextQty
        existing.lowStockThreshold = nextThreshold
        existing.stockRestockRule = nextRule

        if (nextTrack && nextQty !== prevQty) {
          store.stockMovements.unshift({
            id: `sm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            productId: existing.id,
            productName: existing.name,
            movementType: 'COUNT_CORRECTION',
            delta: nextQty - prevQty,
            quantityBefore: prevQty,
            quantityAfter: nextQty,
            orderId: null,
            orderNumber: null,
            note: 'Ürün düzenlemeden stok güncellemesi',
            staffName: staff.displayName,
            createdAt: now.toISOString(),
          })
        }

        if (nextTrack && nextQty === 0 && existing.availabilityStatus === 'ACTIVE') {
          existing.availabilityStatus = 'CLOSED'
          existing.availabilityNote = 'Tükendi'
          existing.availabilityNotePublic = true
          existing.autoClosedByStock = true
        } else if (
          ((nextTrack && nextQty > 0) || !nextTrack) &&
          existing.availabilityStatus === 'CLOSED' &&
          existing.autoClosedByStock
        ) {
          existing.availabilityStatus = 'ACTIVE'
          existing.availabilityNote = null
          existing.availabilityNotePublic = true
          existing.autoClosedByStock = false
        }

        persistStore()
        notifyLiveSync()
        return { id: existing.id } as T
      } else {
        const id = `prod-${Date.now()}`
        const trackStock = Boolean(p.trackStock)
        const stockQuantity = Math.max(0, Math.trunc(p.stockQuantity ?? 0))
        const lowStockThreshold = Math.max(0, Math.trunc(p.lowStockThreshold ?? 5))
        const stockRestockRule: StockRestockRule = p.stockRestockRule ?? 'ALWAYS'
        let availabilityStatus: AvailabilityStatus = p.availabilityStatus ?? 'ACTIVE'
        let availabilityNote: string | null = null
        let availabilityNotePublic = false
        let autoClosedByStock = false

        if (trackStock && stockQuantity === 0 && availabilityStatus === 'ACTIVE') {
          availabilityStatus = 'CLOSED'
          availabilityNote = 'Tükendi'
          availabilityNotePublic = true
          autoClosedByStock = true
        }

        const newProd: AdminProduct = {
          id,
          categoryId: p.categoryId,
          categoryName,
          name: p.name,
          description: p.description ?? null,
          price: p.price,
          imageUrl: p.imageUrl ?? null,
          sortOrder: p.sortOrder ?? 10,
          availabilityStatus,
          availabilityNote,
          availabilityNotePublic,
          quickModifiers: p.quickModifiers ?? [],
          requiresPrep: p.requiresPrep !== undefined ? Boolean(p.requiresPrep) : true,
          trackStock,
          stockQuantity,
          lowStockThreshold,
          stockRestockRule,
          autoClosedByStock,
        }
        store.products.push(newProd)

        if (trackStock && stockQuantity > 0) {
          store.stockMovements.unshift({
            id: `sm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            productId: id,
            productName: newProd.name,
            movementType: 'RESTOCK',
            delta: stockQuantity,
            quantityBefore: 0,
            quantityAfter: stockQuantity,
            orderId: null,
            orderNumber: null,
            note: 'Başlangıç stoğu',
            staffName: staff.displayName,
            createdAt: now.toISOString(),
          })
        }

        persistStore()
        notifyLiveSync()
        return { id } as T
      }
    }

    case 'staff_set_product_availability': {
      const staff = resolveStaff(String(params.p_token || ''))
      if (staff.role !== 'MANAGER') {
        throw new AppError('Bu işlem için yönetici yetkisi gerekir.')
      }
      const productId = String(params.p_product_id || '')
      const status = params.p_status as AvailabilityStatus
      const note = params.p_note ? String(params.p_note) : null
      const notePublic = Boolean(params.p_note_public)

      const prod = store.products.find((p) => p.id === productId)
      if (!prod) throw new AppError('Ürün bulunamadı.')

      if (status === 'ACTIVE' && prod.trackStock && prod.stockQuantity <= 0) {
        throw new AppError('Stoğu 0 olan ürün satışa açılmadan önce stok eklenmelidir.')
      }

      prod.availabilityStatus = status
      prod.availabilityNote = status === 'CLOSED' ? note : null
      prod.availabilityNotePublic = status === 'CLOSED' ? notePublic : true
      prod.autoClosedByStock = false
      persistStore()
      return true as T
    }

    case 'staff_stock_products': {
      const staff = resolveStaff(String(params.p_token || ''))
      if (staff.role !== 'CASHIER' && staff.role !== 'MANAGER') {
        throw new AppError('Bu işlem için yetkiniz yok.')
      }
      const list: StockProductSummary[] = store.products
        .filter((p) => p.availabilityStatus !== 'ARCHIVED')
        .map((p) => ({
          id: p.id,
          categoryId: p.categoryId,
          categoryName: p.categoryName,
          name: p.name,
          availabilityStatus: p.availabilityStatus,
          availabilityNote: p.availabilityNote,
          requiresPrep: p.requiresPrep,
          trackStock: p.trackStock,
          stockQuantity: p.stockQuantity,
          lowStockThreshold: p.lowStockThreshold,
          stockRestockRule: p.stockRestockRule,
          autoClosedByStock: p.autoClosedByStock,
        }))
      return list as T
    }

    case 'staff_adjust_stock': {
      const staff = resolveStaff(String(params.p_token || ''))
      if (staff.role !== 'CASHIER' && staff.role !== 'MANAGER') {
        throw new AppError('Bu işlem için yetkiniz yok.')
      }
      const productId = String(params.p_product_id || '')
      const movementType = String(params.p_movement_type || '').toUpperCase() as StockMovementType
      const delta = Math.trunc(Number(params.p_delta ?? 0))
      const note = params.p_note ? String(params.p_note).trim() : null

      const prod = store.products.find((p) => p.id === productId)
      if (!prod || prod.availabilityStatus === 'ARCHIVED') throw new AppError('Ürün bulunamadı.')
      if (!prod.trackStock) throw new AppError(`${prod.name} ürününde stok takibi kapalı.`)

      if (movementType === 'RESTOCK' && delta <= 0) {
        throw new AppError('Teslimat miktarı sıfırdan büyük olmalıdır.')
      }
      if (
        (movementType === 'WASTE' || movementType === 'TREAT' || movementType === 'STAFF_CONSUMPTION') &&
        delta >= 0
      ) {
        throw new AppError('Düşüm miktarı negatif olmalıdır.')
      }
      if (movementType === 'COUNT_CORRECTION' && delta === 0) {
        throw new AppError('Sayım farkı sıfır olamaz.')
      }

      if (movementType === 'MANUAL_ZERO') {
        applyStockDelta(store, prod, -prod.stockQuantity, 'MANUAL_ZERO', {
          note: note || 'Stok sıfırlandı',
          staffName: staff.displayName,
          nowIso: now.toISOString(),
        })
      } else {
        applyStockDelta(store, prod, delta, movementType, {
          note,
          staffName: staff.displayName,
          nowIso: now.toISOString(),
        })
      }

      persistStore()
      return {
        productId: prod.id,
        stockQuantity: prod.stockQuantity,
        availabilityStatus: prod.availabilityStatus,
        autoClosedByStock: prod.autoClosedByStock,
      } as T
    }

    case 'staff_mark_product_out_of_stock': {
      const staff = resolveStaff(String(params.p_token || ''))
      if (staff.role !== 'CASHIER' && staff.role !== 'MANAGER') {
        throw new AppError('Bu işlem için yetkiniz yok.')
      }
      const productId = String(params.p_product_id || '')
      const note = params.p_note ? String(params.p_note).trim() : 'Tükendi'

      const prod = store.products.find((p) => p.id === productId)
      if (!prod || prod.availabilityStatus === 'ARCHIVED') throw new AppError('Ürün bulunamadı.')

      if (prod.trackStock) {
        applyStockDelta(store, prod, -prod.stockQuantity, 'MANUAL_ZERO', {
          note: 'Mutfak/Kasa bildirimi ile tükendi işaretlendi',
          staffName: staff.displayName,
          nowIso: now.toISOString(),
        })
      } else {
        prod.availabilityStatus = 'CLOSED'
        prod.availabilityNote = note || 'Tükendi'
        prod.availabilityNotePublic = true
        prod.autoClosedByStock = false
      }

      persistStore()
      return true as T
    }

    case 'staff_stock_movements': {
      const staff = resolveStaff(String(params.p_token || ''))
      if (staff.role !== 'CASHIER' && staff.role !== 'MANAGER') {
        throw new AppError('Bu işlem için yetkiniz yok.')
      }
      const productId = params.p_product_id ? String(params.p_product_id) : null
      const limit = Math.max(1, Math.min(500, Number(params.p_limit ?? 100)))

      const list = store.stockMovements
        .filter((m) => (!productId ? true : m.productId === productId))
        .slice(0, limit)
      return list as T
    }

    case 'staff_delivery_slots_admin': {
      resolveStaff(String(params.p_token || ''))
      return store.deliverySlots as T
    }

    case 'staff_manage_delivery_slot': {
      resolveStaff(String(params.p_token || ''))
      const action = String(params.p_action || '')
      const slot = params.p_slot as DeliverySlotInput

      if (action === 'CREATE') {
        const id = `slot-${Date.now()}`
        const newSlot: AdminDeliverySlot = {
          id,
          label: slot.label,
          targetTime: slot.targetTime,
          sortOrder: slot.sortOrder ?? 10,
          active: slot.active !== undefined ? slot.active : true,
        }
        store.deliverySlots.push(newSlot)
        persistStore()
        return { id } as T
      } else if (action === 'UPDATE') {
        const sl = store.deliverySlots.find((s) => s.id === slot.id)
        if (!sl) throw new AppError('Teslimat saati bulunamadı.')
        sl.label = slot.label
        sl.targetTime = slot.targetTime
        if (slot.sortOrder !== undefined) sl.sortOrder = slot.sortOrder
        if (slot.active !== undefined) sl.active = slot.active
        persistStore()
        return { id: sl.id } as T
      } else if (action === 'TOGGLE') {
        const sl = store.deliverySlots.find((s) => s.id === slot.id)
        if (!sl) throw new AppError('Teslimat saati bulunamadı.')
        sl.active = !sl.active
        persistStore()
        return { id: sl.id } as T
      }
      return { id: slot.id || 'ok' } as T
    }

    case 'staff_get_settings': {
      resolveStaff(String(params.p_token || ''))
      return {
        kitchenWarningMinutes: store.kitchenWarningMinutes,
        kitchenLateMinutes: store.kitchenLateMinutes,
        onlineOrderingEnabled: store.onlineOrderingEnabled,
      } as T
    }

    case 'staff_set_kitchen_thresholds': {
      resolveStaff(String(params.p_token || ''))
      store.kitchenWarningMinutes = Number(params.p_warning_minutes)
      store.kitchenLateMinutes = Number(params.p_late_minutes)
      persistStore()
      return true as T
    }

    case 'staff_toggle_online_ordering': {
      resolveStaff(String(params.p_token || ''))
      store.onlineOrderingEnabled = Boolean(params.p_enabled)
      persistStore()
      return true as T
    }

    default:
      throw new AppError(`Mock RPC desteklenmiyor: ${name}`)
  }
}
