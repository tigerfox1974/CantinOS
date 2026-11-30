import { useEffect, useMemo, useState } from 'react'
import { staffStockApi } from '../../../lib/api'
import { STOCK_RESTOCK_RULE_LABELS } from '../../../lib/stock'
import type { StaffOrder, StockProductSummary } from '../../../types/domain'

interface RestockDecisionListProps {
  token: string
  order: StaffOrder
  selectedIds: string[]
  onChange: (nextIds: string[]) => void
}

/**
 * İptal veya tam iade sırasında stok takibi açık ürünlerin geri eklenme
 * kuralını gösterir; 'MANAGER_DECIDES' ürünleri için seçim kutusu sunar.
 */
export function RestockDecisionList({
  token,
  order,
  selectedIds,
  onChange,
}: RestockDecisionListProps) {
  const [products, setProducts] = useState<StockProductSummary[]>([])

  useEffect(() => {
    let active = true
    staffStockApi
      .listProducts(token)
      .then((list) => {
        if (active) setProducts(list)
      })
      .catch(() => {
        // sessizce yoksay; backend varsayılan kuralı uygular
      })
    return () => {
      active = false
    }
  }, [token, order.id])

  const uniqueItems = useMemo(() => {
    const map = new Map<string, { productId: string; productName: string; quantity: number }>()
    for (const item of order.items) {
      const existing = map.get(item.productId)
      if (existing) existing.quantity += item.quantity
      else {
        map.set(item.productId, {
          productId: item.productId,
          productName: item.productName,
          quantity: item.quantity,
        })
      }
    }
    return Array.from(map.values())
  }, [order.items])

  const trackedRows = useMemo(() => {
    return uniqueItems
      .map((item) => {
        const prod = products.find((p) => p.id === item.productId)
        if (!prod || !prod.trackStock) return null
        return { ...item, rule: prod.stockRestockRule }
      })
      .filter((row): row is NonNullable<typeof row> => row !== null)
  }, [uniqueItems, products])

  const managerDecidesRows = trackedRows.filter((r) => r.rule === 'MANAGER_DECIDES')
  const autoRuleRows = trackedRows.filter((r) => r.rule !== 'MANAGER_DECIDES')

  if (trackedRows.length === 0) return null

  return (
    <div className="border rounded p-2 mb-3 bg-body-tertiary small">
      <div className="fw-semibold mb-1">📦 Stok Geri Ekleme Kuralları</div>

      {autoRuleRows.length > 0 ? (
        <ul className="list-unstyled mb-2">
          {autoRuleRows.map((row) => (
            <li key={row.productId} className="text-body-secondary">
              • <strong>{row.productName}</strong> ({row.quantity} adet):{' '}
              {STOCK_RESTOCK_RULE_LABELS[row.rule]}
            </li>
          ))}
        </ul>
      ) : null}

      {managerDecidesRows.length > 0 ? (
        <div>
          <div className="fw-semibold text-primary mb-1">
            Yönetici kararı gereken ürünler (stoğa geri eklensin mi?):
          </div>
          {managerDecidesRows.map((row) => {
            const checked = selectedIds.includes(row.productId)
            return (
              <div className="form-check" key={row.productId}>
                <input
                  id={`restock-${order.id}-${row.productId}`}
                  type="checkbox"
                  className="form-check-input"
                  checked={checked}
                  onChange={(event) => {
                    if (event.target.checked) {
                      onChange([...selectedIds, row.productId])
                    } else {
                      onChange(selectedIds.filter((id) => id !== row.productId))
                    }
                  }}
                />
                <label className="form-check-label" htmlFor={`restock-${order.id}-${row.productId}`}>
                  <strong>{row.productName}</strong> ({row.quantity} adet) stoğa geri eklensin
                </label>
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
