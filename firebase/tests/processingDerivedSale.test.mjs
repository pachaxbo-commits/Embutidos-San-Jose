// Fase 3D.2A: commercial consumption of derived sachets, isolated to Firebase Emulator.
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing'
import { doc, setDoc } from 'firebase/firestore'
import { computeProductProfitReport } from '../../src/modules/distribution/domain/productProfit.ts'
import { computeOperatingResult } from '../../src/modules/distribution/domain/operatingResult.ts'

const req = createRequire(new URL('../../functions/package.json', import.meta.url))
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085'
delete process.env.FUNCTIONS_EMULATOR
delete process.env.SANJOSE_DERIVED_SALES_EMULATOR_TEST
const { initializeApp } = req('firebase-admin/app')
const { getFirestore } = req('firebase-admin/firestore')
const { processCommand } = req('./operations.cjs')
const projectId = 'demo-pachax-audit'
const app = initializeApp({ projectId }, 'qa-derived-sale')
const db = getFirestore(app)
const root = db.doc('restaurants/sanjose')
const env = await initializeTestEnvironment({ projectId, firestore: { host: '127.0.0.1', port: 8085, rules: fs.readFileSync('firebase/firestore.rules', 'utf8') } })
const prefix = `ds${Date.now().toString(36)}`
const ids = { admin: `${prefix}-admin`, seller: `${prefix}-seller`, warehouse: `${prefix}-warehouse`, route: `${prefix}-route`, product: `${prefix}-sachet`, source: `${prefix}-source`, normal: `${prefix}-normal`, customer: `${prefix}-customer` }
let checks = 0
const pass = (condition, message) => { assert.ok(condition, message); checks++; console.log(`PASS ${message}`) }
const authDb = uid => env.authenticatedContext(uid).firestore()
const read = async (collection, id) => (await root.collection(collection).doc(id).get()).data()
const command = async (actor, type, payload, operationId, expected = 'confirmed') => {
  const ref = root.collection('distOperations').doc(operationId)
  await setDoc(doc(authDb(actor), 'restaurants', 'sanjose', 'distOperations', operationId), { id: operationId, restaurantId: 'sanjose', createdBy: actor, createdAt: new Date().toISOString(), type, payload, status: 'queued' })
  await processCommand(db, ref)
  const value = (await ref.get()).data()
  if (expected) assert.equal(value.status, expected, `${type}: ${value.error || 'estado inesperado'}`)
  return { ...value, operationId }
}
const seedProduct = (id, unitType, productionCost, extra = {}) => root.collection('distProducts').doc(id).set({ id, restaurantId: 'sanjose', name: `QA ${id}`, unitType, active: true, productionCost, referencePrice: 10, ...extra })
const seedPackageLot = async ({ productId, lotId, location = 'central', quantity, weightG, costCents, batchId, expiresOn = '2027-01-10', quarantined = false, omitLedger = false, unavailable = null }) => {
  const loc = location
  const processingByLocation = omitLedger ? undefined : { [loc]: { segments: [{ segmentId: `${batchId}:${lotId}`, batchId, destinationId: `dest-${lotId}`, sourceMovementId: `output-${lotId}`, weightBasis: 'documented_average', remainingQuantity: quantity, remainingWeightG: weightG, remainingCostCents: costCents }] } }
  const lot = { id: lotId, restaurantId: 'sanjose', productId, productName: `QA ${productId}`, unitType: 'package', lotCode: `LOT-${lotId}`, manufacturedOn: '2026-10-10', expiresOn, productionCost: costCents == null ? null : costCents / 100 / quantity, quarantined, quantities: { [loc]: quantity }, processingCommercialBlocked: true, processingBatchId: batchId, processingDestinationId: `dest-${lotId}`, processingDestinationKind: 'finished', processingPhysicalWeightGRemaining: weightG, processingCostCentsRemaining: costCents, processingSourceAllocationBasis: 'batch_blend_accounting_allocation', ...(processingByLocation ? { processingByLocation } : {}), ...(unavailable ? { processingUnavailable: { [loc]: unavailable } } : {}) }
  await root.collection('distLots').doc(lotId).set(lot)
  const balanceId = `${loc}__${productId}`
  const balanceRef = root.collection('distBalances').doc(balanceId)
  const current = await balanceRef.get()
  await balanceRef.set({ id: balanceId, restaurantId: 'sanjose', locationKind: loc === 'central' ? 'central' : 'route', routeId: loc.startsWith('route__') ? loc.slice(7) : '', warehouseId: 'central', productId, unitType: 'package', quantity: Number(current.data()?.quantity || 0) + quantity })
  await root.collection('distProcessingBatches').doc(batchId).set({ id: batchId, restaurantId: 'sanjose', status: 'confirmed', result: { derivedLots: [{ lotId, productId, commercialQuantity: quantity, netWeightG: weightG, costCents }] } })
  await root.collection('distStockMovements').doc(`output-${lotId}`).set({ id: `output-${lotId}`, restaurantId: 'sanjose', productId, type: 'processing_output', fromLocation: '', toLocation: loc, quantity, physicalWeightG: weightG, costCents, batchId, lotId })
}
const salePayload = ({ role, routeId = ids.route, dispatchId = '', lines, cashAmount, qrAmount = 0, creditAmount = 0, customerId = '' }) => ({ sourceLocation: role === 'distributor' ? 'route' : 'centralWarehouse', routeId: role === 'distributor' ? routeId : 'administracion', routeName: role === 'distributor' ? 'QA Ruta' : 'Administración', dispatchId, lines, cashAmount, qrAmount, creditAmount, paymentKind: creditAmount ? 'credit' : qrAmount ? 'qr' : 'cash', ...(customerId ? { customerId } : {}), allowProcessedSale: true })

