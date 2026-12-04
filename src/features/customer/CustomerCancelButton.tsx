import { useEffect, useState } from 'react'
import { publicApi } from '../../lib/api'
import { toUserMessage } from '../../lib/errors'
import type { OrderStatus } from '../../types/domain'

const CANCEL_WINDOW_SECONDS = 30

interface CustomerCancelButtonProps {
  orderNumber: number
  trackingToken: string
  status: OrderStatus
  createdAt: string
  onCancelled: () => void
}

/**
 * Müşterinin siparişten sonraki ilk 30 saniye ve 'NEW' durumundayken
 * tek tıkla siparişini iptal edebilmesi için canlı geri sayımlı buton.
 */
export function CustomerCancelButton({
  orderNumber,
  trackingToken,
  status,
  createdAt,
  onCancelled,
}: CustomerCancelButtonProps) {
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const createdMs = new Date(createdAt).getTime()
  const elapsedSec = Number.isNaN(createdMs) ? CANCEL_WINDOW_SECONDS : Math.floor((nowMs - createdMs) / 1000)
  const secondsLeft = Math.max(0, CANCEL_WINDOW_SECONDS - elapsedSec)
  const visible = status === 'NEW' && secondsLeft > 0

  useEffect(() => {
    if (!visible) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [visible])

  if (!visible) return null

  async function handleCancel() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await publicApi.cancelOrder(orderNumber, trackingToken)
      onCancelled()
    } catch (cause) {
      setError(toUserMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-2">
      <button
        type="button"
        className="btn btn-sm btn-outline-danger"
        disabled={busy}
        onClick={() => void handleCancel()}
      >
        {busy ? 'İptal ediliyor…' : `Siparişi İptal Et (${secondsLeft} sn)`}
      </button>
      {error ? <div className="small text-danger mt-1">{error}</div> : null}
    </div>
  )
}
