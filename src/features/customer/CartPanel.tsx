import type { ReactNode } from 'react'
import { formatMoney } from '../../lib/format'
import { getAvailableStockLimit, getLowStockCount } from '../../lib/stock'
import {
  cartTotal,
  MAX_LINE_NOTE,
  MAX_LINE_QUANTITY,
  type CartLine,
} from './cart'

interface CartPanelProps {
  lines: CartLine[]
  onQuantityChange: (productId: string, quantity: number) => void
  onNoteChange: (productId: string, note: string) => void
  onRemove: (productId: string) => void
  children?: ReactNode
}

export function CartPanel({
  lines,
  onQuantityChange,
  onNoteChange,
  onRemove,
  children,
}: CartPanelProps) {
  const total = cartTotal(lines)

  return (
    <div className="cart-panel-content" aria-label="Sepet ve sipariş bilgileri">
      {lines.length === 0 ? (
        <div className="empty-cart-message text-center py-4">
          <div style={{ fontSize: '2.5rem', marginBottom: '8px' }} aria-hidden="true">🛒</div>
          <p className="text-body-secondary mb-0">
            Sepetiniz boş. Menüden ürün ekleyerek siparişinizi oluşturabilirsiniz.
          </p>
        </div>
      ) : (
        <div className="cart-items-list">
          {lines.map((line) => {
            const unavailable = line.availabilityStatus !== 'ACTIVE'
            const unavailableText =
              line.availabilityStatus === 'CLOSED'
                ? 'Bu ürün şu anda tükendi veya satışta değil.'
                : 'Bu ürün artık menüde değil.'
            const maxAllowed = getAvailableStockLimit(line, MAX_LINE_QUANTITY)
            const lowStockCount = getLowStockCount(line)
            const exceedsStock =
              !unavailable &&
              Boolean(line.trackStock) &&
              typeof line.stockQuantity === 'number' &&
              line.quantity > line.stockQuantity

            return (
              <div className="cart-line" key={line.productId}>
                <div>
                  <div className="fw-semibold d-flex flex-wrap align-items-center gap-2">
                    <span>{line.name}</span>
                    {lowStockCount !== null ? (
                      <span className="badge text-bg-warning text-dark">Son {lowStockCount} adet</span>
                    ) : null}
                  </div>
                  <div className="small text-body-secondary">
                    {formatMoney(line.unitPrice)} × {line.quantity}
                  </div>
                  {unavailable ? (
                    <div className="small text-danger">
                      {unavailableText} Siparişi tamamlamak için sepetten kaldırın.
                    </div>
                  ) : exceedsStock ? (
                    <div className="small text-danger">
                      Stokta yalnızca {line.stockQuantity} adet kaldı. Lütfen adedi düşürün.
                    </div>
                  ) : null}
                </div>

                <div className="text-end">
                  <div className="fw-semibold text-tabular">{formatMoney(line.unitPrice * line.quantity)}</div>
                  <button
                    type="button"
                    className="btn btn-link btn-sm text-danger p-0"
                    onClick={() => onRemove(line.productId)}
                  >
                    Kaldır
                  </button>
                </div>

                <div className="d-flex flex-wrap align-items-center gap-2" style={{ gridColumn: '1 / -1' }}>
                  {line.quickModifiers && line.quickModifiers.length > 0 ? (
                    <div className="d-flex flex-wrap gap-1 w-100">
                      {line.quickModifiers.map((mod) => {
                        const isSelected = line.lineNote.includes(mod)
                        return (
                          <button
                            key={mod}
                            type="button"
                            className={`badge border text-decoration-none btn-mod-chip ${
                              isSelected ? 'bg-primary text-white border-primary' : 'bg-white text-secondary'
                            }`}
                            onClick={() => {
                              let nextNote = line.lineNote.trim()
                              if (isSelected) {
                                nextNote = nextNote
                                  .replace(mod, '')
                                  .replace(/\s*,\s*,/g, ',')
                                  .replace(/^,\s*/, '')
                                  .replace(/,\s*$/, '')
                                  .trim()
                              } else {
                                nextNote = nextNote ? `${nextNote}, ${mod}` : mod
                              }
                              onNoteChange(line.productId, nextNote)
                            }}
                          >
                            {mod}
                          </button>
                        )
                      })}
                    </div>
                  ) : null}

                  <div className="qty-control" role="group" aria-label={`${line.name} adedi`}>
                    <button
                      type="button"
                      onClick={() => onQuantityChange(line.productId, line.quantity - 1)}
                      disabled={line.quantity <= 1}
                      aria-label={`${line.name} adedini azalt`}
                    >
                      −
                    </button>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={maxAllowed > 0 ? maxAllowed : MAX_LINE_QUANTITY}
                      value={line.quantity}
                      aria-label={`${line.name} adedi`}
                      onChange={(event) => {
                        if (event.target.value === '') {
                          onQuantityChange(line.productId, 1)
                          return
                        }
                        const next = Number(event.target.value)
                        if (Number.isFinite(next)) onQuantityChange(line.productId, next)
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => onQuantityChange(line.productId, line.quantity + 1)}
                      disabled={line.quantity >= maxAllowed}
                      aria-label={`${line.name} adedini artır`}
                    >
                      +
                    </button>
                  </div>

                  <input
                    type="text"
                    className="form-control form-control-sm flex-grow-1"
                    style={{ minWidth: 140 }}
                    placeholder="Ürün notu (isteğe bağlı)"
                    maxLength={MAX_LINE_NOTE}
                    value={line.lineNote}
                    aria-label={`${line.name} için ürün notu`}
                    onChange={(event) => onNoteChange(line.productId, event.target.value)}
                  />
                </div>

                <div className="small text-body-secondary" style={{ gridColumn: '1 / -1' }}>
                  {line.lineNote.length}/{MAX_LINE_NOTE}
                </div>
              </div>
            )
          })}
        </div>
      )}

      <div className="total-row mt-3">
        <span>Toplam</span>
        <span className="amount text-tabular">{formatMoney(total)}</span>
      </div>

      {children ? <div className="mt-3">{children}</div> : null}
    </div>
  )
}