try {
  await root.collection('members').doc(ids.admin).set({ role: 'admin', active: true, displayName: 'QA Admin' })
  await root.collection('members').doc(ids.seller).set({ role: 'distributor', active: true, routeId: ids.route, displayName: 'QA Seller' })
  await root.collection('members').doc(ids.warehouse).set({ role: 'warehouse', active: true, warehouseId: 'central', displayName: 'QA Warehouse' })
  await root.collection('distRoutes').doc(ids.route).set({ id: ids.route, restaurantId: 'sanjose', active: true, name: 'QA Ruta' })
  await seedProduct(ids.product, 'package', 999)
  await seedProduct(ids.source, 'kg', 5)
  await seedProduct(ids.normal, 'package', 2)
  const adminProduct = `${prefix}-admin-sachet`
  await seedProduct(adminProduct, 'package', 999)
  await root.collection('distCustomers').doc(ids.customer).set({ id: ids.customer, restaurantId: 'sanjose', active: true, name: 'QA Cliente', identityNumber: '1234567' })
  const centralLot = `${prefix}-central-lot`
  await seedPackageLot({ productId: ids.product, lotId: centralLot, quantity: 36, weightG: 9000, costCents: 4500, batchId: `${prefix}-batch-36` })
  const dispatchId = `${prefix}-dispatch`
  // Seed an already mobilized route only through the trusted Emulator gate;
  // subsequent negative cases prove the gate cannot be requested by payload.
  process.env.FUNCTIONS_EMULATOR = 'true'
  process.env.SANJOSE_DERIVED_SALES_EMULATOR_TEST = 'true'
  const dispatchOp = await command(ids.admin, 'dispatch', { warehouseId: 'central', routeId: ids.route, routeName: 'QA Ruta', distributorUid: ids.seller, distributorName: 'QA Seller', lines: [{ productId: ids.product, productName: 'QA sachets', unitType: 'package', quantity: 10, normalQuantity: 10, dispatchMerma: 0, allocationsRequested: [{ lotId: centralLot, quantity: 10 }] }] }, dispatchId)
  assert.equal(dispatchOp.status, 'confirmed')
  delete process.env.SANJOSE_DERIVED_SALES_EMULATOR_TEST
  const dispatchMovement = (await root.collection('distStockMovements').where('refId', '==', dispatchOp.operationId).get()).docs.map(row => row.data()).find(row => row.type === 'dispatch')
  pass(dispatchMovement.processingAllocations[0].physicalWeightG === 2500 && dispatchMovement.processingAllocations[0].costCents === 1250, 'fixture: despacho real asigna 10 paquetes, 2.500 g y 1.250 centavos a la ruta')

  const productionBlocked = await command(ids.seller, 'sale', salePayload({ role: 'distributor', routeId: ids.route, dispatchId, lines: [{ productId: ids.product, quantity: 1, actualUnitPrice: 10 }], cashAmount: 10 }), `${prefix}-prod-gate`, 'rejected')
  pass(productionBlocked.error.includes('bloqueado') && (await read('distLots', centralLot)).quantities[`route__${ids.route}`] === 10, 'venta derivada continúa bloqueada si el servidor no tiene la marca de Functions Emulator, aunque el payload solicite activarla')
  await root.collection('distWarehouses').doc(`${prefix}-warehouse`).set({ id: `${prefix}-warehouse`, restaurantId: 'sanjose', active: true, name: 'QA almacén destino' })
  const transferDestination = `warehouse__${prefix}-warehouse`
  const transferLotBefore = await read('distLots', centralLot)
  const transferCentralBefore = await read('distBalances', `central__${ids.product}`)
  const transferDestinationBefore = await read('distBalances', `${transferDestination}__${ids.product}`)
  const transferMovementsBefore = (await root.collection('distStockMovements').where('productId', '==', ids.product).get()).size
  const noFlagTransfer = await command(ids.admin, 'transfer', { from: 'central', to: `${prefix}-warehouse`, line: { productId: ids.product, quantity: 1 } }, `${prefix}-prod-transfer-gate`, 'rejected')
  const transferLotAfter = await read('distLots', centralLot)
  const transferCentralAfter = await read('distBalances', `central__${ids.product}`)
  const transferDestinationAfter = await read('distBalances', `${transferDestination}__${ids.product}`)
  const transferMovementsAfter = (await root.collection('distStockMovements').where('productId', '==', ids.product).get()).size
  pass(Boolean(noFlagTransfer.error) && JSON.stringify(transferLotAfter) === JSON.stringify(transferLotBefore) && JSON.stringify(transferCentralAfter) === JSON.stringify(transferCentralBefore) && JSON.stringify(transferDestinationAfter) === JSON.stringify(transferDestinationBefore) && transferMovementsAfter === transferMovementsBefore, 'traslado derivado sin autorización se rechaza sin cambiar lote, gramos, centavos, saldos de origen/destino ni Kardex')
  const noFlagAddition = await command(ids.admin, 'addition', { dispatch: { id: dispatchId }, lines: [{ productId: ids.product, quantity: 1, normalQuantity: 1, dispatchMerma: 0, allocationsRequested: [{ lotId: centralLot, quantity: 1 }] }] }, `${prefix}-prod-addition-gate`, 'rejected')
  pass(Boolean(noFlagAddition.error) && (await read('distLots', centralLot)).quantities.central === 26, 'aumento derivado se rechaza sin flag confiable y no toma otro lote')

  process.env.FUNCTIONS_EMULATOR = 'true'
  process.env.SANJOSE_DERIVED_SALES_EMULATOR_TEST = 'true'
  const routeSale = await command(ids.seller, 'sale', salePayload({ role: 'distributor', routeId: ids.route, dispatchId, lines: [{ productId: ids.product, quantity: 7, actualUnitPrice: 10 }], cashAmount: 70 }), `${prefix}-sale-seven`)
  const sale = await read('distSales', routeSale.operationId)
  const saleMovement = (await root.collection('distStockMovements').where('refId', '==', routeSale.operationId).get()).docs.map(row => row.data()).find(row => row.type === 'sale')
  let lot = await read('distLots', centralLot)
  const routeLoc = `route__${ids.route}`
  pass(sale.lines[0].quantity === 7 && sale.lines[0].allocations.reduce((sum, row) => sum + row.processingAllocation.physicalWeightG, 0) === 1750, 'venta de 7 paquetes registra exactamente 1.750 g asignados')
  pass(sale.lines[0].costCents === 875 && sale.lines[0].costTotal === 8.75 && sale.lines[0].allocations.reduce((sum, row) => sum + row.processingAllocation.costCents, 0) === 875, 'venta conserva costo exacto Bs 8,75 en centavos y en asignaciones')
  pass(sale.lines[0].allocations.every(row => row.processingAllocation.batchId === `${prefix}-batch-36` && row.processingAllocation.saleId === sale.id && row.processingAllocation.saleMovementId === saleMovement.id && row.processingAllocation.location === routeLoc), 'venta enlaza lote, batch, segmento, ubicación y movimiento de salida')
  pass(saleMovement.quantity === 7 && saleMovement.processingCostCents === 875 && saleMovement.costCents === 875 && saleMovement.physicalWeightG === 1750 && saleMovement.processingAllocations[0].saleMovementId === saleMovement.id, 'Kardex registra una sola salida física con peso y costo exactos')
  pass(lot.quantities.central === 26 && lot.quantities[routeLoc] === 3 && lot.processingByLocation.central.segments[0].remainingWeightG === 6500 && lot.processingByLocation[routeLoc].segments[0].remainingWeightG === 750 && lot.processingByLocation.central.segments[0].remainingCostCents === 3250 && lot.processingByLocation[routeLoc].segments[0].remainingCostCents === 375, 'inventario posterior: 3 paquetes/750 g/Bs 3,75 en ruta y 26 paquetes/6.500 g/Bs 32,50 en central')
  pass((await read('distBalances', `central__${ids.product}`)).quantity === 26 && (await read('distBalances', `${routeLoc}__${ids.product}`)).quantity === 3, 'balances centrales y de ruta concilian con las cantidades comerciales')

  const profit = computeProductProfitReport([sale])
  const opResult = computeOperatingResult([sale], [], [], [saleMovement], [sale.dayKey])
  pass(profit.totals.costBs === 8.75 && profit.totals.salesBs === 70 && profit.totals.profitBs === 61.25, 'rentabilidad reconoce una sola vez el costo histórico exacto de Bs 8,75')
  pass(opResult.costOfSales === 8.75 && opResult.operatingResult === 61.25, 'Resultado del negocio incluye el costo vendido una vez, sin tratar despacho como gasto')

  const receive = await command(ids.warehouse, 'closure', { mode: 'warehouse', closure: { dispatchId, warehouseResponsibleName: 'QA Almacén', products: [{ productId: ids.product, actualReturn: 3, returnWaste: 0 }] } }, `${prefix}-warehouse-return`)
  let receivedLot = await read('distLots', centralLot)
  pass(receive.status === 'confirmed' && receivedLot.quantities[routeLoc] === 0 && receivedLot.quantities.central === 29 && receivedLot.processingByLocation.central.segments[0].remainingWeightG === 7250 && receivedLot.processingByLocation.central.segments[0].remainingCostCents === 3625, 'recepción de 3 sachets devuelve exactamente 750 g/Bs 3,75; central queda con 29, 7.250 g y Bs 36,25')
  const receiveMovement = (await root.collection('distStockMovements').where('refId', '==', receive.operationId).get()).docs.map(row => row.data()).find(row => row.type === 'return')
  pass(receiveMovement.processingAllocations[0].physicalWeightG === 750 && receiveMovement.processingAllocations[0].costCents === 375 && receiveMovement.dispatchId === dispatchId, 'movimiento de recepción enlaza despacho, segmento y costo/peso exactos')
  const routeClose = await command(ids.admin, 'closure', { mode: 'final', closure: { dispatchId, physicalCashDeclared: 70 } }, `${prefix}-route-close`)
  pass(routeClose.status === 'confirmed' && (await read('distDispatches', dispatchId)).status === 'closed', 'cierre monetario finaliza después de la recepción física confirmada')
  const reopened = await command(ids.admin, 'reopen', { closureId: `closure_${dispatchId}`, reason: 'QA validar reversión trazable de retorno de sachets' }, `${prefix}-route-reopen`)
  receivedLot = await read('distLots', centralLot)
  pass(reopened.status === 'confirmed' && (await read('distDispatches', dispatchId)).status === 'open' && receivedLot.quantities.central === 26 && receivedLot.quantities[routeLoc] === 3 && receivedLot.processingByLocation.central.segments[0].remainingWeightG === 6500 && receivedLot.processingByLocation[routeLoc].segments[0].remainingCostCents === 375, 'reapertura revierte solo el retorno exacto: central 26 paquetes y ruta 3/750 g/Bs 3,75')
  const dispatchCorrection = await command(ids.admin, 'correctDispatch', { dispatchId, reason: 'QA corrección de una unidad de carga', changes: [{ targetType: 'initial', productId: ids.product, newQuantity: 9, newDispatchMerma: 0 }] }, `${prefix}-derived-dispatch-correction`)
  const correctionMovement = (await root.collection('distStockMovements').where('refId', '==', dispatchCorrection.operationId).get()).docs.map(row => row.data()).find(row => row.type === 'dispatch_correction')
  receivedLot = await read('distLots', centralLot)
  pass(dispatchCorrection.status === 'confirmed' && correctionMovement.processingAllocations[0].physicalWeightG === 250 && correctionMovement.processingAllocations[0].costCents === 125 && receivedLot.quantities.central === 27 && receivedLot.quantities[routeLoc] === 2 && receivedLot.processingByLocation.central.segments[0].remainingWeightG === 6750, 'corrección de despacho devuelve un paquete, 250 g y Bs 1,25 a la asignación original')
  const damageAttempt = await command(ids.warehouse, 'closure', { mode: 'warehouse', closure: { dispatchId, warehouseResponsibleName: 'QA Almacén', products: [{ productId: ids.product, actualReturn: 1, returnWaste: 1, returnWasteReason: 'Envase dañado' }] } }, `${prefix}-derived-damage`, 'rejected')
  pass(damageAttempt.error.includes('no usan la merma por kg') && (await read('distLots', centralLot)).quantities[routeLoc] === 2 && !(await read('distClosures', `closure_${dispatchId}`))?.warehouseClosedBy, 'retorno dañado de sachets se rechaza para clasificación especializada, sin escrituras parciales')
  const partialReceive = await command(ids.warehouse, 'closure', { mode: 'warehouse', closure: { dispatchId, warehouseResponsibleName: 'QA Almacén', products: [{ productId: ids.product, actualReturn: 1, returnWaste: 0 }] } }, `${prefix}-partial-warehouse-return`)
  const shortageMovement = (await root.collection('distStockMovements').where('refId', '==', partialReceive.operationId).get()).docs.map(row => row.data()).find(row => row.type === 'shortage')
  receivedLot = await read('distLots', centralLot)
  pass(shortageMovement?.quantity === 1 && shortageMovement.lossCostCents === 125 && shortageMovement.lossCost === 1.25 && shortageMovement.processingAllocations[0].physicalWeightG === 250 && receivedLot.quantities.central === 28 && receivedLot.quantities[routeLoc] === 0 && receivedLot.processingByLocation.central.segments[0].remainingWeightG === 7000 && receivedLot.processingByLocation.central.segments[0].remainingCostCents === 3500, 'faltante físico registra un paquete/250 g/Bs 1,25 como pérdida única; un paquete retorna y central queda con 28')
  const shortageResult = computeOperatingResult([sale], [], [], [saleMovement, shortageMovement], [sale.dayKey])
  pass(shortageResult.costOfSales === 8.75 && shortageResult.losses === 1.25 && shortageResult.operatingResult === 60, 'Resultado separa Bs 8,75 de costo vendido y Bs 1,25 de faltante comprobado')
  await command(ids.admin, 'closure', { mode: 'final', closure: { dispatchId, physicalCashDeclared: 70 } }, `${prefix}-route-close-after-shortage`)
  await command(ids.admin, 'reopen', { closureId: `closure_${dispatchId}`, reason: 'QA revertir cierre con faltante derivado' }, `${prefix}-route-reopen-after-shortage`)
  receivedLot = await read('distLots', centralLot)
  const reversedShortage = await read('distStockMovements', shortageMovement.id)
  const reopenedResult = computeOperatingResult([sale], [], [], [saleMovement, reversedShortage], [sale.dayKey])
  pass(receivedLot.quantities.central === 27 && receivedLot.quantities[routeLoc] === 2 && receivedLot.processingByLocation.central.segments[0].remainingWeightG === 6750 && receivedLot.processingByLocation[routeLoc].segments[0].remainingCostCents === 250 && reopenedResult.losses === 0, 'reapertura revierte retorno y faltante por segmentos sin duplicar stock, costo ni pérdida')
  const beforeEconomicEditLot = await read('distLots', centralLot)
  const beforeEconomicEditMovements = (await root.collection('distStockMovements').where('refId', '==', routeSale.operationId).get()).size
  const economicEdit = await command(ids.admin, 'editSale', { saleId: routeSale.operationId, reason: 'Corrección económica de prueba', lines: [{ productId: ids.product, quantity: 7, actualUnitPrice: 9.5 }], paymentKind: 'cash', cashAmount: 66.5, qrAmount: 0, creditAmount: 0 }, `${prefix}-economic-edit`)
  const economicallyCorrected = await read('distSales', routeSale.operationId)
  pass(economicEdit.status === 'confirmed' && economicallyCorrected.effectiveSnapshot.total === 66.5 && economicallyCorrected.effectiveSnapshot.lines[0].costCents === 875 && JSON.stringify(await read('distLots', centralLot)) === JSON.stringify(beforeEconomicEditLot) && (await root.collection('distStockMovements').where('refId', '==', routeSale.operationId).get()).size === beforeEconomicEditMovements, 'corrección económica conserva asignaciones/costo y no toca paquetes, gramos ni Kardex')

  await command(ids.seller, 'sale', salePayload({ role: 'distributor', routeId: ids.route, dispatchId, lines: [{ productId: ids.product, quantity: 1, actualUnitPrice: 10 }], cashAmount: 0, qrAmount: 10 }), `${prefix}-sale-qr`)
  const qrSale = await read('distSales', `${prefix}-sale-qr`)
  pass(qrSale.qrAmount === 10 && qrSale.cashAmount === 0 && (await read('distLots', centralLot)).processingByLocation[routeLoc].segments[0].remainingQuantity === 1, 'pago QR registra ingreso QR y descuenta un paquete una sola vez')
  const creditSaleId = `${prefix}-sale-credit`
  await command(ids.seller, 'sale', salePayload({ role: 'distributor', routeId: ids.route, dispatchId, lines: [{ productId: ids.product, quantity: 1, actualUnitPrice: 10 }], cashAmount: 0, creditAmount: 10, customerId: ids.customer }), creditSaleId)
  const receivable = await read('distReceivables', creditSaleId)
  pass(receivable.balance === 10 && receivable.saleLines[0].costCents === 125 && (await read('distLots', centralLot)).quantities[routeLoc] === 0, 'crédito crea una sola cuenta por cobrar y mantiene costo/consumo histórico; ruta queda sin paquetes')

  const directLot = `${prefix}-direct-lot`
  await seedPackageLot({ productId: adminProduct, lotId: directLot, quantity: 2, weightG: 600, costCents: 301, batchId: `${prefix}-batch-direct`, expiresOn: '2027-02-01' })
  const adminSaleId = `${prefix}-admin-sale`
  const adminSale = await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: adminProduct, quantity: 1, actualUnitPrice: 10 }], cashAmount: 10 }), adminSaleId)
  const adminSavedSale = await read('distSales', adminSaleId)
  const adminLot = await read('distLots', directLot)
  pass(adminSale.status === 'confirmed' && adminSavedSale.routeId === 'administracion' && adminSavedSale.lines[0].costCents === 150 && adminLot.processingByLocation.central.segments[0].remainingWeightG === 300, 'venta directa administrativa consume el lote FEFO central y registra ingreso más asignación histórica')

  const mixedNormalLot = `${prefix}-normal-lot`
  await root.collection('distLots').doc(mixedNormalLot).set({ id: mixedNormalLot, restaurantId: 'sanjose', productId: ids.normal, productName: 'QA normal', unitType: 'package', lotCode: `LOT-${mixedNormalLot}`, manufacturedOn: '2026-10-10', expiresOn: '2027-01-01', productionCost: 2, quantities: { central: 5 } })
  await root.collection('distBalances').doc(`central__${ids.normal}`).set({ id: `central__${ids.normal}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: ids.normal, unitType: 'package', quantity: 5 })
  for (const keep of [null, ids.normal, ids.product]) {
    const saleId = prefix + '-error-' + (keep || 'all')
    const items = [ids.normal, ids.product].map(productId => ({ productId, quantity: 1, actualUnitPrice: 10 }))
    await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: items, cashAmount: 20 }), saleId)
    const reason = 'Error de registro sin entrega ni cobro'
    if (keep) {
      const payload = { saleId, reason, lines: items.filter(l => l.productId === keep), paymentKind: 'cash', cashAmount: 10, qrAmount: 0, creditAmount: 0, expectedRevision: 0, undeliveredRemoval: true, physicalCustodyConfirmed: true }
      await command(ids.admin, 'editSale', { ...payload, physicalCustodyConfirmed: false }, saleId + '-blocked', 'rejected')
      await command(ids.admin, 'editSale', payload, saleId + '-remove')
      await command(ids.admin, 'editSale', payload, saleId + '-duplicate', 'rejected')
      const saved = await read('distSales', saleId)
      assert.equal(saved.effectiveSnapshot.total, 10)
      assert.equal(saved.effectiveSnapshot.lines[0].productId, keep)
      assert.equal((await read('distLots', mixedNormalLot)).quantities.central, keep === ids.normal ? 4 : 5)
    }
    await command(ids.admin, 'voidSale', { saleId, reason, voidScenario: 'recorded_in_error_never_delivered', physicalCustodyConfirmed: true, custodyLocation: 'central', physicalCustodyNote: reason, cashAction: 'not_collected', confirmedCashAmount: keep ? 10 : 20, cashRefundAmount: 0 }, saleId + '-void')
    assert.equal((await read('distLots', mixedNormalLot)).quantities.central, 5)
  }
  console.log('PASS anulación mixta total y parcial, custodia y reintentos')
  {
    const routeId = prefix + '-mixed-error', seller = routeId + '-seller', bulk = routeId + '-kg', pack = routeId + '-pack'
    const dispatchId = routeId + '-dispatch', saleId = routeId + '-sale', loc = 'route__' + routeId
    await root.collection('members').doc(seller).set({ role: 'distributor', active: true, routeId, displayName: 'QA Seller' })
    await root.collection('distRoutes').doc(routeId).set({ id: routeId, restaurantId: 'sanjose', active: true, name: 'QA Ruta' })
    await seedProduct(bulk, 'kg', 30, { referencePrice: 45 })
    await seedProduct(pack, 'package', 30, { referencePrice: 51 })
    await seedPackageLot({ productId: pack, lotId: pack, quantity: 5, weightG: 5000, costCents: 15000, batchId: pack + '-batch' })
    await root.collection('distLots').doc(bulk).set({ id: bulk, restaurantId: 'sanjose', productId: bulk, productName: 'QA Viena', unitType: 'kg', lotCode: '301226', manufacturedOn: '2026-10-10', expiresOn: '2027-12-01', productionCost: 30, quantities: { central: 26.88 } })
    await root.collection('distBalances').doc('central__' + bulk).set({ id: 'central__' + bulk, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: bulk, unitType: 'kg', quantity: 26.88 })
    await command(ids.admin, 'dispatch', { warehouseId: 'central', routeId, routeName: 'QA Ruta', distributorUid: seller, distributorName: 'QA Seller', lines: [bulk, pack].map(productId => {
      const quantity = productId === bulk ? 26.88 : 5
      return { productId, productName: productId, unitType: productId === bulk ? 'kg' : 'package', quantity, normalQuantity: quantity, dispatchMerma: 0, allocationsRequested: [{ lotId: productId, quantity }] }
    }) }, dispatchId)
    const items = [{ productId: bulk, quantity: 5, actualUnitPrice: 45 }, { productId: pack, quantity: 5, actualUnitPrice: 51 }]
    await command(seller, 'sale', salePayload({ role: 'distributor', routeId, dispatchId, lines: items, cashAmount: 480 }), saleId)
    const payload = { saleId, reason: 'Producto no entregado ni cobrado', lines: [items[1]], paymentKind: 'cash', cashAmount: 255, qrAmount: 0, creditAmount: 0, expectedRevision: 0, undeliveredRemoval: true, physicalCustodyConfirmed: true }
    await command(ids.seller, 'editSale', payload, saleId + '-wrong-user', 'rejected')
    await command(seller, 'editSale', payload, saleId + '-remove')
    assert.equal((await read('distLots', bulk)).quantities[loc], 26.88)
    assert.equal((await read('distBalances', loc + '__' + bulk)).quantity, 26.88)
    assert.equal((await read('distSales', saleId)).effectiveSnapshot.total, 255)
    console.log('PASS ruta mixta de 480 a 255, 5 kg al lote original')
  }
  const mixedSaleId = `${prefix}-mixed-sale`
  await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: ids.normal, quantity: 1, actualUnitPrice: 10 }, { productId: ids.product, quantity: 1, actualUnitPrice: 10 }], cashAmount: 20 }), mixedSaleId)
  const mixedSale = await read('distSales', mixedSaleId)
  pass(mixedSale.lines.length === 2 && mixedSale.lines.reduce((sum, row) => sum + row.costCents, 0) === 325 && mixedSale.lines[1].allocations.some(row => row.processingAllocation), 'una venta mixta conserva la línea normal y la derivada; costos suman 325 centavos')

  const unknownProduct = `${prefix}-unknown-product`
  await seedProduct(unknownProduct, 'package', 1000)
  const unknownLot = `${prefix}-unknown-lot`
  await seedPackageLot({ productId: unknownProduct, lotId: unknownLot, quantity: 2, weightG: 500, costCents: null, batchId: `${prefix}-batch-unknown` })
  const unknownSaleId = `${prefix}-unknown-sale`
  await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: unknownProduct, quantity: 1, actualUnitPrice: 10 }], cashAmount: 10 }), unknownSaleId)
  const unknownSale = await read('distSales', unknownSaleId)
  pass(unknownSale.lines[0].costCents === null && unknownSale.lines[0].costTotal === null && unknownSale.lines[0].allocations[0].processingAllocation.costCents === null, 'costo desconocido continúa null en venta y asignación, sin usar el costo de catálogo')

  const beforeOver = await read('distLots', unknownLot)
  const over = await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: unknownProduct, quantity: 2, actualUnitPrice: 10 }], cashAmount: 20 }), `${prefix}-over-sale`, 'rejected')
  pass(over.error.includes('disponible') && JSON.stringify(await read('distLots', unknownLot)) === JSON.stringify(beforeOver), 'venta superior a existencia disponible se rechaza sin cambios parciales')

  const reservedId = `${prefix}-reserved-sale-lot`
  const reservedProduct = `${prefix}-reserved-product`
  await seedProduct(reservedProduct, 'package', 5)
  await seedPackageLot({ productId: reservedProduct, lotId: reservedId, quantity: 2, weightG: 500, costCents: 500, batchId: `${prefix}-batch-reserved`, unavailable: { courtesy: 0, repackPending: 1, reviewHold: 0 } })
  const reservedLot = await read('distLots', reservedId)
  const reservationId = `${prefix}-repack-reservation`
  await root.collection('distStockReservations').doc(reservationId).set({ id: reservationId, restaurantId: 'sanjose', productId: reservedProduct, lotId: reservedId, location: 'central', purpose: 'repack_pending', quantity: 1, remainingQuantity: 1, status: 'active', createdAt: new Date().toISOString() })
  const reservedAttempt = await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: reservedProduct, quantity: 2, actualUnitPrice: 10 }], cashAmount: 20 }), `${prefix}-reserved-attempt`, 'rejected')
  pass(reservedAttempt.status === 'rejected' && (await read('distLots', reservedId)).quantities.central === reservedLot.quantities.central, 'saldo reservado para reenvasado no puede venderse y permanece intacto')

  for (const [purpose, heldField] of [['courtesy', 'courtesy'], ['review_hold', 'reviewHold']]) {
    const heldProduct = `${prefix}-${purpose}-product`, heldLotId = `${prefix}-${purpose}-lot`, heldReservationId = `${prefix}-${purpose}-reservation`
    await seedProduct(heldProduct, 'package', 5)
    await seedPackageLot({ productId: heldProduct, lotId: heldLotId, quantity: 1, weightG: 250, costCents: 100, batchId: `${prefix}-${purpose}-batch`, unavailable: { courtesy: purpose === 'courtesy' ? 1 : 0, repackPending: 0, reviewHold: purpose === 'review_hold' ? 1 : 0 } })
    await root.collection('distStockReservations').doc(heldReservationId).set({ id: heldReservationId, restaurantId: 'sanjose', productId: heldProduct, lotId: heldLotId, location: 'central', purpose, quantity: 1, remainingQuantity: 1, status: 'active', createdAt: new Date().toISOString() })
    const heldAttempt = await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: heldProduct, quantity: 1, actualUnitPrice: 10 }], cashAmount: 10 }), `${prefix}-${purpose}-sale`, 'rejected')
    pass(heldAttempt.status === 'rejected' && (await read('distLots', heldLotId)).quantities.central === 1, `${purpose} reservado permanece fuera de venta, sin descontar paquetes`)
  }

  const quarantinedId = `${prefix}-quarantine-lot`, expiredId = `${prefix}-expired-lot`, historicalId = `${prefix}-historical-lot`
  const protectedProduct = `${prefix}-protected-product`
  await seedProduct(protectedProduct, 'package', 5)
  await seedPackageLot({ productId: protectedProduct, lotId: quarantinedId, quantity: 1, weightG: 250, costCents: 100, batchId: `${prefix}-batch-q`, quarantined: true })
  await seedPackageLot({ productId: protectedProduct, lotId: expiredId, quantity: 1, weightG: 250, costCents: 100, batchId: `${prefix}-batch-e`, expiresOn: '2026-10-01' })
  await seedPackageLot({ productId: protectedProduct, lotId: historicalId, quantity: 1, weightG: 250, costCents: 100, batchId: `${prefix}-batch-h`, omitLedger: true })
  const protectedAttempt = await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: protectedProduct, quantity: 1, actualUnitPrice: 10 }], cashAmount: 10 }), `${prefix}-protected-sale`, 'rejected')
  pass(protectedAttempt.status === 'rejected' && (await read('distLots', quarantinedId)).quantities.central === 1 && (await read('distLots', expiredId)).quantities.central === 1 && (await read('distLots', historicalId)).quantities.central === 1, 'cuarentena, vencimiento y lote histórico sin processingByLocation permanecen bloqueados')

  const movementCountBeforeBlockedActions = (await root.collection('distStockMovements').where('refId', '==', routeSale.operationId).get()).size
  const edit = await command(ids.admin, 'editSale', { saleId: routeSale.operationId, reason: 'QA no implementado', lines: [] }, `${prefix}-edit-derived`, 'rejected')
  const voided = await command(ids.admin, 'voidSale', { saleId: routeSale.operationId, reason: 'QA no implementado', voidScenario: 'recorded_in_error_never_delivered' }, `${prefix}-void-derived`, 'rejected')
  const claim = await command(ids.admin, 'claim', { saleId: routeSale.operationId, productId: ids.product, quantity: 1, kind: 'return', reason: 'QA no implementado' }, `${prefix}-claim-derived`, 'rejected')
  pass(edit.error.includes('nunca se entregó') && voided.error.includes('custodia física') && claim.error.includes('Confirma que recibiste físicamente'), 'edición física sin confirmación; anulación sin custodia y devolución sin recibo físico se rechazan')
  const movementCountAfterBlockedActions = (await root.collection('distStockMovements').where('refId', '==', routeSale.operationId).get()).size
  pass((await read('distLots', centralLot)).quantities[routeLoc] === 0 && movementCountAfterBlockedActions === movementCountBeforeBlockedActions, 'rechazos de edición física/anulación/devolución no modifican stock ni agregan movimientos')

  const voidProduct = `${prefix}-custody-void-product`, voidLotId = `${prefix}-custody-void-lot`, voidSaleId = `${prefix}-custody-void-sale`
  await seedProduct(voidProduct, 'package', 999)
  await seedPackageLot({ productId: voidProduct, lotId: voidLotId, quantity: 2, weightG: 501, costCents: 301, batchId: `${prefix}-custody-void-batch` })
  await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: voidProduct, quantity: 1, actualUnitPrice: 10 }], cashAmount: 10 }), voidSaleId)
  const noCustodyVoid = await command(ids.admin, 'voidSale', { saleId: voidSaleId, reason: 'Error de registro en prueba', voidScenario: 'recorded_in_error_never_delivered', cashRefundAmount: 10 }, `${prefix}-void-no-custody`, 'rejected')
  pass(Boolean(noCustodyVoid.error) && (await read('distLots', voidLotId)).quantities.central === 1, 'anulación derivada sin confirmación de custodia se rechaza sin restaurar stock')
  const wrongVoidScenario = await command(ids.admin, 'voidSale', { saleId: voidSaleId, reason: 'Entregada y devuelta al almacén', voidScenario: 'delivered_then_returned', physicalCustodyConfirmed: true, custodyLocation: 'central', physicalCustodyNote: 'Paquete observado en central', cashRefundAmount: 10 }, `${prefix}-void-wrong-scenario`, 'rejected')
  pass(wrongVoidScenario.error.includes('nunca entregada') && (await read('distLots', voidLotId)).quantities.central === 1, 'venta entregada y luego devuelta se enruta al reclamo existente, sin restitución ni reembolso duplicado por anulación')
  const custodyVoid = await command(ids.admin, 'voidSale', { saleId: voidSaleId, reason: 'Venta registrada por error y nunca entregada', voidScenario: 'recorded_in_error_never_delivered', physicalCustodyConfirmed: true, custodyLocation: 'central', physicalCustodyNote: 'Administración comprobó el paquete sellado en central', cashRefundAmount: 10 }, `${prefix}-void-with-custody`)
  const voidedSale = await read('distSales', voidSaleId)
  const voidedLot = await read('distLots', voidLotId)
  const voidMovement = (await root.collection('distStockMovements').where('saleId', '==', voidSaleId).get()).docs.map(row => row.data()).find(row => row.type === 'sale_void')
  const voidCashClaim = await read('distClaims', custodyVoid.operationId)
  const voidedReceivable = await read('distReceivables', voidSaleId)
  const voidResult = computeOperatingResult([voidedSale], [voidCashClaim], [], [voidMovement], [voidCashClaim.dayKey])
  pass(custodyVoid.status === 'confirmed' && voidedSale.voidedAt && voidedSale.derivedVoid.custodyConfirmedBy === ids.admin && voidedLot.quantities.central === 2 && voidedLot.processingPhysicalWeightGRemaining === 501 && voidedLot.processingCostCentsRemaining === 301 && (!voidedReceivable || voidedReceivable.status === 'VOID'), 'anulación con custodia verificada restaura una vez paquetes, gramos y centavos, y no marca una deuda anulada como pagada')
  pass(voidMovement?.physicalCustodyConfirmed === true && voidCashClaim.cashOut === 10 && voidCashClaim.isDerivedSaleVoid && voidResult.grossSales === 0 && voidResult.adjustments === 0, 'Kardex documenta la custodia; el reembolso entra a arqueo y no duplica ingresos o devoluciones en Resultado')

  const voidCreditProduct = `${prefix}-void-credit-product`, voidCreditLot = `${prefix}-void-credit-lot`, voidCreditSaleId = `${prefix}-void-credit-sale`
  await seedProduct(voidCreditProduct, 'package', 999)
  await seedPackageLot({ productId: voidCreditProduct, lotId: voidCreditLot, quantity: 2, weightG: 500, costCents: 250, batchId: `${prefix}-void-credit-batch` })
  await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: voidCreditProduct, quantity: 1, actualUnitPrice: 10 }], cashAmount: 0, creditAmount: 10, customerId: ids.customer }), voidCreditSaleId)
  const unpaidCreditVoid = await command(ids.admin, 'voidSale', { saleId: voidCreditSaleId, reason: 'Crédito registrado por error y nunca entregado', voidScenario: 'recorded_in_error_never_delivered', physicalCustodyConfirmed: true, custodyLocation: 'central', physicalCustodyNote: 'Administración comprobó paquete sin entregar en central', cashRefundAmount: 0 }, `${prefix}-void-unpaid-credit`)
  const voidedCreditReceipt = await read('distReceivables', voidCreditSaleId)
  pass(unpaidCreditVoid.status === 'confirmed' && voidedCreditReceipt.status === 'VOID' && voidedCreditReceipt.balance === 0 && (await read('distLots', voidCreditLot)).quantities.central === 2, 'anulación segura cancela crédito impago sin marcarlo pagado ni duplicar inventario')

  const voidQrProduct = `${prefix}-void-qr-product`, voidQrLot = `${prefix}-void-qr-lot`, voidQrSaleId = `${prefix}-void-qr-sale`
  await seedProduct(voidQrProduct, 'package', 999)
  await seedPackageLot({ productId: voidQrProduct, lotId: voidQrLot, quantity: 2, weightG: 500, costCents: 250, batchId: `${prefix}-void-qr-batch` })
  await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: voidQrProduct, quantity: 1, actualUnitPrice: 10 }], cashAmount: 0, qrAmount: 10 }), voidQrSaleId)
  await root.collection('distQrVerifications').doc(`sale_${voidQrSaleId}`).set({ id: `sale_${voidQrSaleId}`, restaurantId: 'sanjose', routeId: 'administracion', sourceType: 'sale', sourceId: voidQrSaleId, sourceRevision: 0, amount: 10, reference: 'QA-INCOMING-QR-01', verifiedBy: ids.admin, verifiedAt: new Date().toISOString() })
  const missingQrRefund = await command(ids.admin, 'voidSale', { saleId: voidQrSaleId, reason: 'Pago QR devuelto sin referencia', voidScenario: 'recorded_in_error_never_delivered', physicalCustodyConfirmed: true, custodyLocation: 'central', physicalCustodyNote: 'Administración conserva el paquete sin entregar', cashRefundAmount: 0, qrRefundAmount: 10 }, `${prefix}-void-qr-missing-ref`, 'rejected')
  pass(missingQrRefund.error.includes('devolución bancaria') && (await read('distLots', voidQrLot)).quantities.central === 1, 'anulación QR exige evidencia del pago original y referencia de devolución; rechazo sin restaurar stock')
  const qrVerificationRef = root.collection('distQrVerifications').doc(`sale_${voidQrSaleId}`)
  await qrVerificationRef.update({ sourceRevision: 1 })
  const staleQrRefund = await command(ids.admin, 'voidSale', { saleId: voidQrSaleId, reason: 'Intento con verificación QR obsoleta', voidScenario: 'recorded_in_error_never_delivered', physicalCustodyConfirmed: true, custodyLocation: 'central', physicalCustodyNote: 'Administración conserva el paquete sin entregar', cashRefundAmount: 0, qrRefundAmount: 10, qrRefundConfirmed: true, qrRefundReference: 'QA-QR-REFUND-STALE' }, `${prefix}-void-qr-stale-verification`, 'rejected')
  pass(staleQrRefund.error.includes('verificación bancaria vigente') && (await read('distLots', voidQrLot)).quantities.central === 1, 'anulación QR rechaza la verificación de una revisión anterior sin tocar inventario')
  await qrVerificationRef.update({ sourceRevision: 0 })
  const qrVoid = await command(ids.admin, 'voidSale', { saleId: voidQrSaleId, reason: 'Venta QR registrada por error y nunca entregada', voidScenario: 'recorded_in_error_never_delivered', physicalCustodyConfirmed: true, custodyLocation: 'central', physicalCustodyNote: 'Administración conserva el paquete sin entregar', cashRefundAmount: 0, qrRefundAmount: 10, qrRefundConfirmed: true, qrRefundReference: 'QA-QR-REFUND-2026-001' }, `${prefix}-void-qr-confirmed`)
  const qrRefundRecord = await read('distClaims', qrVoid.operationId)
  const qrVoidedLot = await read('distLots', voidQrLot)
  pass(qrVoid.status === 'confirmed' && qrRefundRecord.qrOut === 10 && qrRefundRecord.qrRefundReference === 'QA-QR-REFUND-2026-001' && qrRefundRecord.qrRefundedBy === ids.admin && qrVoidedLot.quantities.central === 2, 'anulación con QR verificado registra el reembolso bancario auditado y devuelve el stock una sola vez')

  const correctedQrProduct = `${prefix}-corrected-qr-product`, correctedQrLot = `${prefix}-corrected-qr-lot`, correctedQrSaleId = `${prefix}-corrected-qr-sale`
  await seedProduct(correctedQrProduct, 'package', 999)
  await seedPackageLot({ productId: correctedQrProduct, lotId: correctedQrLot, quantity: 2, weightG: 500, costCents: 250, batchId: `${prefix}-corrected-qr-batch` })
  await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: correctedQrProduct, quantity: 1, actualUnitPrice: 10 }], cashAmount: 10 }), correctedQrSaleId)
  await command(ids.admin, 'editSale', { saleId: correctedQrSaleId, reason: 'Corrección económica: pago QR confirmado', lines: [{ productId: correctedQrProduct, quantity: 1, actualUnitPrice: 10 }], paymentKind: 'qr', cashAmount: 0, qrAmount: 10, creditAmount: 0 }, `${prefix}-corrected-qr-edit`)
  await root.collection('distQrVerifications').doc(`sale_${correctedQrSaleId}_r1`).set({ id: `sale_${correctedQrSaleId}_r1`, restaurantId: 'sanjose', routeId: 'administracion', sourceType: 'sale', sourceId: correctedQrSaleId, sourceRevision: 1, amount: 10, reference: 'QA-INCOMING-QR-R1', verifiedBy: ids.admin, verifiedAt: new Date().toISOString() })
  const correctedQrVoid = await command(ids.admin, 'voidSale', { saleId: correctedQrSaleId, reason: 'Pago corregido a QR y venta nunca entregada', voidScenario: 'recorded_in_error_never_delivered', physicalCustodyConfirmed: true, custodyLocation: 'central', physicalCustodyNote: 'Administración verificó el paquete sin entregar', cashRefundAmount: 0, qrRefundAmount: 10, qrRefundConfirmed: true, qrRefundReference: 'QA-QR-REFUND-R1-0001' }, `${prefix}-corrected-qr-void`)
  const correctedQrRefund = await read('distClaims', correctedQrVoid.operationId)
  pass(correctedQrVoid.status === 'confirmed' && correctedQrRefund.qrOut === 10 && correctedQrRefund.cashOut === 0 && (await read('distLots', correctedQrLot)).quantities.central === 2, 'anulación usa la forma de pago corregida y su verificación QR de la revisión vigente')

  const beforeRetry = await root.collection('distStockMovements').where('refId', '==', routeSale.operationId).get()
  await processCommand(db, root.collection('distOperations').doc(routeSale.operationId))
  pass((await root.collection('distStockMovements').where('refId', '==', routeSale.operationId).get()).size === beforeRetry.size && (await read('distLots', centralLot)).quantities[routeLoc] === 0, 'reintento del mismo operationId no duplica venta ni consumo')

  const racingLot = `${prefix}-race-lot`, raceProduct = `${prefix}-race-product`
  await seedProduct(raceProduct, 'package', 3)
  await seedPackageLot({ productId: raceProduct, lotId: racingLot, quantity: 2, weightG: 501, costCents: 301, batchId: `${prefix}-batch-race` })
  const racePayload = salePayload({ role: 'admin', lines: [{ productId: raceProduct, quantity: 2, actualUnitPrice: 10 }], cashAmount: 20 })
  const race = await Promise.all([
    command(ids.admin, 'sale', racePayload, `${prefix}-race-sale-a`, null),
    command(ids.admin, 'sale', racePayload, `${prefix}-race-sale-b`, null),
  ])
  pass(race.filter(row => row.status === 'confirmed').length === 1 && race.filter(row => row.status === 'rejected').length === 1 && (await read('distLots', racingLot)).quantities.central === 0 && (await read('distLots', racingLot)).processingPhysicalWeightGRemaining === 0, 'dos ventas simultáneas no consumen paquetes/gramos dos veces y una se rechaza')

  await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'restaurants', 'sanjose', 'distOperations', `${prefix}-anon-sale`), { id: `${prefix}-anon-sale`, restaurantId: 'sanjose', createdBy: ids.admin, type: 'sale', payload: {}, status: 'queued' }))
  pass(true, 'Firestore Rules bloquean la creación anónima de operaciones de venta')
  const distributorWrongRoute = `${prefix}-rules-distributor-sale`
  const wrongRouteCentralBefore = (await read('distLots', centralLot)).quantities.central
  await setDoc(doc(authDb(ids.seller), 'restaurants', 'sanjose', 'distOperations', distributorWrongRoute), { id: distributorWrongRoute, restaurantId: 'sanjose', createdBy: ids.seller, createdAt: new Date().toISOString(), type: 'sale', payload: salePayload({ role: 'distributor', routeId: 'otra-ruta', dispatchId, lines: [{ productId: ids.product, quantity: 1, actualUnitPrice: 10 }], cashAmount: 10 }), status: 'queued' })
  await processCommand(db, root.collection('distOperations').doc(distributorWrongRoute))
  const wrongRouteResult = await read('distOperations', distributorWrongRoute)
  pass(wrongRouteResult.status === 'rejected' && wrongRouteResult.error.includes('no corresponde a tu ruta') && (await read('distLots', centralLot)).quantities.central === wrongRouteCentralBefore, 'Rules autentican la solicitud y el backend rechaza otra ruta antes de consumir inventario')
  delete process.env.FUNCTIONS_EMULATOR
  delete process.env.SANJOSE_DERIVED_SALES_EMULATOR_TEST
  const beforeGateDisable = (await read('distLots', centralLot)).quantities.central
  const disabledAfterTests = await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: ids.product, quantity: 1, actualUnitPrice: 10 }], cashAmount: 10 }), `${prefix}-gate-after`, 'rejected')
  pass(disabledAfterTests.error.includes('bloqueado') && (await read('distLots', centralLot)).quantities.central === beforeGateDisable, 'al retirar la marca de Functions Emulator el servidor vuelve a bloquear el consumo derivado, sin escrituras')

  const multiProduct = `${prefix}-multi-product`, multiLotA = `${prefix}-multi-a`, multiLotB = `${prefix}-multi-b`
  await seedProduct(multiProduct, 'package', 999)
  await seedPackageLot({ productId: multiProduct, lotId: multiLotA, quantity: 2, weightG: 600, costCents: 300, batchId: `${prefix}-multi-batch-a`, expiresOn: '2027-01-01' })
  await seedPackageLot({ productId: multiProduct, lotId: multiLotB, quantity: 2, weightG: 800, costCents: 500, batchId: `${prefix}-multi-batch-b`, expiresOn: '2027-02-01' })
  process.env.FUNCTIONS_EMULATOR = 'true'
  process.env.SANJOSE_DERIVED_SALES_EMULATOR_TEST = 'true'
  const multiSaleId = `${prefix}-multi-lot-sale`
  await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: multiProduct, quantity: 3, actualUnitPrice: 10 }], cashAmount: 30 }), multiSaleId)
  const multiSale = await read('distSales', multiSaleId)
  pass(multiSale.lines[0].allocations.length === 2 && multiSale.lines[0].allocations.map(row => row.lotId).sort().join(',') === [multiLotA, multiLotB].sort().join(',') && multiSale.lines[0].costCents === 550 && multiSale.lines[0].allocations.reduce((sum, row) => sum + row.processingAllocation.physicalWeightG, 0) === 1000, 'venta de 3 paquetes cruza dos lotes/batches derivados y conserva 1.000 g y 550 centavos por asignación')

  const returnProduct = `${prefix}-return-product`, returnLot = `${prefix}-return-lot`, returnBatch = `${prefix}-return-batch`
  await seedProduct(returnProduct, 'package', 999)
  await seedPackageLot({ productId: returnProduct, lotId: returnLot, quantity: 36, weightG: 9000, costCents: 4500, batchId: returnBatch })
  const returnSaleId = `${prefix}-return-sale`
  await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: returnProduct, quantity: 7, actualUnitPrice: 10 }], cashAmount: 70 }), returnSaleId)
  const returnOperationId = `${prefix}-claim-return-two`
  const returnPayload = { saleId: returnSaleId, productId: returnProduct, kind: 'return', quantity: 2, reason: 'Dos paquetes devueltos con envase dañado; revisar contenido', method: 'cash', warehouseId: 'central', physicalReceiptConfirmed: true, derivedReturnCondition: 'package_damaged_partial', measuredPhysicalWeightG: 430, expectedReturnedQuantity: 0 }
  const returned = await command(ids.admin, 'claim', returnPayload, returnOperationId)
  const returnRecord = await read('distClaims', returnOperationId)
  const quarantineId = `${returnOperationId}__quarantine_0`
  const quarantinedReturn = await read('distLots', quarantineId)
  const quarantineReservation = (await root.collection('distStockReservations').where('lotId', '==', quarantineId).get()).docs[0]?.data()
  const returnBalance = await read('distBalances', `central__${returnProduct}`)
  pass(returned.status === 'confirmed' && returnRecord.quantity === 2 && returnRecord.returnedCostCents === 250 && returnRecord.historicalAssignedWeightG === 500 && returnRecord.measuredPhysicalWeightG === 430 && returnRecord.unresolvedWeightDifferenceG === 70, 'devolución de dos sachets conserva 500 g/250 centavos asignados y registra 430 g medidos con 70 g pendientes')
  pass(quarantinedReturn.quarantined && quarantinedReturn.processingUnavailable.central.reviewHold === 2 && quarantinedReturn.quantities.central === 2 && quarantinedReturn.processingByLocation.central.segments[0].remainingWeightG === 500 && quarantinedReturn.processingByLocation.central.segments[0].remainingCostCents === 250 && quarantinedReturn.processingMeasuredWeightGRemaining === 430 && returnBalance.quantity === 31, 'dos paquetes quedan físicamente contados en cuarentena; el stock vendible permanece 29 y el balance total es 31')
  pass(quarantineReservation.purpose === 'review_hold' && quarantineReservation.status === 'active' && quarantineReservation.remainingQuantity === 2 && quarantineReservation.remainingWeightG === 500 && (await read('distSales', returnSaleId)).derivedReturnedQuantityByProduct[returnProduct] === 2, 'reserva review_hold enlaza devolución y venta; su contador transaccional evita sobredevoluciones')
  const movementsBeforeClaimedSaleVoid = (await root.collection('distStockMovements').where('productId', '==', returnProduct).get()).size
  const voidAfterClaim = await command(ids.admin, 'voidSale', { saleId: returnSaleId, reason: 'Intento de anular además del reclamo', voidScenario: 'recorded_in_error_never_delivered', physicalCustodyConfirmed: true, custodyLocation: 'central', physicalCustodyNote: 'Paquetes en cuarentena central', cashRefundAmount: 70 }, `${prefix}-void-after-claim`, 'rejected')
  pass(voidAfterClaim.error.includes('ya tiene 1 devolución') && (await root.collection('distStockMovements').where('productId', '==', returnProduct).get()).size === movementsBeforeClaimedSaleVoid && (await root.collection('distStockReservations').doc(quarantineReservation.id).get()).data().remainingQuantity === 2, 'una venta con reclamo no acepta anulación ni reembolso duplicado y conserva la devolución en cuarentena')
  const resolvedUnsafe = await command(ids.admin, 'resolveQuarantine', { lotId: quarantineId, location: 'central', resolution: 'released_new_lot', newLotCode: 'QA-RELEASE', manufacturedOn: '2026-10-10', expiresOn: '2027-01-01', productionCost: 1, reason: 'intento inseguro' }, `${prefix}-resolve-derived-return`, 'rejected')
  pass(resolvedUnsafe.error.includes('procedimiento especializado') && (await read('distLots', quarantineId)).quantities.central === 2 && (await read('distStockReservations', quarantineReservation.id)).remainingQuantity === 2, 'resolveQuarantine genérico no libera ni altera una devolución derivada en revisión')
  const returnMovesBeforeRetry = (await root.collection('distStockMovements').where('claimId', '==', returnOperationId).get()).size
  await processCommand(db, root.collection('distOperations').doc(returnOperationId))
  pass((await root.collection('distStockMovements').where('claimId', '==', returnOperationId).get()).size === returnMovesBeforeRetry && (await read('distBalances', `central__${returnProduct}`)).quantity === 31, 'reintento de devolución con el mismo operationId no duplica paquetes, gramos, costo ni movimiento')
  const duplicateReturn = await command(ids.admin, 'claim', returnPayload, `${prefix}-claim-return-duplicate`, 'rejected')
  pass(duplicateReturn.error.includes('saldo de devoluciones cambió') && (await read('distBalances', `central__${returnProduct}`)).quantity === 31, 'operationId distinto con el offset anterior se rechaza como devolución duplicada sin cambios físicos')

  const returnRaceProduct = `${prefix}-return-race-product`, returnRaceLot = `${prefix}-return-race-lot`
  await seedProduct(returnRaceProduct, 'package', 999)
  await seedPackageLot({ productId: returnRaceProduct, lotId: returnRaceLot, quantity: 10, weightG: 2500, costCents: 1250, batchId: `${prefix}-return-race-batch` })
  const raceReturnSaleId = `${prefix}-return-race-sale`
  await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: returnRaceProduct, quantity: 5, actualUnitPrice: 10 }], cashAmount: 50 }), raceReturnSaleId)
  const raceClaimPayload = { ...returnPayload, saleId: raceReturnSaleId, productId: returnRaceProduct, quantity: 2, measuredPhysicalWeightG: null, expectedReturnedQuantity: 0 }
  const raceClaims = await Promise.all([
    command(ids.admin, 'claim', raceClaimPayload, `${prefix}-race-claim-a`, null),
    command(ids.admin, 'claim', raceClaimPayload, `${prefix}-race-claim-b`, null),
  ])
  const raceStatuses = raceClaims.map(row => row.status).sort().join(',')
  pass(raceStatuses === 'confirmed,rejected' && (await read('distBalances', `central__${returnRaceProduct}`)).quantity === 7 && (await read('distSales', raceReturnSaleId)).derivedReturnedQuantityByProduct[returnRaceProduct] === 2, 'dos devoluciones concurrentes con el mismo offset solo confirman una y no exceden la venta')
  const unknownReturnId = `${prefix}-claim-return-unknown-weight`
  await command(ids.admin, 'claim', { ...raceClaimPayload, quantity: 1, derivedReturnCondition: 'sealed_intact', measuredPhysicalWeightG: null, expectedReturnedQuantity: 2 }, unknownReturnId)
  const unknownReturnLot = await read('distLots', `${unknownReturnId}__quarantine_0`)
  pass(unknownReturnLot.processingPhysicalWeightGRemaining === 250 && unknownReturnLot.processingMeasuredWeightGRemaining === null && unknownReturnLot.derivedReturn.measuredWeightG === null && unknownReturnLot.derivedReturn.weightDifferenceG === null, 'devolución sin pesaje conserva medición null y separa los gramos históricos asignados')

  const damagedProduct = `${prefix}-damaged-route-product`, damagedLot = `${prefix}-damaged-route-lot`
  const damagedRoute = `${prefix}-damaged-route`, damagedSeller = `${prefix}-damaged-seller`
  await seedProduct(damagedProduct, 'package', 999)
  await root.collection('distRoutes').doc(damagedRoute).set({ id: damagedRoute, restaurantId: 'sanjose', active: true, name: 'QA damaged route' })
  await root.collection('members').doc(damagedSeller).set({ role: 'distributor', active: true, routeId: damagedRoute, displayName: 'QA Damaged Seller' })
  await seedPackageLot({ productId: damagedProduct, lotId: damagedLot, quantity: 10, weightG: 2500, costCents: 1250, batchId: `${prefix}-damaged-batch` })
  const damagedDispatchId = `${prefix}-damaged-dispatch`
  await command(ids.admin, 'dispatch', { warehouseId: 'central', routeId: damagedRoute, routeName: 'QA damaged route', distributorUid: damagedSeller, distributorName: 'QA Damaged Seller', lines: [{ productId: damagedProduct, productName: 'QA damaged sachets', unitType: 'package', quantity: 10, normalQuantity: 10, dispatchMerma: 0, allocationsRequested: [{ lotId: damagedLot, quantity: 10 }] }] }, damagedDispatchId)
  const damagedSaleId = `${prefix}-damaged-sale`
  await command(damagedSeller, 'sale', salePayload({ role: 'distributor', routeId: damagedRoute, dispatchId: damagedDispatchId, lines: [{ productId: damagedProduct, quantity: 7, actualUnitPrice: 10 }], cashAmount: 70 }), damagedSaleId)
  const damagedReceiveId = `${prefix}-damaged-receipt`
  const damagedReceive = await command(ids.warehouse, 'closure', { mode: 'warehouse', closure: { dispatchId: damagedDispatchId, warehouseResponsibleName: 'QA Almacén', products: [{ productId: damagedProduct, actualReturn: 1, returnMerma: 0, returnWaste: 0, physicalReturn: 3, damagedPackageQuantity: 2, damagedPackageCondition: 'package_damaged_partial', damagedPackageReason: 'Bolsa abierta; se midió el contenido recibido', damagedMeasuredWeightG: 430 }] } }, damagedReceiveId)
  const damagedClosure = await read('distClosures', `closure_${damagedDispatchId}`)
  const damagedRow = damagedClosure.products.find(row => row.productId === damagedProduct)
  const damagedQuarantineId = damagedRow.damagedQuarantineLots[0].lotId
  const damagedQuarantine = await read('distLots', damagedQuarantineId)
  const damagedBalance = await read('distBalances', `central__${damagedProduct}`)
  const damagedMovement = (await root.collection('distStockMovements').where('refId', '==', damagedReceiveId).get()).docs.map(row => row.data()).find(row => row.type === 'derived_damaged_return')
  pass(damagedReceive.status === 'confirmed' && damagedRow.actualReturn === 1 && damagedRow.damagedPackageQuantity === 2 && damagedRow.physicalReturn === 3 && damagedRow.shortage === 0, 'recepción mixta registra un paquete apto y dos dañados como recibidos; no los clasifica como faltantes')
  pass(damagedBalance.quantity === 3 && (await read('distLots', damagedLot)).quantities.central === 1 && damagedQuarantine.quantities.central === 2 && damagedQuarantine.quarantined && damagedQuarantine.processingUnavailable.central.reviewHold === 2, 'un paquete regresa a stock normal y dos quedan físicamente en lote separado inmovilizado')
  pass(damagedQuarantine.processingByLocation.central.segments[0].remainingQuantity === 2 && damagedQuarantine.processingByLocation.central.segments[0].remainingWeightG === 500 && damagedQuarantine.processingByLocation.central.segments[0].remainingCostCents === 250 && damagedQuarantine.processingMeasuredWeightGRemaining === 430 && damagedQuarantine.derivedReturn.weightDifferenceG === 70, 'cuarentena preserva 500 g/250 centavos históricos y diferencia 70 g frente a los 430 g medidos')
  pass(damagedMovement?.quantity === 2 && damagedMovement.historicalAssignedWeightG === 500 && damagedMovement.measuredPhysicalWeightG === 430 && damagedMovement.dispatchId === damagedDispatchId && damagedMovement.quarantineReservationId, 'Kardex de paquete dañado enlaza despacho, asignaciones, medición y reserva sin movimiento de merma/kg')
  const damagedRetryMovementCount = (await root.collection('distStockMovements').where('refId', '==', damagedReceiveId).get()).size
  await processCommand(db, root.collection('distOperations').doc(damagedReceiveId))
  pass((await root.collection('distStockMovements').where('refId', '==', damagedReceiveId).get()).size === damagedRetryMovementCount && (await read('distBalances', `central__${damagedProduct}`)).quantity === 3, 'reintento del mismo recibo de sachets dañados no duplica balance, cuarentena ni movimientos')

  const blockedDamageProduct = `${prefix}-blocked-damage-product`, blockedDamageLot = `${prefix}-blocked-damage-lot`
  const blockedDamageRoute = `${prefix}-blocked-damage-route`, blockedDamageSeller = `${prefix}-blocked-damage-seller`
  await seedProduct(blockedDamageProduct, 'package', 999)
  await root.collection('distRoutes').doc(blockedDamageRoute).set({ id: blockedDamageRoute, restaurantId: 'sanjose', active: true, name: 'QA blocked damage route' })
  await root.collection('members').doc(blockedDamageSeller).set({ role: 'distributor', active: true, routeId: blockedDamageRoute, displayName: 'QA Blocked Seller' })
  await seedPackageLot({ productId: blockedDamageProduct, lotId: blockedDamageLot, quantity: 2, weightG: 500, costCents: 250, batchId: `${prefix}-blocked-damage-batch` })
  const blockedDamageDispatch = `${prefix}-blocked-damage-dispatch`
  await command(ids.admin, 'dispatch', { warehouseId: 'central', routeId: blockedDamageRoute, routeName: 'QA blocked damage route', distributorUid: blockedDamageSeller, distributorName: 'QA Blocked Seller', lines: [{ productId: blockedDamageProduct, productName: 'QA blocked damage', unitType: 'package', quantity: 2, normalQuantity: 2, dispatchMerma: 0, allocationsRequested: [{ lotId: blockedDamageLot, quantity: 2 }] }] }, blockedDamageDispatch)
  const blockedDamageRouteLoc = `route__${blockedDamageRoute}`
  const blockedDamageBefore = await read('distLots', blockedDamageLot)
  const blockedDamageAttempt = await command(ids.warehouse, 'closure', { mode: 'warehouse', closure: { dispatchId: blockedDamageDispatch, warehouseResponsibleName: 'QA Warehouse', products: [{ productId: blockedDamageProduct, actualReturn: 0, returnMerma: 0, returnWaste: 0, physicalReturn: 1, damagedPackageQuantity: 1, damagedPackageCondition: 'package_damaged_partial', damagedPackageReason: '', damagedMeasuredWeightG: null }] } }, `${prefix}-blocked-damage-attempt`, 'rejected')
  pass(blockedDamageAttempt.error.includes('Describe el daño observado') && JSON.stringify(await read('distLots', blockedDamageLot)) === JSON.stringify(blockedDamageBefore) && !(await read('distClosures', `closure_${blockedDamageDispatch}`))?.warehouseClosedBy && (await read('distBalances', `${blockedDamageRouteLoc}__${blockedDamageProduct}`)).quantity === 2, 'recepción dañada sin motivo se rechaza sin modificar lotes, balances ni cierre')
  const unfitWarehouseAttempt = await command(ids.warehouse, 'closure', { mode: 'warehouse', closure: { dispatchId: blockedDamageDispatch, warehouseResponsibleName: 'QA Warehouse', products: [{ productId: blockedDamageProduct, actualReturn: 0, returnMerma: 0, returnWaste: 0, physicalReturn: 1, damagedPackageQuantity: 1, damagedPackageCondition: 'confirmed_unfit', damagedPackageReason: 'QA rol almacén', damagedMeasuredWeightG: null }] } }, `${prefix}-unfit-warehouse-attempt`, 'rejected')
  pass(unfitWarehouseAttempt.error.includes('Solo Administración') && JSON.stringify(await read('distLots', blockedDamageLot)) === JSON.stringify(blockedDamageBefore), 'Almacén no puede declarar no apto y el rechazo no produce escrituras parciales')

  const mixedSkuProduct = `${prefix}-mixed-sku-damage-product`, mixedSkuNormalLot = `${prefix}-mixed-sku-normal-lot`, mixedSkuDerivedLot = `${prefix}-mixed-sku-derived-lot`
  const mixedSkuRoute = `${prefix}-mixed-sku-route`, mixedSkuSeller = `${prefix}-mixed-sku-seller`
  await seedProduct(mixedSkuProduct, 'package', 2)
  await root.collection('distRoutes').doc(mixedSkuRoute).set({ id: mixedSkuRoute, restaurantId: 'sanjose', active: true, name: 'QA mixed SKU route' })
  await root.collection('members').doc(mixedSkuSeller).set({ role: 'distributor', active: true, routeId: mixedSkuRoute, displayName: 'QA Mixed SKU Seller' })
  await root.collection('distLots').doc(mixedSkuNormalLot).set({ id: mixedSkuNormalLot, restaurantId: 'sanjose', productId: mixedSkuProduct, productName: 'QA mixed SKU', unitType: 'package', lotCode: 'NORMAL-LOT', manufacturedOn: '2026-10-10', expiresOn: '2027-01-01', productionCost: 2, quantities: { central: 1 } })
  await root.collection('distBalances').doc(`central__${mixedSkuProduct}`).set({ id: `central__${mixedSkuProduct}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: mixedSkuProduct, unitType: 'package', quantity: 1 })
  await seedPackageLot({ productId: mixedSkuProduct, lotId: mixedSkuDerivedLot, quantity: 1, weightG: 250, costCents: 125, batchId: `${prefix}-mixed-sku-batch`, expiresOn: '2027-02-01' })
  const mixedSkuDispatchId = `${prefix}-mixed-sku-dispatch`
  await command(ids.admin, 'dispatch', { warehouseId: 'central', routeId: mixedSkuRoute, routeName: 'QA mixed SKU route', distributorUid: mixedSkuSeller, distributorName: 'QA Mixed SKU Seller', lines: [{ productId: mixedSkuProduct, productName: 'QA mixed SKU', unitType: 'package', quantity: 2, normalQuantity: 2, dispatchMerma: 0, allocationsRequested: [{ lotId: mixedSkuNormalLot, quantity: 1 }, { lotId: mixedSkuDerivedLot, quantity: 1 }] }] }, mixedSkuDispatchId)
  const mixedSkuReceiveId = `${prefix}-mixed-sku-damage-receipt`
  const mixedSkuReceive = await command(ids.warehouse, 'closure', { mode: 'warehouse', closure: { dispatchId: mixedSkuDispatchId, warehouseResponsibleName: 'QA Almacén', products: [{ productId: mixedSkuProduct, actualReturn: 1, returnMerma: 0, returnWaste: 0, physicalReturn: 2, damagedPackageQuantity: 1, damagedPackageCondition: 'package_damaged_content_intact', damagedPackageReason: 'El envase del sachet derivado está roto', damagedMeasuredWeightG: null }] } }, mixedSkuReceiveId)
  const mixedSkuClosure = await read('distClosures', `closure_${mixedSkuDispatchId}`)
  const mixedSkuQuarantine = await read('distLots', mixedSkuClosure.products[0].damagedQuarantineLots[0].lotId)
  pass(mixedSkuReceive.status === 'confirmed' && (await read('distLots', mixedSkuNormalLot)).quantities.central === 1, 'SKU mixto conserva la devolución normal en su lote tradicional sin transformarla en sachet')
  pass(mixedSkuQuarantine.derivedReturn.sourceLotId === mixedSkuDerivedLot && mixedSkuQuarantine.processingByLocation.central.segments[0].remainingWeightG === 250 && mixedSkuQuarantine.processingByLocation.central.segments[0].remainingCostCents === 125 && mixedSkuQuarantine.processingMeasuredWeightGRemaining === null, 'el paquete dañado toma solo el lote derivado y mantiene el peso histórico mientras la medición queda desconocida')

  const ownReturnId = `${prefix}-seller-own-derived-return`
  const ownReturn = await command(ids.seller, 'claim', { saleId: routeSale.operationId, productId: ids.product, kind: 'return', quantity: 1, reason: 'QA devolución propia recibida en ruta', method: 'cash', physicalReceiptConfirmed: true, derivedReturnCondition: 'sealed_intact', measuredPhysicalWeightG: null, expectedReturnedQuantity: 0 }, ownReturnId)
  const ownReturnRecord = await read('distClaims', ownReturnId)
  const ownReturnQuarantine = await read('distLots', `${ownReturnId}__quarantine_0`)
  pass(ownReturn.status === 'confirmed' && ownReturnRecord.returnedCostCents === 125 && ownReturnRecord.receivedBy === ids.seller && ownReturnQuarantine?.processingUnavailable?.[routeLoc]?.reviewHold === 1, 'distribuidor registra devolución física de su venta en su ruta; el paquete queda en cuarentena con su costo histórico')
  const routeBalanceBeforeVoidAfterReturn = await read('distBalances', `${routeLoc}__${ids.product}`)
  const claimCashOutBeforeVoid = ownReturnRecord.cashOut
  const saleCorrectionsBeforeVoid = (await root.collection('distSaleCorrections').where('saleId', '==', routeSale.operationId).get()).size
  const voidAfterReturn = await command(ids.admin, 'voidSale', { saleId: routeSale.operationId, reason: 'QA anulación luego de devolución' }, `${prefix}-void-after-derived-return`, 'rejected')
  pass(voidAfterReturn.error.includes('devolución(es) o cambio(s) registrado(s)') && !(await read('distSales', routeSale.operationId)).voidedAt && (await read('distBalances', `${routeLoc}__${ids.product}`)).quantity === routeBalanceBeforeVoidAfterReturn.quantity && (await read('distClaims', ownReturnId)).cashOut === claimCashOutBeforeVoid, 'anulación posterior a devolución parcial no restaura ni reembolsa otra vez; conserva venta, balance y reclamo')
  await processCommand(db, root.collection('distOperations').doc(voidAfterReturn.operationId))
  const repeatedVoidResults = await Promise.all([
    command(ids.admin, 'voidSale', { saleId: routeSale.operationId, reason: 'QA segundo intento concurrente A' }, `${prefix}-void-after-return-race-a`, null),
    command(ids.admin, 'voidSale', { saleId: routeSale.operationId, reason: 'QA segundo intento concurrente B' }, `${prefix}-void-after-return-race-b`, null),
  ])
  const saleAfterVoidAttempts = await read('distSales', routeSale.operationId)
  const balanceAfterVoidAttempts = await read('distBalances', `${routeLoc}__${ids.product}`)
  const claimsAfterVoidAttempts = await root.collection('distClaims').where('saleId', '==', routeSale.operationId).get()
  const correctionsAfterVoidAttempts = await root.collection('distSaleCorrections').where('saleId', '==', routeSale.operationId).get()
  pass(repeatedVoidResults.every(row => row.status === 'rejected') && !saleAfterVoidAttempts.voidedAt && balanceAfterVoidAttempts.quantity === routeBalanceBeforeVoidAfterReturn.quantity && claimsAfterVoidAttempts.size === 1 && correctionsAfterVoidAttempts.size === saleCorrectionsBeforeVoid, `reintento idempotente y anulaciones concurrentes no cambian stock, reclamos ni correcciones (${repeatedVoidResults.map(row => row.status).join(', ')})`)
  const editAfterClaim = await command(ids.admin, 'editSale', { saleId: routeSale.operationId, reason: 'QA corrección tras reclamo', lines: [] }, `${prefix}-edit-after-derived-return`, 'rejected')
  pass(editAfterClaim.error.includes('cambios o devoluciones') && !(await read('distSales', routeSale.operationId)).voidedAt && (await read('distBalances', `${routeLoc}__${ids.product}`)).quantity === routeBalanceBeforeVoidAfterReturn.quantity, 'la corrección posterior a devolución se rechaza y conserva el stock y el estado de la venta')
  const foreignSaleId = `${prefix}-admin-sale-for-claim-rule`
  await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: ids.product, quantity: 1, actualUnitPrice: 10 }], cashAmount: 10 }), foreignSaleId)
  const claimOperation = (actor, id, saleId) => ({ id, restaurantId: 'sanjose', createdBy: actor, createdAt: new Date().toISOString(), type: 'claim', payload: { saleId, productId: ids.product, kind: 'return', quantity: 1, reason: 'Rules QA', physicalReceiptConfirmed: true }, status: 'queued' })
  const ownClaimDoc = claimOperation(ids.seller, `${prefix}-rules-claim-own`, routeSale.operationId)
  await assertSucceeds(setDoc(doc(authDb(ids.seller), 'restaurants', 'sanjose', 'distOperations', ownClaimDoc.id), ownClaimDoc))
  pass(true, 'Rules permiten encolar claim para una venta propia en la ruta asignada')
  const foreignClaimDoc = claimOperation(ids.seller, `${prefix}-rules-claim-foreign`, foreignSaleId)
  await assertFails(setDoc(doc(authDb(ids.seller), 'restaurants', 'sanjose', 'distOperations', foreignClaimDoc.id), foreignClaimDoc))
  const warehouseClaimDoc = claimOperation(ids.warehouse, `${prefix}-rules-claim-warehouse`, routeSale.operationId)
  await assertFails(setDoc(doc(authDb(ids.warehouse), 'restaurants', 'sanjose', 'distOperations', warehouseClaimDoc.id), warehouseClaimDoc))
  const anonymousClaimDoc = claimOperation('anonymous', `${prefix}-rules-claim-anonymous`, routeSale.operationId)
  await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'restaurants', 'sanjose', 'distOperations', anonymousClaimDoc.id), anonymousClaimDoc))
  pass(true, 'Rules bloquean claim de venta ajena, Almacén y usuario anónimo')

  const closeClaimProduct = `${prefix}-claim-close-product`, closeClaimLot = `${prefix}-claim-close-lot`
  const closeClaimRoute = `${prefix}-claim-close-route`, closeClaimSeller = `${prefix}-claim-close-seller`
  await seedProduct(closeClaimProduct, 'package', 999)
  await root.collection('distRoutes').doc(closeClaimRoute).set({ id: closeClaimRoute, restaurantId: 'sanjose', active: true, name: 'QA claim close route' })
  await root.collection('members').doc(closeClaimSeller).set({ role: 'distributor', active: true, routeId: closeClaimRoute, displayName: 'QA Claim Close Seller' })
  await seedPackageLot({ productId: closeClaimProduct, lotId: closeClaimLot, quantity: 2, weightG: 501, costCents: 301, batchId: `${prefix}-claim-close-batch` })
  const closeClaimDispatchId = `${prefix}-claim-close-dispatch`
  process.env.FUNCTIONS_EMULATOR = 'true'
  process.env.SANJOSE_DERIVED_SALES_EMULATOR_TEST = 'true'
  await command(ids.admin, 'dispatch', { warehouseId: 'central', routeId: closeClaimRoute, routeName: 'QA claim close', distributorUid: closeClaimSeller, distributorName: 'QA Claim Close Seller', lines: [{ productId: closeClaimProduct, productName: 'QA claim close', unitType: 'package', quantity: 2, normalQuantity: 2, dispatchMerma: 0, allocationsRequested: [{ lotId: closeClaimLot, quantity: 2 }] }] }, closeClaimDispatchId)
  await root.collection('distProducts').doc(closeClaimProduct).update({ referencePrice: 46 })
  for (const cashAction of ['not_collected', 'route_refund', 'admin_refund']) {
    const saleId = prefix + '-cash-' + cashAction
    await command(closeClaimSeller, 'sale', salePayload({ role: 'distributor', routeId: closeClaimRoute, dispatchId: closeClaimDispatchId, lines: [{ productId: closeClaimProduct, quantity: 1, actualUnitPrice: 46 }], cashAmount: 46 }), saleId)
    const payload = { saleId, reason: 'Registro por error en ruta', voidScenario: 'recorded_in_error_never_delivered', physicalCustodyConfirmed: true, custodyLocation: 'route__' + closeClaimRoute, physicalCustodyNote: 'Paquete bajo custodia en ruta', cashAction, confirmedCashAmount: 46, cashRefundAmount: cashAction === 'not_collected' ? 0 : 46 }
    await command(ids.admin, 'voidSale', { ...payload, confirmedCashAmount: 45 }, saleId + '-stale', 'rejected')
    await command(ids.admin, 'voidSale', { ...payload, cashRefundAmount: 1 }, saleId + '-wrong', 'rejected')
    await command(ids.admin, 'voidSale', payload, saleId + '-void')
    const saved = await read('distSales', saleId)
    const refund = await read('distClaims', saleId + '-void')
    assert.equal(saved.derivedVoid.cashReceiptSnapshot.cashAmount, payload.cashRefundAmount)
    if (cashAction === 'not_collected') assert.ok(!refund)
    else assert.equal(refund.cashMovementResponsibleUid, cashAction === 'route_refund' ? closeClaimSeller : ids.admin)
  }
  await root.collection('distProducts').doc(closeClaimProduct).update({ referencePrice: 10 })
  const closeClaimSaleId = `${prefix}-claim-close-sale`
  await command(closeClaimSeller, 'sale', salePayload({ role: 'distributor', routeId: closeClaimRoute, dispatchId: closeClaimDispatchId, lines: [{ productId: closeClaimProduct, quantity: 1, actualUnitPrice: 10 }], cashAmount: 10 }), closeClaimSaleId)
  delete process.env.SANJOSE_DERIVED_SALES_EMULATOR_TEST
  const closeClaimId = `${prefix}-claim-close-return`
  await command(closeClaimSeller, 'claim', { saleId: closeClaimSaleId, productId: closeClaimProduct, kind: 'return', quantity: 1, reason: 'Devolución física recibida en ruta para prueba de cierre', method: 'cash', physicalReceiptConfirmed: true, derivedReturnCondition: 'sealed_intact', measuredPhysicalWeightG: null, expectedReturnedQuantity: 0 }, closeClaimId)
  const closeClaimBefore = await read('distClaims', closeClaimId)
  const closeClaimQuarantineId = closeClaimBefore.returnedProcessingAllocations[0].lotId
  const closeClaimReservationId = closeClaimBefore.returnedProcessingAllocations[0].reservationId
  const fullReturnedVoid = await command(ids.admin, 'voidSale', { saleId: closeClaimSaleId, reason: 'QA evitar segunda reversión tras devolución completa' }, `${prefix}-claim-close-full-void`, 'rejected')
  pass(fullReturnedVoid.error.includes('devolución(es) o cambio(s) registrado(s)') && !(await read('distSales', closeClaimSaleId)).voidedAt && (await read('distClaims', closeClaimId)).cashOut === 10 && (await read('distBalances', `route__${closeClaimRoute}__${closeClaimProduct}`)).quantity === 2, 'venta totalmente devuelta no se anula otra vez: conserva el único reembolso, stock y reclamo')
  const closeClaimReceiveId = `${prefix}-claim-close-receive`
  const closeClaimReceipt = await command(ids.warehouse, 'closure', { mode: 'warehouse', closure: { dispatchId: closeClaimDispatchId, warehouseResponsibleName: 'QA Warehouse', products: [{ productId: closeClaimProduct, actualReturn: 1, returnMerma: 0, returnWaste: 0, physicalReturn: 1 }] } }, closeClaimReceiveId)
  const closeClaimAfter = await read('distClaims', closeClaimId)
  const closeClaimQuarantine = await read('distLots', closeClaimQuarantineId)
  const closeClaimReservation = await read('distStockReservations', closeClaimReservationId)
  const closeClaimClosure = await read('distClosures', `closure_${closeClaimDispatchId}`)
  pass(closeClaimReceipt.status === 'confirmed' && closeClaimAfter.quarantineTransferredTo === 'central' && closeClaimAfter.quarantineTransferMovementIds.length === 1, 'cierre de Almacén recoge la devolución derivada ya recibida en ruta y la deja enlazada al reclamo')
  pass((await read('distBalances', `route__${closeClaimRoute}__${closeClaimProduct}`)).quantity === 0 && (await read('distBalances', `central__${closeClaimProduct}`)).quantity === 2 && closeClaimQuarantine.quantities.central === 1 && closeClaimQuarantine.processingByLocation.central.segments[0].remainingWeightG === 250 && closeClaimQuarantine.processingByLocation.central.segments[0].remainingCostCents === 150 && closeClaimReservation.location === 'central', 'recepción mueve la misma unidad en cuarentena con gramos/costo y reserva exactos; no deja stock en ruta ni duplica inventario')
  pass(closeClaimClosure.derivedClaimQuarantineReceipts[0].claimId === closeClaimId && closeClaimClosure.products[0].actualReturn === 1 && closeClaimClosure.products[0].shortage === 0, 'el cierre separa el retorno normal de la devolución en cuarentena y no la imputa como faltante')
  await command(ids.admin, 'closure', { closure: { dispatchId: closeClaimDispatchId, physicalCashDeclared: 0 } }, `${prefix}-claim-close-finalize`)
  const closeClaimFinal = await read('distClosures', `closure_${closeClaimDispatchId}`)
  pass(closeClaimFinal.status === 'closed' && closeClaimFinal.cashSales === 10 && closeClaimFinal.voidedCashReceipts === 92 && closeClaimFinal.claimCash === -56 && closeClaimFinal.expectedCash === 46 && closeClaimFinal.cashDifference === -46 && (await read('distClaims', closeClaimId)).cashOut === 10, 'solo el reembolso desde Administración conserva los Bs 46 en la caja de ruta')
  const closeClaimReopenId = `${prefix}-claim-close-reopen`
  const closeClaimReopen = await command(ids.admin, 'reopen', { closureId: `closure_${closeClaimDispatchId}`, reason: 'QA reapertura compatible de devolución en cuarentena' }, closeClaimReopenId)
  const closeClaimAfterReopen = await read('distClaims', closeClaimId)
  pass(closeClaimReopen.status === 'confirmed' && (await read('distBalances', `route__${closeClaimRoute}__${closeClaimProduct}`)).quantity === 2 && (await read('distBalances', `central__${closeClaimProduct}`)).quantity === 0 && (await read('distLots', closeClaimQuarantineId)).processingByLocation[`route__${closeClaimRoute}`].segments[0].remainingWeightG === 250 && (await read('distStockReservations', closeClaimReservationId)).location === `route__${closeClaimRoute}` && closeClaimAfterReopen.quarantineTransferMovementIds.length === 0 && (await read('distClaims', closeClaimId)).cashOut === 10, 'reapertura devuelve la misma cuarentena y reserva a ruta, con gramos intactos y sin revertir el reclamo económico')

  process.env.FUNCTIONS_EMULATOR = 'true'
  process.env.SANJOSE_DERIVED_SALES_EMULATOR_TEST = 'true'
  const centsProduct = `${prefix}-cents-product`
  await seedProduct(centsProduct, 'package', 900)
  const centsLot = `${prefix}-cents-lot`
  await seedPackageLot({ productId: centsProduct, lotId: centsLot, quantity: 3, weightG: 1001, costCents: 502, batchId: `${prefix}-batch-cents` })
  const firstCentId = `${prefix}-cent-sale-1`
  await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: centsProduct, quantity: 1, actualUnitPrice: 10 }], cashAmount: 10 }), firstCentId)
  const firstCent = await read('distSales', firstCentId)
  const afterFirstCent = await read('distLots', centsLot)
  pass(firstCent.lines[0].allocations[0].processingAllocation.physicalWeightG === 333 && firstCent.lines[0].costCents === 167 && afterFirstCent.processingByLocation.central.segments[0].remainingWeightG === 668 && afterFirstCent.processingByLocation.central.segments[0].remainingCostCents === 335, 'paquete no divisible consume 333 g/167 centavos y conserva el resto exacto')
  for (let i = 2; i <= 3; i++) await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: centsProduct, quantity: 1, actualUnitPrice: 10 }], cashAmount: 10 }), `${prefix}-cent-sale-${i}`)
  const centRows = (await Promise.all([1, 2, 3].map(i => read('distSales', `${prefix}-cent-sale-${i}`)))).filter(row => row.lines[0].allocations[0].lotId === centsLot)
  pass(centRows.reduce((sum, row) => sum + row.lines[0].allocations[0].processingAllocation.physicalWeightG, 0) === 1001 && centRows.reduce((sum, row) => sum + row.lines[0].costCents, 0) === 502, 'tres ventas conservan exactamente 1.001 g y 502 centavos, incluido el resto final')

  const kgProduct = `${prefix}-normal-kg`, kgLot = `${prefix}-normal-kg-lot`
  await seedProduct(kgProduct, 'kg', 5)
  await root.collection('distLots').doc(kgLot).set({ id: kgLot, restaurantId: 'sanjose', productId: kgProduct, productName: 'QA kg normal', unitType: 'kg', lotCode: kgLot, manufacturedOn: '2026-10-01', expiresOn: '2027-10-01', productionCost: 5, quantities: { central: 2 } })
  await root.collection('distBalances').doc(`central__${kgProduct}`).set({ id: `central__${kgProduct}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: kgProduct, unitType: 'kg', quantity: 2 })
  const kgSaleId = `${prefix}-normal-kg-sale`
  await command(ids.admin, 'sale', salePayload({ role: 'admin', lines: [{ productId: kgProduct, quantity: 0.5, actualUnitPrice: 10 }], cashAmount: 5 }), kgSaleId)
  pass((await read('distSales', kgSaleId)).lines[0].costTotal === 2.5 && (await read('distLots', kgLot)).quantities.central === 1.5, 'regresión: venta histórica normal por kg conserva su costo y descuento previos')
  console.log(`processing derived sale emulator: ${checks} checks PASS`)

  {
  const massProduct = `${prefix}-mass-package`, massSource = `${prefix}-mass-source`, massBatch = `${prefix}-mass-batch`, sourceLot = `${prefix}-mass-bulk-lot`
  await seedProduct(massProduct, 'package', 10)
  await seedProduct(massSource, 'kg', 50)
  await root.collection('distLots').doc(sourceLot).set({ id: sourceLot, productId: massSource, unitType: 'kg', lotCode: 'MASS-QA', manufacturedOn: '2026-10-10', expiresOn: '2027-01-10', quantities: { central: 17 }, productionCost: 50, quarantined: false, legacy: false })
  await root.collection('distBalances').doc('central__' + massSource).set({ id: 'central__' + massSource, productId: massSource, quantity: 17 })
  const made = await command(ids.admin, 'confirmProcessingBatch', { batchId: massBatch, processType: 'bagging', sourceProductId: massSource, location: 'central', processingDate: '2026-10-28', inputWeightG: 16000, sourceAllocations: [{ lotId: sourceLot, quantity: 16, measuredNetWeightG: 16000 }], destinations: [{ id: 'finished', kind: 'finished', productId: massProduct, commercialQuantity: 100, netWeightG: 16000, nominalWeightG: 160, weightBasis: 'measured_total', lotCode: 'MASS-FINISHED-QA', manufacturedOn: '2026-10-10', packagedOn: '2026-10-28', expiresOn: '2027-01-10' }], packagingMaterials: [] }, prefix + '-mass-make')
  const massLot = made.result.derivedLots[0].lotId
  await command(ids.admin, 'releaseProcessingLot', { lotId: massLot, reason: 'Producto verificado y apto para venta' }, prefix + '-mass-release')
  const massSell = (id, quantity) => command(ids.admin, 'sale', salePayload({ role: 'admin', cashAmount: quantity * 10, lines: [{ productId: massProduct, quantity, actualUnitPrice: 10 }] }), id)
  const earlier = `${prefix}-mass-earlier`, toVoid = `${prefix}-mass-void`
  await massSell(earlier, 10)
  await massSell(toVoid, 5)
  const original = (await read('distSales', earlier)).lines[0].allocations
  const correction = { batchId: massBatch, netWeightG: 14000, discardWeightG: 0, sources: [{ id: sourceLot, consumedG: 14000 }] }
  const estimate = await command(ids.admin, 'rectifyProcessingMass', { ...correction, preview: true }, `${prefix}-mass-preview`)
  await command(ids.admin, 'rectifyProcessingMass', { ...correction, revision: estimate.result.revision, reason: 'Corrección verificada por QA', evidenceNote: 'Planilla de pesaje de prueba', explicitConfirmation: true }, `${prefix}-mass-apply`)
  await command(ids.admin, 'claim', { saleId: earlier, productId: massProduct, kind: 'return', quantity: 3, reason: 'Devolución parcial posterior a la rectificación', method: 'cash', physicalReceiptConfirmed: true, derivedReturnCondition: 'sealed_intact', expectedReturnedQuantity: 0 }, `${prefix}-mass-return`)
  const returned = await read('distClaims', `${prefix}-mass-return`)
  const afterClaim = returned.returnedProcessingAllocations[0]
  assert.equal(afterClaim.assignedWeightG, 420)
  assert.equal(afterClaim.costCents, 2100)
  await command(ids.admin, 'voidSale', { saleId: toVoid, reason: 'Venta no entregada, corrección verificada', voidScenario: 'recorded_in_error_never_delivered', physicalCustodyConfirmed: true, custodyLocation: 'central', physicalCustodyNote: 'Cinco paquetes sellados en central', cashRefundAmount: 50 }, `${prefix}-mass-cancel`)
  await massSell(`${prefix}-mass-new-sale`, 2)
  const finalLot = await read('distLots', massLot)
  const newPart = (await read('distSales', `${prefix}-mass-new-sale`)).lines[0].allocations[0].processingAllocation
  assert.equal(newPart.physicalWeightG, 280)
  assert.equal(newPart.costCents, 1400)
  assert.equal(finalLot.quantities.central + 7 + 3 + 2, 100)
  assert.equal(finalLot.processingPhysicalWeightGRemaining + 980 + 420 + 280, 14000)
  assert.equal(finalLot.processingCostCentsRemaining + 4900 + 2100 + 1400, 70000)
  assert.deepEqual((await read('distSales', earlier)).lines[0].allocations, original)
  assert.equal((await read('distLots', sourceLot)).quantities.central, 3)
  pass(true, 'Rectificación, devolución parcial, anulación y nueva venta conservan unidades, gramos y centavos')
  }
} finally {
  delete process.env.FUNCTIONS_EMULATOR
  delete process.env.SANJOSE_DERIVED_SALES_EMULATOR_TEST
  await env.cleanup()
  await app.delete()
}
