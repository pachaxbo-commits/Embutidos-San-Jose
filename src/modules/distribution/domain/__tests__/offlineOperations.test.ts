import { provisionalReceiptNotice, shouldReturnProvisional } from '../offlineOperationPolicy.ts'
import { pendingCollectionsFromOperations, pendingExpensesFromOperations, pendingSalesFromOperations, projectBalances, projectReceivables } from '../offlineProjections.ts'
import type { PendingOperation } from '../../data/operationQueue.ts'
import type { DistBalance, DistExpense, DistLot, DistReceivable, DistSale } from '../../types.ts'

let passed = 0
const check = (condition: boolean, label: string) => { if (!condition) throw new Error(label); passed += 1; console.log(`PASS: ${label}`) }

check(shouldReturnProvisional('queued', true, true), 'false-online: una escritura local queued devuelve el provisional sin esperar servidor')
check(shouldReturnProvisional(undefined, true, true), 'Firestore puede confirmar la escritura local antes de conocer el estado remoto')
check(!shouldReturnProvisional('confirmed', true, true), 'la confirmación definitiva prevalece sobre la escritura local')
check(!shouldReturnProvisional('rejected', true, true), 'una operación rechazada nunca se presenta como venta provisional exitosa')
check(!shouldReturnProvisional('queued', true, false), 'operaciones sin resultado provisional no se autorizan offline')
check(provisionalReceiptNotice(true).includes('PENDIENTE DE SINCRONIZACIÓN') && provisionalReceiptNotice(true, true).includes('PENDIENTE DE SINCRONIZACION'), 'los tickets compartido e impreso identifican que la venta es provisional')

const op = (id: string, type: string, status: PendingOperation['status'], payload: Record<string, unknown>): PendingOperation => ({ id, type, status, payload, createdBy: 'vendedor', createdAt: '2026-10-10T12:00:00.000Z' })
const sale = (id: string, quantity: number): DistSale => ({ id, operationId: id, lines: [{ productId: 'p1', quantity }], sourceLocation: 'route', routeId: 'hugo' } as unknown as DistSale)
const queuedSales = [op('s4', 'sale', 'queued', sale('s4', 4) as unknown as Record<string, unknown>), op('s6', 'sale', 'queued', sale('s6', 6) as unknown as Record<string, unknown>)]
const projectedSales = pendingSalesFromOperations(queuedSales, [])
check(projectedSales.length === 2 && projectedSales.every(s => s.pendingConfirmation), 'dos ventas queued se muestran localmente como pendientes')
check(pendingSalesFromOperations([op('s4', 'sale', 'queued', {})], [sale('s4', 4)]).length === 0, 'la misma venta confirmada no se duplica en la proyección')
check(pendingSalesFromOperations([op('sr', 'sale', 'rejected', {})], []).length === 0, 'una venta rechazada sale de la proyección para revertir stock fantasma')

const balances: DistBalance[] = [
  { id: 'route__hugo__p1', productId: 'p1', locationKind: 'route', routeId: 'hugo', quantity: 10, availableQuantity: 10 } as DistBalance,
  { id: 'route__otra__p1', productId: 'p1', locationKind: 'route', routeId: 'otra', quantity: 5, availableQuantity: 5 } as DistBalance,
  { id: 'central__p1', productId: 'p1', locationKind: 'central', quantity: 20, availableQuantity: 20 } as DistBalance,
]
const projectedBalances = projectBalances(balances, projectedSales, [] as DistLot[], '2026-10-10')
check(projectedBalances[0].quantity === 0 && projectedBalances[0].availableQuantity === 0, 'dos ventas offline de 4 + 6 dejan 0 kg disponibles en la ruta')
check(projectedBalances[1].quantity === 5 && projectedBalances[2].quantity === 20, 'la venta pendiente solo descuenta la ubicación origen')

const receivable = { id: 'r1', balance: 100, customerId: 'c1' } as DistReceivable
const collectionPayload = { receivable, amount: 60, method: 'cash', routeId: 'hugo', collectedByName: 'Vendedor' }
const pendingCollections = pendingCollectionsFromOperations([op('c60', 'collection', 'queued', collectionPayload), op('c40', 'collection', 'queued', { ...collectionPayload, amount: 40 })], [])
check(projectReceivables([receivable], pendingCollections)[0].balance === 0, 'cobros offline acumulados reducen cartera provisional hasta cero sin duplicar')
check(pendingCollectionsFromOperations([op('cr', 'collection', 'rejected', collectionPayload)], []).length === 0, 'cobro rechazado deja de descontar la cartera y revierte su proyección')

const debtA = { id: 'debt-a', balance: 30, customerId: 'c1' } as DistReceivable
const debtB = { id: 'debt-b', balance: 100, customerId: 'c1' } as DistReceivable
const fifoQueued = pendingCollectionsFromOperations([op('fifo50', 'collection', 'queued', {
  customerId: 'c1', amount: 50, routeId: 'hugo',
  provisionalSnapshot: { receivableId: 'debt-a', allocations: [{ receivableId: 'debt-a', amount: 30 }, { receivableId: 'debt-b', amount: 20 }], portfolioBalanceBefore: 130, portfolioBalanceAfter: 80 },
})], [])
const projectedFifoDebts = projectReceivables([debtA, debtB], fifoQueued)
check(projectedFifoDebts[0].balance === 0 && projectedFifoDebts[1].balance === 80, 'cobro offline FIFO descuenta cada deuda según sus allocations')
check(projectedFifoDebts.reduce((sum, debt) => sum + debt.balance, 0) === 80, 'la cartera provisional multi-deuda conserva el saldo agregado correcto')

const queuedExpense = op('e1', 'expense', 'queued', { amount: 12, concept: 'prueba' })
check(pendingExpensesFromOperations([queuedExpense], [] as DistExpense[])[0].pendingConfirmation === true, 'gasto queued aparece como pendiente local')
check(pendingExpensesFromOperations([op('er', 'expense', 'rejected', { amount: 12 })], [] as DistExpense[]).length === 0, 'gasto rechazado desaparece de la proyección local')

const load = { productId: 'ham', routeId: 'r', locationKind: 'route', quantity: 2, unitType: 'package' } as DistBalance
const batches = ['2026-12-27', '2027-01-07'].map((expiresOn, i) => ({
  productId: 'ham', expiresOn, lotCode: String(i), quantities: { route__r: 1, route__other: 8 },
} as unknown as DistLot))
const onDay = (day: string) => projectBalances([load], [], batches, day)[0]
const first = onDay('2026-12-27')
check(first.availableQuantity === 2 && first.stockNotices?.[0].blocked === false, 'el día de vencimiento avisa sin bloquear')
const next = onDay('2026-12-28')
check(next.quantity === 2 && next.availableQuantity === 1 && next.stockNotices?.[0].reason === 'Vencido el 27/12/2026' && next.stockNotices[0].quantity === 1, 'ruta abierta conserva dos físicos y explica un vencido de la misma ruta')
check(onDay('2027-01-08').availableQuantity === 0 && onDay('2027-01-08').stockNotices?.length === 2, 'carga totalmente vencida conserva ambos motivos')
const isolated = projectBalances([load], [], [{ ...batches[0], quarantined: true }, { ...batches[1], productId: 'other', quarantined: true }], '2026-12-28')[0]
check(isolated.availableQuantity === 1 && isolated.stockNotices?.length === 1, 'no duplica bloqueos ni mezcla productos')

console.log(`OK: ${passed} pruebas offline`)
