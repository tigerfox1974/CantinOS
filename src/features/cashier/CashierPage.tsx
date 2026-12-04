import { useMemo, useState } from 'react'
import { ErrorAlert, PageHeader } from '../../components/Feedback'
import { StockManagementModal } from '../../components/StockManagementModal'
import { publicApi, staffOrderApi } from '../../lib/api'
import { formatTime } from '../../lib/format'
import { useOnlineStatus, usePolling } from '../../lib/polling'
import type { CashierOrderResult } from '../../types/domain'
import { useAuth } from '../staff-auth/AuthProvider'
import { NewOrderPanel } from './NewOrderPanel'
import { ReadyOrdersPanel } from './ReadyOrdersPanel'
import { Receipt } from './Receipt'
import { ReceiptModal } from './ReceiptModal'
import type { ReceiptSize } from './cashier-utils'

const AUTO_RECEIPT_KEY = 'cantinos.cashier.auto_receipt'
const PIN_DELIVERY_KEY = 'cantinos.cashier.pin_delivery'

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return fallback
    return raw === 'true'
  } catch {
    return fallback
  }
}

export function CashierPage() {
  const { session } = useAuth()
  const token = session?.token ?? ''
  const online = useOnlineStatus()

  const [autoOpenReceipt, setAutoOpenReceipt] = useState<boolean>(() => readBoolPref(AUTO_RECEIPT_KEY, true))
  const [pinDelivery, setPinDelivery] = useState<boolean>(() => readBoolPref(PIN_DELIVERY_KEY, false))
  const [receipt, setReceipt] = useState<CashierOrderResult | null>(null)
  const [lastReceipt, setLastReceipt] = useState<CashierOrderResult | null>(null)
  const [receiptSize, setReceiptSize] = useState<ReceiptSize>('80')
  const [deliveryDrawerOpen, setDeliveryDrawerOpen] = useState(false)
  const [stockModalOpen, setStockModalOpen] = useState(false)

  const menuPoll = usePolling(() => publicApi.getMenu(), { enabled: token.length > 0 })
  const ordersPoll = usePolling(() => staffOrderApi.list(token), { enabled: token.length > 0 })
  const deliveredPoll = usePolling(() => staffOrderApi.list(token, 'DELIVERED_TODAY'), {
    enabled: token.length > 0 && (deliveryDrawerOpen || pinDelivery),
  })

  const orders = useMemo(() => ordersPoll.data ?? [], [ordersPoll.data])
  const deliveredOrders = useMemo(() => deliveredPoll.data ?? [], [deliveredPoll.data])
  const readyCount = useMemo(() => orders.filter((o) => o.status === 'READY').length, [orders])
  const preparingCount = useMemo(
    () => orders.filter((o) => o.status === 'NEW' || o.status === 'PREPARING').length,
    [orders],
  )

  function showOrStoreReceipt(nextReceipt: CashierOrderResult, forceOpen = false) {
    setLastReceipt(nextReceipt)
    if (forceOpen || autoOpenReceipt) {
      setReceipt(nextReceipt)
    }
  }

  function handleCreated(result: CashierOrderResult) {
    showOrStoreReceipt(result)
    void menuPoll.refresh()
    void ordersPoll.refresh()
  }

  function closeReceipt() {
    setReceipt(null)
  }

  function toggleAutoReceipt() {
    const next = !autoOpenReceipt
    setAutoOpenReceipt(next)
    try {
      localStorage.setItem(AUTO_RECEIPT_KEY, String(next))
    } catch {
      // ignore
    }
  }

  function togglePinDelivery() {
    const next = !pinDelivery
    setPinDelivery(next)
    try {
      localStorage.setItem(PIN_DELIVERY_KEY, String(next))
    } catch {
      // ignore
    }
  }

  if (!token) {
    return <ErrorAlert message="Oturum bulunamadı. Lütfen yeniden giriş yapın." />
  }

  return (
    <>
      <PageHeader
        title="Kasa (POS)"
        subtitle={
          <span className="d-inline-flex flex-wrap align-items-center gap-2">
            <span>Kasiyer: <strong>{session?.staff.displayName ?? '—'}</strong></span>
            <span className="live-indicator">
              <span className="live-dot" aria-hidden="true" />
              {online ? `Canlı · ${formatTime(ordersPoll.lastUpdatedAt)}` : 'Çevrimdışı'}
            </span>
          </span>
        }
        actions={
          <div className="d-flex flex-wrap align-items-center gap-2">
            <button
              type="button"
              className={`btn btn-sm ${autoOpenReceipt ? 'btn-outline-secondary' : 'btn-warning'}`}
              onClick={toggleAutoReceipt}
              title="Satış veya tahsilat sonrası fiş penceresi otomatik açılsın mı?"
            >
              {autoOpenReceipt ? '🧾 Oto Fiş: Açık' : '🧾 Oto Fiş: Kapalı'}
            </button>

            {lastReceipt ? (
              <button
                type="button"
                className="btn btn-sm btn-outline-dark"
                onClick={() => setReceipt(lastReceipt)}
                title="Son işlem fişini aç"
              >
                Son Fiş (#{lastReceipt.orderNumber})
              </button>
            ) : null}

            <button
              type="button"
              className={`btn btn-sm d-none d-xl-inline-flex align-items-center gap-1 ${
                pinDelivery ? 'btn-primary' : 'btn-outline-secondary'
              }`}
              onClick={togglePinDelivery}
              title="Geniş ekranda Teslimat İstasyonunu sağda sabit tut"
            >
              <span>📌</span>
              <span>{pinDelivery ? 'Sabit Panel' : 'Sabitle'}</span>
            </button>

            <button
              type="button"
              className="btn btn-outline-primary d-inline-flex align-items-center gap-1"
              onClick={() => setStockModalOpen(true)}
              title="Stok girişi, sayım ve hareketler"
            >
              <span aria-hidden="true">📦</span>
              <span>Stok</span>
            </button>

            {/* Teslimat İstasyonu Çekmece Butonu (Hazır sipariş olunca yeşil nabız atar) */}
            <button
              type="button"
              className={`btn ${
                readyCount > 0 ? 'btn-success cashier-delivery-alert-btn' : 'btn-outline-secondary'
              } d-inline-flex align-items-center gap-2`}
              onClick={() => setDeliveryDrawerOpen(true)}
              aria-label={`Teslimat İstasyonu (${readyCount} hazır, ${preparingCount} hazırlanıyor)`}
            >
              <span aria-hidden="true">🔔</span>
              <span className="fw-semibold">Teslimatlar</span>
              <span
                className={`badge rounded-pill ${
                  readyCount > 0 ? 'text-bg-light text-success fw-bold' : 'text-bg-secondary'
                }`}
              >
                {readyCount}
              </span>
            </button>

            <button
              type="button"
              className="btn btn-outline-primary"
              onClick={() => {
                void menuPoll.refresh()
                void ordersPoll.refresh()
                if (deliveryDrawerOpen || pinDelivery) void deliveredPoll.refresh()
              }}
              title="Menü ve siparişleri yenile"
            >
              Yenile
            </button>
          </div>
        }
      />

      {!online ? (
        <div className="alert alert-danger py-2 small" role="alert">
          İnternet bağlantısı yok — bağlantı kurulana kadar satış ve teslimat işlemleri durduruldu.
        </div>
      ) : null}

      {menuPoll.error ? (
        <ErrorAlert message={menuPoll.error} onRetry={() => void menuPoll.refresh()} />
      ) : null}

      {ordersPoll.error ? (
        <ErrorAlert message={ordersPoll.error} onRetry={() => void ordersPoll.refresh()} />
      ) : null}

      <div className="cashier-layout-wrapper pb-3">
        <div className={pinDelivery ? 'row g-3' : undefined}>
          <div className={pinDelivery ? 'col-12 col-xl-8' : undefined}>
            <NewOrderPanel
              token={token}
              menu={menuPoll.data}
              loading={menuPoll.loading}
              offline={!online}
              onCreated={handleCreated}
            />
          </div>
          {pinDelivery ? (
            <div className="col-12 col-xl-4 d-none d-xl-block">
              <ReadyOrdersPanel
                token={token}
                orders={orders}
                deliveredOrders={deliveredOrders}
                loading={ordersPoll.loading}
                loadingDelivered={deliveredPoll.loading}
                offline={!online}
                cashierName={session?.staff.displayName ?? 'Kasiyer'}
                onChanged={async () => {
                  await Promise.all([ordersPoll.refresh(), deliveredPoll.refresh()])
                }}
                onMenuRefresh={menuPoll.refresh}
                onShowReceipt={(r) => showOrStoreReceipt(r, true)}
              />
            </div>
          ) : null}
        </div>
      </div>

      {/* SAĞDAN KAYAN TESLİMAT ÇEKMECESİ */}
      {deliveryDrawerOpen ? (
        <div
          className="cart-drawer-backdrop"
          onClick={() => setDeliveryDrawerOpen(false)}
        >
          <div
            className="cart-drawer-panel"
            style={{ width: '540px' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="cart-drawer-header">
              <div className="d-flex align-items-center gap-2">
                <span style={{ fontSize: '1.4rem' }}>🔔</span>
                <h3 className="h5 mb-0 fw-bold">Teslimat İstasyonu</h3>
                {readyCount > 0 ? (
                  <span className="badge text-bg-success">{readyCount} Hazır</span>
                ) : (
                  <span className="badge text-bg-secondary">{orders.length} Sipariş</span>
                )}
              </div>
              <button
                type="button"
                className="btn-close"
                onClick={() => setDeliveryDrawerOpen(false)}
                aria-label="Kapat"
              />
            </div>
            <div className="cart-drawer-body">
              <ReadyOrdersPanel
                token={token}
                orders={orders}
                deliveredOrders={deliveredOrders}
                loading={ordersPoll.loading}
                loadingDelivered={deliveredPoll.loading}
                offline={!online}
                cashierName={session?.staff.displayName ?? 'Kasiyer'}
                onChanged={async () => {
                  await Promise.all([ordersPoll.refresh(), deliveredPoll.refresh()])
                }}
                onMenuRefresh={menuPoll.refresh}
                onShowReceipt={(r) => showOrStoreReceipt(r, true)}
              />
            </div>
          </div>
        </div>
      ) : null}

      <StockManagementModal
        open={stockModalOpen}
        token={token}
        onChanged={async () => {
          await Promise.all([menuPoll.refresh(), ordersPoll.refresh()])
        }}
        onClose={() => setStockModalOpen(false)}
      />

      {/* Fiş Yazdırma Alanı & Fiş Modal */}
      <div className="print-area">
        {receipt ? <Receipt receipt={receipt} size={receiptSize} /> : null}
      </div>

      <ReceiptModal
        open={receipt !== null}
        receipt={receipt}
        size={receiptSize}
        onSizeChange={setReceiptSize}
        onClose={closeReceipt}
      />
    </>
  )
}
