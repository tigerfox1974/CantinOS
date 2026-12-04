import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ConfirmDialog } from '../../components/Dialogs'
import { ErrorAlert, LoadingBlock, PageHeader } from '../../components/Feedback'
import { staffAdminApi, staffOrderApi } from '../../lib/api'
import { logTechnicalError, toUserMessage } from '../../lib/errors'
import { formatTime } from '../../lib/format'
import { useClock, usePolling } from '../../lib/polling'
import type { ProblemType, StaffOrder } from '../../types/domain'
import { useAuth } from '../staff-auth/AuthProvider'
import { KitchenOrderCard } from './KitchenOrderCard'
import { ProblemModal } from './ProblemModal'
import { useKitchenSound } from './useKitchenSound'
import {
  DEFAULT_THRESHOLDS,
  estimateKitchenWaitRange,
  groupKitchenOrders,
  normalizeThresholds,
  orderElapsedMinutes,
  orderRemainingToTargetMinutes,
  orderUrgencyForOrder,
  summarizeBatchPrep,
  type KitchenColumns,
  type KitchenThresholds,
} from './kitchen-utils'

interface KitchenAlert {
  id: string
  kind: 'cancelled' | 'updated'
  orderNumber: number
  message: string
}

function buildOrderContentSignature(order: StaffOrder): string {
  const itemsSig = order.items
    .map((i) => `${i.productId}:${i.quantity}:${i.lineNote ?? ''}`)
    .join('|')
  return `${order.deliveryLabel}::${order.generalNote ?? ''}::${itemsSig}`
}

const COLUMN_META: Array<{ key: keyof KitchenColumns; title: string; badgeClass: string }> = [
  { key: 'newOrders', title: 'Yeni Siparişler', badgeClass: 'text-bg-info' },
  { key: 'preparing', title: 'Hazırlanıyor', badgeClass: 'text-bg-warning' },
  { key: 'ready', title: 'Hazır', badgeClass: 'text-bg-success' },
]

interface OrderRef {
  id: string
  orderNumber: number
}

