import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { ErrorAlert, LoadingBlock } from './Feedback'
import { Modal } from './Modal'
import { staffStockApi } from '../lib/api'
import { toUserMessage } from '../lib/errors'
import { formatDateTime } from '../lib/format'
import { getLowStockCount, STOCK_MOVEMENT_LABELS } from '../lib/stock'
import type { StockMovement, StockProductSummary } from '../types/domain'

type AdjustAction = 'RESTOCK' | 'COUNT_CORRECTION' | 'WASTE' | 'TREAT' | 'STAFF_CONSUMPTION' | 'MANUAL_ZERO'

interface StockManagementModalProps {
  open: boolean
  token: string
  initialProductId?: string | null
  onChanged: () => Promise<void> | void
  onClose: () => void
}

export function StockManagementModal({
  open,
  token,
  initialProductId = null,
  onChanged,
  onClose,
}: StockManagementModalProps) {
  const [products, setProducts] = useState<StockProductSummary[]>([])
  const [movements, setMovements] = useState<StockMovement[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [onlyAlerts, setOnlyAlerts] = useState(false)
  const [selectedProductId, setSelectedProductId] = useState<string>('')
  const [action, setAction] = useState<AdjustAction>('RESTOCK')
  const [amountText, setAmountText] = useState('10')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [successMsg, setSuccessMsg] = useState<string | null>(null)

  const loadData = useCallback(async () => {
    if (!token || !open) return
    setLoading(true)
    setLoadError(null)
    try {
      const [prodList, moveList] = await Promise.all([
        staffStockApi.listProducts(token),
        staffStockApi.movements(token, undefined, 40),
      ])
      setProducts(prodList)
      setMovements(moveList)
      setSelectedProductId((current) => {
        if (initialProductId && prodList.some((p) => p.id === initialProductId)) return initialProductId
        if (current && prodList.some((p) => p.id === current)) return current
        const firstTracked = prodList.find((p) => p.trackStock)
        return firstTracked?.id ?? prodList[0]?.id ?? ''
      })
    } catch (cause) {
      setLoadError(toUserMessage(cause))
    } finally {
      setLoading(false)
    }
  }, [token, open, initialProductId])

  useEffect(() => {
    if (open) {
      setFormError(null)
      setSuccessMsg(null)
      void loadData()
    }
  }, [open, loadData])

  useEffect(() => {
    if (open && initialProductId) {
      setSelectedProductId(initialProductId)
    }
  }, [open, initialProductId])

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === selectedProductId) ?? null,
    [products, selectedProductId],
  )

  useEffect(() => {
    if (!selectedProduct) return
    if (action === 'COUNT_CORRECTION') {
      setAmountText(String(selectedProduct.stockQuantity))
    } else if (action === 'RESTOCK') {
      setAmountText('10')
    } else if (action !== 'MANUAL_ZERO') {
      setAmountText('1')
    }
  }, [action, selectedProduct])

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLocaleLowerCase('tr-TR')
    return products.filter((p) => {
      if (onlyAlerts) {
        if (!p.trackStock) return false
        const isOut = p.stockQuantity <= 0
        const isLow = getLowStockCount(p) !== null
        if (!isOut && !isLow) return false
      }
      if (!q) return true
      return `${p.name} ${p.categoryName}`.toLocaleLowerCase('tr-TR').includes(q)
    })
  }, [products, search, onlyAlerts])

  const visibleMovements = useMemo(() => {
    if (!selectedProductId) return movements.slice(0, 20)
    const productMoves = movements.filter((m) => m.productId === selectedProductId)
    return (productMoves.length > 0 ? productMoves : movements).slice(0, 20)
  }, [movements, selectedProductId])

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!selectedProduct || busy) return
    if (!selectedProduct.trackStock) {
      setFormError('Bu üründe stok takibi kapalı. Yönetici panelinden açabilirsiniz.')
      return
    }

    setFormError(null)
    setSuccessMsg(null)

    let delta = 0
    if (action === 'MANUAL_ZERO') {
      delta = -selectedProduct.stockQuantity
    } else {
      const parsed = Math.trunc(Number(amountText))
      if (!Number.isFinite(parsed) || parsed < 0) {
        setFormError('Geçerli bir tam sayı girin.')
        return
      }
      if (action === 'RESTOCK') {
        if (parsed <= 0) {
          setFormError('Teslimat miktarı 0’dan büyük olmalıdır.')
          return
        }
        delta = parsed
      } else if (action === 'COUNT_CORRECTION') {
        delta = parsed - selectedProduct.stockQuantity
        if (delta === 0) {
          setFormError('Sayım sonucu mevcut stokla aynı.')
          return
        }
      } else {
        if (parsed <= 0) {
          setFormError('Düşüm miktarı 0’dan büyük olmalıdır.')
          return
        }
        delta = -parsed
      }
    }

    setBusy(true)
    try {
      const res = await staffStockApi.adjust(token, selectedProduct.id, action, delta, note)
      setNote('')
      setSuccessMsg(
        `${selectedProduct.name} güncellendi: Yeni stok ${res.stockQuantity} adet` +
          (res.availabilityStatus === 'CLOSED'
            ? ' (Tükendi olarak kapandı)'
            : selectedProduct.availabilityStatus === 'CLOSED' && res.availabilityStatus === 'ACTIVE'
            ? ' (Satışa açıldı)'
            : ''),
      )
      await loadData()
      await onChanged()
    } catch (cause) {
      setFormError(toUserMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} title="Stok Yönetimi ve Hareketler" size="lg" onClose={() => (!busy ? onClose() : undefined)}>
      {loadError ? <ErrorAlert message={loadError} onRetry={() => void loadData()} /> : null}
      {loading && products.length === 0 ? <LoadingBlock label="Stok verileri yükleniyor…" /> : null}

      <div className="row g-3">
        {/* SOL: Ürün listesi */}
        <div className="col-12 col-md-5">
          <div className="d-flex gap-2 mb-2">
            <input
              type="search"
              className="form-control form-control-sm"
              placeholder="Ürün ara..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button
              type="button"
              className={`btn btn-sm text-nowrap ${onlyAlerts ? 'btn-warning' : 'btn-outline-secondary'}`}
              onClick={() => setOnlyAlerts((v) => !v)}
              title="Yalnız kritik ve tükenen ürünleri göster"
            >
              Kritikler
            </button>
          </div>

          <div className="list-group" style={{ maxHeight: 360, overflowY: 'auto' }}>
            {filteredProducts.map((p) => {
              const lowCount = getLowStockCount(p)
              const active = p.id === selectedProductId
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`list-group-item list-group-item-action d-flex justify-content-between align-items-center ${
                    active ? 'active' : ''
                  }`}
                  onClick={() => {
                    setSelectedProductId(p.id)
                    setFormError(null)
                    setSuccessMsg(null)
                  }}
                >
                  <div className="text-start me-2">
                    <div className="fw-semibold small">{p.name}</div>
                    <div className={`small ${active ? 'text-white-50' : 'text-body-secondary'}`}>
                      {p.categoryName}
                    </div>
                  </div>
                  {!p.trackStock ? (
                    <span className="badge text-bg-secondary">Takip kapalı</span>
                  ) : p.stockQuantity <= 0 ? (
                    <span className="badge text-bg-danger">Tükendi (0)</span>
                  ) : lowCount !== null ? (
                    <span className="badge text-bg-warning text-dark">Son {lowCount}</span>
                  ) : (
                    <span className="badge text-bg-success">{p.stockQuantity}</span>
                  )}
                </button>
              )
            })}
          </div>
        </div>

        {/* SAĞ: Stok işlem formu */}
        <div className="col-12 col-md-7">
          {selectedProduct ? (
            <form onSubmit={handleSubmit} className="border rounded p-3 bg-body-tertiary">
              <div className="d-flex justify-content-between align-items-start mb-2">
                <div>
                  <h4 className="h6 mb-0">{selectedProduct.name}</h4>
                  <div className="small text-body-secondary">
                    {selectedProduct.trackStock
                      ? `Mevcut Stok: ${selectedProduct.stockQuantity} adet · Uyarı limiti: ${selectedProduct.lowStockThreshold}`
                      : 'Bu üründe stok takibi kapalı.'}
                  </div>
                </div>
                {selectedProduct.availabilityStatus === 'CLOSED' ? (
                  <span className="badge text-bg-danger">
                    {selectedProduct.autoClosedByStock ? 'Otomatik Tükendi' : 'Manuel Kapalı'}
                  </span>
                ) : (
                  <span className="badge text-bg-success">Satışta</span>
                )}
              </div>

              {formError ? <div className="alert alert-danger py-2 small">{formError}</div> : null}
              {successMsg ? <div className="alert alert-success py-2 small">{successMsg}</div> : null}

              <div className="mb-2">
                <label className="form-label small fw-semibold" htmlFor="stock-action-select">
                  İşlem Türü
                </label>
                <select
                  id="stock-action-select"
                  className="form-select form-select-sm"
                  value={action}
                  disabled={!selectedProduct.trackStock || busy}
                  onChange={(e) => setAction(e.target.value as AdjustAction)}
                >
                  <option value="RESTOCK">+ Yeni Teslimat / Stok Ekle</option>
                  <option value="COUNT_CORRECTION">Sayım Düzeltmesi (Yeni Adet Gir)</option>
                  <option value="WASTE">− Zayi / Bozulma</option>
                  <option value="TREAT">− İkram</option>
                  <option value="STAFF_CONSUMPTION">− Personel Tüketimi</option>
                  <option value="MANUAL_ZERO">Stoğu Sıfırla (Tükendi Yap)</option>
                </select>
              </div>

              {action !== 'MANUAL_ZERO' ? (
                <div className="mb-2">
                  <label className="form-label small fw-semibold" htmlFor="stock-amount-input">
                    {action === 'COUNT_CORRECTION' ? 'Sayım Sonucu Yeni Stok Adedi' : 'Miktar (Adet)'}
                  </label>
                  <input
                    id="stock-amount-input"
                    type="number"
                    min={action === 'COUNT_CORRECTION' ? 0 : 1}
                    step={1}
                    className="form-control form-control-sm"
                    value={amountText}
                    disabled={!selectedProduct.trackStock || busy}
                    onChange={(e) => setAmountText(e.target.value)}
                  />
                </div>
              ) : null}

              <div className="mb-3">
                <label className="form-label small fw-semibold" htmlFor="stock-note-input">
                  Not / Açıklama (isteğe bağlı)
                </label>
                <input
                  id="stock-note-input"
                  type="text"
                  maxLength={200}
                  className="form-control form-control-sm"
                  placeholder="Örn: Sabah teslimatı, son kullanma tarihi, sayım..."
                  value={note}
                  disabled={!selectedProduct.trackStock || busy}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>

              <button
                type="submit"
                className="btn btn-primary btn-sm w-100"
                disabled={!selectedProduct.trackStock || busy}
              >
                {busy ? 'Kaydediliyor…' : 'Stok Hareketini Kaydet'}
              </button>
            </form>
          ) : null}

          <div className="mt-3">
            <h4 className="h6 mb-2">
              Son Stok Hareketleri {selectedProduct ? `(${selectedProduct.name})` : ''}
            </h4>
            {visibleMovements.length === 0 ? (
              <div className="small text-body-secondary">Henüz stok hareketi kaydı yok.</div>
            ) : (
              <div className="table-responsive" style={{ maxHeight: 190, overflowY: 'auto' }}>
                <table className="table table-sm small align-middle mb-0">
                  <thead>
                    <tr>
                      <th>Ürün</th>
                      <th>İşlem</th>
                      <th className="text-end">Değişim</th>
                      <th>Kalan</th>
                      <th>Personel / Not</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleMovements.map((m) => (
                      <tr key={m.id}>
                        <td>{m.productName}</td>
                        <td>
                          <div>{STOCK_MOVEMENT_LABELS[m.movementType]}</div>
                          <div className="text-body-secondary" style={{ fontSize: '0.72rem' }}>
                            {formatDateTime(m.createdAt)}
                          </div>
                        </td>
                        <td className={`text-end fw-semibold ${m.delta > 0 ? 'text-success' : 'text-danger'}`}>
                          {m.delta > 0 ? `+${m.delta}` : m.delta}
                        </td>
                        <td className="text-tabular">
                          {m.quantityBefore} → <strong>{m.quantityAfter}</strong>
                        </td>
                        <td>
                          <div>{m.staffName ?? 'Online'}</div>
                          {m.note ? (
                            <div className="text-body-secondary" style={{ fontSize: '0.72rem' }}>
                              {m.note}
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}
