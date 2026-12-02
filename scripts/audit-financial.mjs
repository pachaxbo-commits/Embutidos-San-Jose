import { readFile } from 'node:fs/promises'
import { createServer } from 'vite'

const [path, from, to] = process.argv.slice(2)
const validDay = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}
if (!path || !validDay(from) || !validDay(to) || from > to) {
  throw new Error('Uso: npm run audit:financial -- <snapshot.json> <desde YYYY-MM-DD> <hasta YYYY-MM-DD>')
}
const period = (await JSON.parse(await readFile(path, 'utf8'))).find(row => row.from === from && row.to === to)
if (!period) throw new Error('La extracción debe cubrir exactamente el período solicitado.')
const days = []
for (const date = new Date(from); date <= new Date(to); date.setUTCDate(date.getUTCDate() + 1)) {
  days.push(date.toISOString().slice(0, 10))
}
const {
  distExpenses: expenses, distPayables: payables, distSupplierPayments: payments,
  distSales: sales, distCollections: collections, distClaims: claims,
  distStockMovements: movements, distClosures: closures, distReceivables: receivables,
} = period
const cents = value => Math.round(Number(value) * 100)
const purchaseIds = new Set(expenses.map(expense => expense.id))
const obligationIds = new Set(payables.map(payable => payable.id))
const receivableIds = new Set(receivables.map(receivable => receivable.id))
const paymentCents = new Map()
for (const payment of payments.filter(row => !row.voided)) {
  paymentCents.set(payment.payableId, (paymentCents.get(payment.payableId) ?? 0) + cents(payment.amount))
}
const closed = closures.filter(row => row.status === 'closed')
const issues = {
  payableArithmetic: payables.filter(row => row.status !== 'voided' && cents(row.totalAmount) - cents(row.paidAmount) !== cents(row.balance)).map(row => row.id),
  payablesForCrossPeriodReview: payables.filter(row => row.status !== 'voided' && (!purchaseIds.has(row.purchaseExpenseId) || cents(row.paidAmount) !== (paymentCents.get(row.id) ?? 0))).map(row => row.id),
  paymentsWithObligationOutsideSnapshot: payments.filter(row => !row.voided && !obligationIds.has(row.payableId)).map(row => row.id),
  collectionsForCrossPeriodReview: collections.filter(row => !row.pendingConfirmation && (!row.receivableId || !receivableIds.has(row.receivableId))).map(row => row.id),
  closureArithmeticMismatch: closed.filter(row => row.physicalCashDeclared != null &&
    cents(row.physicalCashDeclared) - cents(row.expectedCash) !== cents(row.cashDifference)).map(row => row.id),
  collectionSplitMismatch: collections.filter(row => !row.pendingConfirmation &&
    cents(row.cashAmount ?? (row.method === 'cash' ? row.amount : 0)) +
    cents(row.qrAmount ?? (row.method === 'qr' ? row.amount : 0)) !== cents(row.amount)).map(row => row.id),
  closuresWithDeclaredDifference: closed.filter(row => row.physicalCashDeclared != null && cents(row.cashDifference) !== 0).map(row => row.id),
  repeatedOperationIds: {},
}
for (const [name, rows] of Object.entries({ sales, collections, expenses })) {
  const byOperation = Map.groupBy(rows.filter(row => row.operationId && !row.voided && !row.voidedAt), row => row.operationId)
  issues.repeatedOperationIds[name] = [...byOperation.values()].filter(group => group.length > 1).map(group => group.map(row => row.id))
}
const vite = await createServer({ mode: 'emulator', appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } })
try {
  const { computeOperatingResult } = await vite.ssrLoadModule('/src/modules/distribution/domain/operatingResult.ts')
  const { reportSheets } = await vite.ssrLoadModule('/src/modules/distribution/data/reportExports.ts')
  const data = {
    expenses, sales, collections, claims, movements, closures, receivables, receivableAdjustments: [],
    customers: [], products: [], routes: [], warehouses: [], transfers: [], lots: [], balances: [], operations: [], supportSettings: {},
  }
  const result = computeOperatingResult(sales, claims, expenses, movements, days)
  const report = reportSheets(data, days)
  const cashFlow = report.find(sheet => sheet.id === 'cashFlow')
  const paid = cashFlow.meta.disbursements
  const groupPaid = key => [...Map.groupBy(paid, key)].map(([group, rows]) => ({
    group, total: rows.reduce((sum, row) => sum + cents(row.total), 0) / 100,
  }))
  console.log(JSON.stringify({
    period: { from, to, timeZone: 'America/La_Paz' },
    counts: { sales: sales.length, collections: collections.length, expenses: expenses.length, payments: payments.length, payables: payables.length, closed: closed.length, movements: movements.length },
    result: {
      netSales: result.netSales, costOfSales: result.costOfSales, grossMargin: result.grossMargin,
      operatingExpenses: result.expenseTotals, losses: result.losses, courtesyCost: result.courtesyCost, operatingResult: result.operatingResult,
    },
    cashFlow: cashFlow.rows, byRoute: groupPaid(row => row.expense.routeId), byResponsible: groupPaid(row => row.expense.registeredByUid),
    bySupplier: groupPaid(row => row.expense.supplierId || 'sin proveedor'),
    byDay: groupPaid(row => row.expense.dayKey),
    missingHistoricalCosts: result.report.allLineDetails.filter(line => line.costBs === null).map(({ saleId, productId, quantity, dayKey }) => ({ saleId, productId, quantity, dayKey })),
    issues,
  }, null, 2))
} finally {
  await vite.close()
}
