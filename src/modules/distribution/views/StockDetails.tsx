import type { DistBalance } from '../types'
import { formatQty } from './shared'

export function StockDetails({ balance }: { balance?: DistBalance }) {
  if (!balance?.stockNotices?.length) return null
  return (
    <span className="block break-words text-[11px] font-semibold text-amber-900">
      {balance.stockNotices.some(item => item.blocked) && (
        <span className="block">Existencia física · {formatQty(balance.quantity, balance.unitType)}</span>
      )}
      {balance.stockNotices.map((item, index) => (
        <span key={index} className="block">
          {item.reason} · {formatQty(item.quantity, balance.unitType)} · Lote {item.lotCode}
        </span>
      ))}
    </span>
  )
}

export function RouteStockRow({ balance }: { balance: DistBalance }) {
  return (
    <div className="min-w-0 rounded-2xl bg-slate-50 px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="break-words text-xs font-bold text-slate-800">{balance.productName}</span>
        <span className="text-xs font-black tabular-nums text-slate-900">
          Disponible · {formatQty(balance.availableQuantity ?? balance.quantity, balance.unitType)}
        </span>
      </div>
      <StockDetails balance={balance} />
    </div>
  )
}
