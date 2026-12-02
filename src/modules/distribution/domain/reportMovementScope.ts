import type { DistClosure, DistDispatch, DistSale, DistStockMovement } from '../types.ts'

export function movementsForSeller(
  movements: DistStockMovement[],
  sales: Pick<DistSale, 'id' | 'sellerUid'>[],
  closures: Pick<DistClosure, 'dispatchId' | 'distributorUid'>[],
  sellerUid: string,
  openDispatches: Pick<DistDispatch, 'id' | 'distributorUid'>[] = [],
): DistStockMovement[] {
  if (!sellerUid) return movements
  const saleOwners = new Map(sales.map(sale => [sale.id, sale.sellerUid]))
  const dispatchOwners = new Map(closures.map(closure => [closure.dispatchId, closure.distributorUid]))
  for (const dispatch of openDispatches) dispatchOwners.set(dispatch.id, dispatch.distributorUid)
  return movements.filter(movement => {
    const saleId = movement.saleId || (movement.refType === 'sale' || movement.type === 'courtesy' ? movement.refId : undefined)
    const dispatchId = movement.dispatchId || (movement.refType === 'dispatch' ? movement.refId : undefined)
    return ((saleId && saleOwners.get(saleId)) || (dispatchId && dispatchOwners.get(dispatchId))) === sellerUid
  })
}
