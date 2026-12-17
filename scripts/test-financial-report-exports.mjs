import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import ExcelJS from 'exceljs'
import { createServer } from 'vite'

const dom = new JSDOM('<body/>', { url: 'http://localhost' })
Object.assign(globalThis, { window: dom.window, document: dom.window.document })
const downloads = new Map()
dom.window.HTMLAnchorElement.prototype.click = function () {
  downloads.set(this.download, fetch(this.href).then(response => response.arrayBuffer()))
}
const vite = await createServer({ mode: 'emulator', appType: 'custom', server: { middlewareMode: true } })
try {
  const { reportSheets, exportExcel, exportPdf } = await vite.ssrLoadModule('/src/modules/distribution/data/reportExports.ts')
  const day = '2026-11-30'
  const sale = (id, sellerUid) => ({
    id, sellerUid, sellerName: sellerUid, dayKey: day, createdAt: day + 'T12:00:00Z', routeId: 'route-a', cashAmount: 100,
    qrAmount: 0, total: 100, lines: [{ productId: 'p1', productNameSnapshot: 'Producto QA', unitType: 'kg', quantity: 1, subtotal: 100, costTotal: 60 }],
  })
  const expense = (id, amount, patch = {}) => ({
    id, amount, dayKey: day, createdAt: day + 'T12:00:00Z', routeId: 'route-a', registeredByUid: 's1', concept: id, ...patch,
  })
  const data = {
    closures: [], customers: [], sales: [sale('a', 's1'), sale('b', 's2')], claims: [],
    receivables: [], receivableAdjustments: [], products: [], collections: [], warehouses: [],
    transfers: [], routes: [], lots: [], balances: [], operations: [], supportSettings: {},
    movements: [
      { id: 'loss-a', dayKey: day, createdAt: day + 'T12:00:00Z', routeId: 'route-a', type: 'shortage', saleId: 'a', lossCost: 3 },
      { id: 'loss-b', dayKey: day, createdAt: day + 'T12:00:00Z', routeId: 'route-a', type: 'shortage', saleId: 'b', lossCost: 5 },
      { id: 'weight-a', dayKey: day, createdAt: day + 'T12:00:00Z', routeId: 'route-a', type: 'dispatch_merma_sale', saleId: 'a', costOfSales: 7 },
      { id: 'weight-b', dayKey: day, createdAt: day + 'T12:00:00Z', routeId: 'route-a', type: 'dispatch_merma_sale', saleId: 'b', costOfSales: 11 },
    ],
    expenses: [
      expense('contado', 100, { transactionKind: 'supplier_purchase' }),
      expense('crédito', 100, { transactionKind: 'supplier_purchase', paymentMethod: 'credit' }),
      expense('abono', 40, { transactionKind: 'supplier_payment', paymentMethod: 'mixed', cashPaidAmount: 10, transferPaidAmount: 30 }),
      expense('liquidación', 60, { dayKey: '2026-12-01', transactionKind: 'supplier_payment', paymentMethod: 'transfer' }),
      expense('anulado', 500, { voided: true }),
    ],
  }
  const get = (sheets, id) => sheets.find(sheet => sheet.id === id)
  const november = reportSheets(data, [day], 'route-a', 's1')
  const flow = get(november, 'cashFlow')
  assert.deepEqual(flow.rows[4], ['Salidas pagadas', -110, -30, -0, -140])
  assert.equal(flow.rows.at(-1).at(-1), -40)
  assert.equal(flow.meta.disbursements.reduce((sum, row) => sum + row.total, 0), 140)
  assert.equal(get(november, 'summary').rows.find(row => row[0] === 'Costo de producción registrado de lo vendido y reemplazos')[1], 67)
  assert.equal(get(reportSheets(data, [day]), 'summary').rows.find(row => row[0] === 'Costo de producción registrado de lo vendido y reemplazos')[1], 138)
  assert.equal(get(reportSheets(data, ['2026-12-01']), 'cashFlow').meta.netFlow, -60)
  assert.equal(get(reportSheets(data, [day], 'route-other'), 'cashFlow').meta.netFlow, 0)
  const multiExpense = expense('egreso-multiarticulo', 185, {
    paymentMethod: 'cash', cashPaidAmount: 185,
    expenseLines: [
      { description: 'Detergente', quantity: 3, unit: 'unit', unitPrice: 20, total: 60 },
      { description: 'Bolsas', quantity: 5, unit: 'box', unitPrice: 15, total: 75 },
      { description: 'Desinfectante', quantity: 2, unit: 'liter', unitPrice: 25, total: 50 },
    ],
  })
  const expenseSheet = get(reportSheets({ ...data, expenses: [multiExpense] }, [day]), 'expenses')
  assert.equal(expenseSheet.rows.filter(row => row[0] !== 'TOTAL').length, 1, 'un egreso multiartículo sigue siendo una sola operación en el reporte')
  assert.equal(expenseSheet.rows[0][4], 'Detergente: 3 unit; unitario Bs 20; subtotal Bs 60 | Bolsas: 5 box; unitario Bs 15; subtotal Bs 75 | Desinfectante: 2 liter; unitario Bs 25; subtotal Bs 50')
  assert.equal(expenseSheet.rows[0][5], 185)
  assert.equal(expenseSheet.rows.at(-1)[5], 185, 'el total de Bs185 se contabiliza una sola vez')
  await exportExcel([expenseSheet], 'QA', 'multi-expense.xlsx')
  const multiWorkbook = new ExcelJS.Workbook()
  await multiWorkbook.xlsx.load(await downloads.get('multi-expense.xlsx'))
  const multiWorksheet = multiWorkbook.getWorksheet('Gastos')
  const expenseExcelRow = multiWorksheet.getRows(1, multiWorksheet.rowCount).find(row => row.values.includes('egreso-multiarticulo'))
  const expenseExcelTotal = multiWorksheet.getRows(1, multiWorksheet.rowCount).find(row => row.values.includes('TOTAL') && row.values.includes(185))
  assert.ok(expenseExcelRow, 'Excel incluye el registro detallado')
  assert.equal(expenseExcelRow.getCell(6).value, 185)
  assert.equal(expenseExcelRow.getCell(5).value, expenseSheet.rows[0][4])
  assert.ok(expenseExcelTotal, 'Excel conserva un total general de Bs185 una sola vez')
  await exportPdf([expenseSheet], 'QA', 'multi-expense.pdf')
  const multiPdf = Buffer.from(await downloads.get('multi-expense.pdf'))
  assert.equal(multiPdf.subarray(0, 4).toString(), '%PDF')
  assert.ok(multiPdf.length > 1_000, 'el PDF del detalle de egreso se genera con contenido')
  await exportExcel([flow], 'QA', 'integrity.xlsx')
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(await downloads.get('integrity.xlsx'))
  assert.equal(workbook.getWorksheet('Movimiento de efectivo').getCell('E9').value, -140)
  assert.equal(workbook.getWorksheet('Movimiento de efectivo').getCell('E10').value, -40)
  await exportPdf([flow], 'QA', 'integrity.pdf')
  const pdf = Buffer.from(await downloads.get('integrity.pdf'))
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF')
  console.log('PASS: alcance de vendedor, compras, pagos efectivos, detalle y exportaciones')
} finally {
  await vite.close()
  dom.window.close()
}