export function KitchenPage() {
  const { session } = useAuth()
  const token = session?.token ?? null

  const [thresholds, setThresholds] = useState<KitchenThresholds>(DEFAULT_THRESHOLDS)
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [revertOrder, setRevertOrder] = useState<OrderRef | null>(null)
  const [problemOrder, setProblemOrder] = useState<OrderRef | null>(null)
  const [kitchenAlerts, setKitchenAlerts] = useState<KitchenAlert[]>([])
  const [updatedOrderIds, setUpdatedOrderIds] = useState<string[]>([])

  const now = useClock(1000)
  const sound = useKitchenSound()

  const loadOrders = useCallback(() => {
    if (!token) return Promise.resolve<StaffOrder[]>([])
    return staffOrderApi.list(token)
  }, [token])

  const { data, error, loading, refresh, lastUpdatedAt } = usePolling(loadOrders, { enabled: Boolean(token) })

  useEffect(() => {
    if (!token) return
    let active = true
    staffAdminApi
      .getSettings(token)
      .then((settings) => {
        if (active) setThresholds(normalizeThresholds(settings))
      })
      .catch((cause) => {
        logTechnicalError('kitchen:settings', cause)
      })
    return () => {
      active = false
    }
  }, [token])

  const orders = useMemo(
    () => (data ?? []).filter((o) => o.status !== 'CANCELLED'),
    [data],
  )
  const columns = useMemo(() => groupKitchenOrders(orders), [orders])
  const batchItems = useMemo(() => summarizeBatchPrep(orders), [orders])
  const waitRange = useMemo(() => estimateKitchenWaitRange(orders), [orders])

  const seenNewNumbersRef = useRef<Set<number> | null>(null)
  const prevSnapshotRef = useRef<Map<string, { status: StaffOrder['status']; sig: string }> | null>(null)
  const alertedCancelIdsRef = useRef<Set<string>>(new Set())
  const { playNewOrderBeep } = sound

  useEffect(() => {
    if (!data) return
    const newNumbers = data.filter((order) => order.status === 'NEW').map((order) => order.orderNumber)
    if (seenNewNumbersRef.current === null) {
      seenNewNumbersRef.current = new Set(newNumbers)
    } else {
      const seen = seenNewNumbersRef.current
      const hasNewOrder = newNumbers.some((orderNumber) => !seen.has(orderNumber))
      for (const orderNumber of newNumbers) seen.add(orderNumber)
      if (hasNewOrder) playNewOrderBeep()
    }

    const nextSnapshot = new Map<string, { status: StaffOrder['status']; sig: string }>()
    const nextAlerts: KitchenAlert[] = []
    const newlyUpdatedIds: string[] = []

    if (prevSnapshotRef.current === null) {
      for (const o of data) {
        if (o.status === 'CANCELLED') {
          alertedCancelIdsRef.current.add(o.id)
        } else {
          nextSnapshot.set(o.id, { status: o.status, sig: buildOrderContentSignature(o) })
        }
      }
      prevSnapshotRef.current = nextSnapshot
      return
    }

    const prevMap = prevSnapshotRef.current
    for (const o of data) {
      if (o.status === 'CANCELLED') {
        if (!alertedCancelIdsRef.current.has(o.id)) {
          alertedCancelIdsRef.current.add(o.id)
          const wasActive = prevMap.has(o.id)
          if (wasActive) {
            nextAlerts.push({
              id: `cancel-${o.id}`,
              kind: 'cancelled',
              orderNumber: o.orderNumber,
              message: `#${o.orderNumber} numaralı sipariş İPTAL EDİLDİ — hazırlamayı durdurun.${
                o.cancellationReason ? ` (${o.cancellationReason})` : ''
              }`,
            })
          }
        }
        continue
      }

      const sig = buildOrderContentSignature(o)
      const prev = prevMap.get(o.id)
      if (prev && (o.status === 'NEW' || o.status === 'PREPARING') && prev.sig !== sig) {
        newlyUpdatedIds.push(o.id)
        nextAlerts.push({
          id: `update-${o.id}-${Date.now()}`,
          kind: 'updated',
          orderNumber: o.orderNumber,
          message: `#${o.orderNumber} numaralı siparişin içeriği güncellendi — kalemleri kontrol edin.`,
        })
      }
      nextSnapshot.set(o.id, { status: o.status, sig })
    }

    prevSnapshotRef.current = nextSnapshot

    if (newlyUpdatedIds.length > 0) {
      setUpdatedOrderIds((curr) => Array.from(new Set([...curr, ...newlyUpdatedIds])))
    }
    if (nextAlerts.length > 0) {
      setKitchenAlerts((curr) => [...nextAlerts, ...curr].slice(0, 6))
      playNewOrderBeep()
    }
  }, [data, playNewOrderBeep])

  const changeStatus = useCallback(
    async (orderId: string, status: 'PREPARING' | 'READY'): Promise<boolean> => {
      if (!token) return false
      setBusyOrderId(orderId)
      setActionError(null)
      try {
        await staffOrderApi.setStatus(token, orderId, status)
        await refresh()
        return true
      } catch (cause) {
        setActionError(toUserMessage(cause))
        return false
      } finally {
        setBusyOrderId(null)
      }
    },
    [token, refresh],
  )

  const handleStart = useCallback(
    (orderId: string) => {
      void changeStatus(orderId, 'PREPARING')
    },
    [changeStatus],
  )

  const handleReady = useCallback(
    (orderId: string) => {
      void changeStatus(orderId, 'READY')
    },
    [changeStatus],
  )

  const handleRevert = useCallback((orderId: string, orderNumber: number) => {
    setRevertOrder({ id: orderId, orderNumber })
  }, [])

  const handleReportProblem = useCallback((orderId: string, orderNumber: number) => {
    setProblemOrder({ id: orderId, orderNumber })
  }, [])

  const closeProblem = useCallback(() => setProblemOrder(null), [])

  const confirmRevert = useCallback(async () => {
    if (!revertOrder) return
    const done = await changeStatus(revertOrder.id, 'PREPARING')
    if (done) setRevertOrder(null)
  }, [revertOrder, changeStatus])

  const submitProblem = useCallback(
    async (type: ProblemType, note: string) => {
      if (!token) throw new Error('Oturum doğrulanamadı. Lütfen yeniden giriş yapın.')
      if (!problemOrder) throw new Error('Sipariş bulunamadı. Lütfen tekrar deneyin.')
      await staffOrderApi.reportProblem(token, problemOrder.id, type, note.trim() ? note.trim() : undefined)
      setProblemOrder(null)
      await refresh()
    },
    [token, problemOrder, refresh],
  )

  if (!token) return <LoadingBlock label="Oturum doğrulanıyor…" />

  return (
    <div>
      <PageHeader
        title="Mutfak Ekranı"
        subtitle={`${orders.length} aktif sipariş · Tahmini bekleme ${waitRange.minMinutes}–${waitRange.maxMinutes} dk`}
        actions={
          <>
            <span className="live-indicator">
              <span className="live-dot" aria-hidden="true" />
              Canlı
              {lastUpdatedAt ? <span>· {formatTime(lastUpdatedAt)}</span> : null}
            </span>
            <button
              type="button"
              className={`btn btn-sm ${sound.enabled ? 'btn-success' : 'btn-outline-secondary'}`}
              aria-pressed={sound.enabled}
              aria-label={
                sound.enabled ? 'Sesli uyarı açık, kapatmak için tıklayın' : 'Sesli uyarı kapalı, açmak için tıklayın'
              }
              title={sound.enabled ? 'Yeni siparişlerde sesli uyarı açık' : 'Yeni siparişlerde sesli uyarı kapalı'}
              onClick={sound.toggle}
            >
              <span aria-hidden="true">{sound.enabled ? '🔔' : '🔇'}</span>{' '}
              {sound.enabled ? 'Sesi Aç' : 'Ses Kapalı'}
            </button>
          </>
        }
      />

      {sound.needsInteraction ? (
        <div
          className="alert alert-warning d-flex flex-wrap align-items-center justify-content-between gap-2"
          role="status"
        >
          <span>
            🔇 Tarayıcı ses izni bekliyor — yeni siparişlerde sesli uyarı çalması için ekrana dokunun.
          </span>
          <button type="button" className="btn btn-sm btn-warning" onClick={sound.unlockSound}>
            Sesi Etkinleştir
          </button>
        </div>
      ) : null}

      {kitchenAlerts.map((alert) => (
        <div
          key={alert.id}
          className={`alert ${
            alert.kind === 'cancelled' ? 'alert-danger' : 'alert-info'
          } d-flex flex-wrap align-items-center justify-content-between gap-2`}
          role="alert"
        >
          <span className="fw-semibold">
            {alert.kind === 'cancelled' ? '🚫 ' : '✏️ '}
            {alert.message}
          </span>
          <button
            type="button"
            className="btn-close"
            aria-label="Bildirimi kapat"
            onClick={() => setKitchenAlerts((curr) => curr.filter((a) => a.id !== alert.id))}
          />
        </div>
      ))}

      {error ? (
        <ErrorAlert
          message={error}
          onRetry={() => {
            void refresh()
          }}
        />
      ) : null}

      {actionError ? (
        <div className="alert alert-danger d-flex flex-wrap align-items-center justify-content-between gap-2" role="alert">
          <span>{actionError}</span>
          <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => setActionError(null)}>
            Kapat
          </button>
        </div>
      ) : null}

      {loading && !data ? (
        <LoadingBlock label="Siparişler yükleniyor…" />
      ) : (
        <>
          {batchItems.length > 0 ? (
            <section
              className="surface-card p-3 mb-3"
              aria-label="Toplu üretim özeti"
            >
              <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
                <div className="fw-semibold small text-uppercase text-body-secondary">
                  🔥 Toplu Üretim Sayacı (Bekleyen Toplam)
                </div>
                <span className="small text-body-secondary text-tabular">
                  {batchItems.reduce((sum, item) => sum + item.totalQuantity, 0)} kalem ürün sırada
                </span>
              </div>
              <div className="d-flex flex-wrap gap-2">
                {batchItems.map((item) => (
                  <div
                    key={item.productId}
                    className="badge rounded-pill text-bg-light border text-dark px-3 py-2 d-inline-flex align-items-center gap-2"
                    style={{ fontSize: '0.85rem' }}
                  >
                    <span className="fw-bold text-primary text-tabular">{item.totalQuantity}×</span>
                    <span className="fw-semibold">{item.productName}</span>
                    <span className="text-body-secondary fw-normal text-tabular">
                      ({item.preparingQuantity} hazırlanıyor · {item.newQuantity} yeni)
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          <div className="kitchen-board">
          {COLUMN_META.map((meta) => {
            const list = columns[meta.key]
            return (
              <section className="kitchen-column" key={meta.key} aria-label={meta.title}>
                <header className="kitchen-column-header">
                  <h2 className="h6 mb-0">{meta.title}</h2>
                  <span className={`badge ${meta.badgeClass}`}>{list.length}</span>
                </header>
                <div className="kitchen-column-body">
                  {list.length === 0 ? (
                    <p className="text-body-secondary small text-center mb-0 py-3">Sipariş yok</p>
                  ) : (
                    list.map((order) => (
                      <KitchenOrderCard
                        key={order.id}
                        order={order}
                        elapsedMinutes={orderElapsedMinutes(order, now)}
                        remainingToTargetMinutes={orderRemainingToTargetMinutes(order, now)}
                        urgency={orderUrgencyForOrder(order, now, thresholds)}
                        recentlyUpdated={updatedOrderIds.includes(order.id)}
                        busy={busyOrderId === order.id}
                        onStart={handleStart}
                        onReady={handleReady}
                        onRevert={handleRevert}
                        onReportProblem={handleReportProblem}
                      />
                    ))
                  )}
                </div>
              </section>
            )
          })}
          </div>
        </>
      )}

      <ConfirmDialog
        open={Boolean(revertOrder)}
        title="Siparişi geri al"
        message={
          <>
            <strong>#{revertOrder?.orderNumber ?? '—'}</strong> numaralı siparişi yeniden “Hazırlanıyor” durumuna almak
            istiyor musunuz?
          </>
        }
        confirmLabel="Geri Al"
        cancelLabel="Vazgeç"
        variant="warning"
        busy={Boolean(revertOrder && busyOrderId === revertOrder.id)}
        onConfirm={() => {
          void confirmRevert()
        }}
        onCancel={() => setRevertOrder(null)}
      />

      {problemOrder ? (
        <ProblemModal
          key={problemOrder.id}
          orderNumber={problemOrder.orderNumber}
          onClose={closeProblem}
          onSubmit={submitProblem}
        />
      ) : null}
    </div>
  )
}
