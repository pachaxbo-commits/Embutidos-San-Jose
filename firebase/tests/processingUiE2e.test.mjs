// End-to-end UI against a disposable Firebase Emulator tenant and synthetic fixture.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, webkit } from '@playwright/test'

process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085'
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9095'
const req = createRequire(new URL('../../functions/package.json', import.meta.url))
const { initializeApp } = req('firebase-admin/app')
const { getAuth } = req('firebase-admin/auth')
const { getFirestore } = req('firebase-admin/firestore')
const app = initializeApp({ projectId: 'demo-pachax-audit' }, 'processing-ui-e2e')
const auth = getAuth(app)
const db = getFirestore(app)
const root = db.doc('restaurants/sanjose')
const uid = 'processing-ui-qa'
const email = 'processing-ui-qa@example.test'
const password = 'QA-only-password-123!'
const date = new Date().toISOString()
const boliviaDayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const sourceManufacturedOn = '2026-10-20'
const safeExpiry = '2999-12-31'
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--mode', 'emulator', '--host', '127.0.0.1', '--port', '5174', '--strictPort'], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    VITE_USE_FIREBASE_EMULATOR: 'true',
    VITE_FIREBASE_API_KEY: 'fake-api-key',
    VITE_FIREBASE_AUTH_DOMAIN: 'demo-pachax-audit.firebaseapp.com',
    VITE_FIREBASE_PROJECT_ID: 'demo-pachax-audit',
    VITE_FIREBASE_STORAGE_BUCKET: 'demo-pachax-audit.appspot.com',
    VITE_FIREBASE_MESSAGING_SENDER_ID: '123456789',
    VITE_FIREBASE_APP_ID: '1:123456789:web:processing-ui-qa',
  },
})
let browser
let viteOutput = ''
vite.stdout.on('data', chunk => { viteOutput += chunk.toString() })
vite.stderr.on('data', chunk => { viteOutput += chunk.toString() })

async function waitForVite() {
  for (let tries = 0; tries < 60; tries++) {
    if (vite.exitCode !== null) throw new Error('Vite QA server exited early: ' + viteOutput.slice(-4000))
    try { const response = await fetch('http://127.0.0.1:5174/scripts/processing-ui-harness.html'); if (response.ok) return } catch { /* wait for startup */ }
    await delay(500)
  }
  throw new Error('Vite QA server did not become ready.')
}

async function waitForOperation(ref, expectedStatus = 'confirmed') {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const snapshot = await ref.get()
    const operation = snapshot.data()
    if (operation?.status === expectedStatus) return operation
    if (operation?.status === 'rejected') throw new Error(`La operación ${ref.id} fue rechazada: ${operation.error || 'sin detalle'}`)
    await delay(250)
  }
  throw new Error(`La operación ${ref.id} no llegó al estado ${expectedStatus} desde el trigger de Emulator.`)
}

try {
  const qaAccounts = [
    { uid, email, role: 'admin', name: 'Administración QA' },
    { uid: 'processing-ui-warehouse', email: 'processing-ui-warehouse@example.test', role: 'warehouse', name: 'Almacén QA', warehouseId: 'qa-warehouse' },
    { uid: 'processing-ui-distributor', email: 'processing-ui-distributor@example.test', role: 'distributor', name: 'Distribuidor QA', routeId: 'qa-route' },
  ]
  for (const account of qaAccounts) {
    await auth.createUser({ uid: account.uid, email: account.email, password }).catch(async error => {
      if (error.code !== 'auth/uid-already-exists' && error.code !== 'auth/email-already-exists') throw error
      return auth.getUser(account.uid)
    })
    await root.collection('members').doc(account.uid).set({ uid: account.uid, role: account.role, active: true, displayName: account.name, ...(account.warehouseId ? { warehouseId: account.warehouseId } : {}), ...(account.routeId ? { routeId: account.routeId } : {}) })
  }
  await root.collection('distWarehouses').doc('qa-warehouse').set({ id: 'qa-warehouse', restaurantId: 'sanjose', name: 'Almacén QA', active: true })
  await root.collection('distProducts').doc('qa-source-product').set({ id: 'qa-source-product', restaurantId: 'sanjose', name: 'QA Producto a granel', unitType: 'kg', active: true, productionCost: 5 })
  await root.collection('distProducts').doc('qa-sachet-product').set({ id: 'qa-sachet-product', restaurantId: 'sanjose', name: 'QA Sachet 1 kg', unitType: 'package', active: true, productionCost: 999 })
  await root.collection('distProducts').doc('qa-assessment-product').set({ id: 'qa-assessment-product', restaurantId: 'sanjose', name: 'QA Paquete para evaluación', unitType: 'package', active: true, productionCost: null })
  await root.collection('distProducts').doc('qa-courtesy-product').set({ id: 'qa-courtesy-product', restaurantId: 'sanjose', name: 'QA Producto reservado para cortesía', unitType: 'kg', active: true, productionCost: 4 })
  await root.collection('distLots').doc('qa-courtesy-lot').set({ id: 'qa-courtesy-lot', restaurantId: 'sanjose', productId: 'qa-courtesy-product', productName: 'QA Producto reservado para cortesía', unitType: 'kg', lotCode: 'QA-CORTESIA-LOTE', manufacturedOn: sourceManufacturedOn, expiresOn: safeExpiry, productionCost: 4, quantities: { central: 10 }, processingUnavailable: { central: { courtesy: 3, repackPending: 0, reviewHold: 0 } } })
  await root.collection('distBalances').doc('central__qa-courtesy-product').set({ id: 'central__qa-courtesy-product', restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: 'qa-courtesy-product', unitType: 'kg', quantity: 10 })
  await root.collection('distStockReservations').doc('qa-courtesy-reservation').set({ id: 'qa-courtesy-reservation', restaurantId: 'sanjose', branchId: 'main', schemaVersion: 1, productId: 'qa-courtesy-product', productName: 'QA Producto reservado para cortesía', lotId: 'qa-courtesy-lot', lotCode: 'QA-CORTESIA-LOTE', unitType: 'kg', location: 'central', purpose: 'courtesy', originalQuantity: 3, remainingQuantity: 3, consumedQuantity: 0, physicalWeightG: 3000, remainingWeightG: 3000, remainingCostCents: 1200, status: 'active', source: 'qa', createdAt: date, createdBy: uid, createdByName: 'Administración QA', history: [{ id: 'qa-courtesy-created', action: 'created', quantity: 3, at: date, by: uid, byName: 'Administración QA', reason: 'Reserva sintética para probar administración' }] })
  await root.collection('distProducts').doc('qa-quantity-source').set({ id: 'qa-quantity-source', restaurantId: 'sanjose', name: 'QA Mortadela a granel', category: 'Granel', unitType: 'kg', active: true, productionCost: 5 })
  await root.collection('distProducts').doc('qa-quantity-target').set({ id: 'qa-quantity-target', restaurantId: 'sanjose', name: 'QA Mortadela jamonada porcionada 1 kg', category: 'Otros', presentation: 'Bolsa 1 kg', unitType: 'package', documentedPackageWeightKg: 1, active: true, productionCost: 999 })
  await root.collection('distLots').doc('qa-quantity-source-lot').set({ id: 'qa-quantity-source-lot', restaurantId: 'sanjose', productId: 'qa-quantity-source', productName: 'QA Mortadela a granel', unitType: 'kg', lotCode: 'ORIGEN-QA-CANTIDAD', manufacturedOn: sourceManufacturedOn, expiresOn: safeExpiry, productionCost: 5, quantities: { central: 99 } })
  await root.collection('distBalances').doc('central__qa-quantity-source').set({ id: 'central__qa-quantity-source', restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: 'qa-quantity-source', unitType: 'kg', quantity: 99 })
  await root.collection('distLots').doc('qa-source-lot').set({ id: 'qa-source-lot', restaurantId: 'sanjose', productId: 'qa-source-product', productName: 'QA Producto a granel', unitType: 'kg', lotCode: 'QA-ORIGEN-2KG', manufacturedOn: sourceManufacturedOn, expiresOn: safeExpiry, productionCost: 5, quantities: { central: 2 }, processingUnavailable: { central: { courtesy: 0, repackPending: 2, reviewHold: 0 } }, processingReview: { caseId: 'qa-processing-case', revision: 0, status: 'pending_review', updatedAt: date, updatedBy: uid } })
  await root.collection('distLots').doc('qa-other-lot').set({ id: 'qa-other-lot', restaurantId: 'sanjose', productId: 'qa-source-product', productName: 'QA Producto a granel', unitType: 'kg', lotCode: 'QA-OTRO-1KG', manufacturedOn: sourceManufacturedOn, expiresOn: safeExpiry, productionCost: 5, quantities: { central: 1 }, processingUnavailable: { central: { courtesy: 0, repackPending: 0, reviewHold: 1 } }, processingReview: { caseId: 'qa-other-case', revision: 0, status: 'authorized_for_repack', updatedAt: date, updatedBy: uid } })
  await root.collection('distLots').doc('qa-free-lot').set({ id: 'qa-free-lot', restaurantId: 'sanjose', productId: 'qa-source-product', productName: 'QA Producto a granel', unitType: 'kg', lotCode: 'QA-LIBRE-1KG', manufacturedOn: sourceManufacturedOn, expiresOn: safeExpiry, productionCost: 5, quantities: { central: 1 }, processingUnavailable: { central: { courtesy: 0, repackPending: 0, reviewHold: 0 } } })
  await root.collection('distBalances').doc('central__qa-source-product').set({ id: 'central__qa-source-product', restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: 'qa-source-product', unitType: 'kg', quantity: 4 })
  await root.collection('distLots').doc('qa-warehouse-lot').set({ id: 'qa-warehouse-lot', restaurantId: 'sanjose', productId: 'qa-source-product', productName: 'QA Producto a granel', unitType: 'kg', lotCode: 'QA-ALMACEN-LOTE', manufacturedOn: sourceManufacturedOn, expiresOn: safeExpiry, productionCost: 5, quantities: { 'warehouse__qa-warehouse': 1 }, processingUnavailable: { 'warehouse__qa-warehouse': { courtesy: 0, repackPending: 1, reviewHold: 0 } } })
  await root.collection('distStockReservations').doc('qa-warehouse-reservation').set({ id: 'qa-warehouse-reservation', restaurantId: 'sanjose', branchId: 'main', schemaVersion: 1, productId: 'qa-source-product', productName: 'QA Producto a granel', lotId: 'qa-warehouse-lot', lotCode: 'QA-ALMACEN-PROPIO', unitType: 'kg', location: 'warehouse__qa-warehouse', purpose: 'repack_pending', originalQuantity: 1, remainingQuantity: 1, consumedQuantity: 0, physicalWeightG: 1000, remainingWeightG: 1000, remainingCostCents: 500, status: 'active', source: 'qa', createdAt: date, createdBy: uid, createdByName: 'QA', history: [] })
  await root.collection('distLots').doc('qa-other-warehouse-lot').set({ id: 'qa-other-warehouse-lot', restaurantId: 'sanjose', productId: 'qa-source-product', productName: 'QA Producto a granel', unitType: 'kg', lotCode: 'QA-OTRO-ALMACEN-LOTE', manufacturedOn: sourceManufacturedOn, expiresOn: safeExpiry, productionCost: 5, quantities: { 'warehouse__other-warehouse': 1 }, processingUnavailable: { 'warehouse__other-warehouse': { courtesy: 0, repackPending: 1, reviewHold: 0 } } })
  await root.collection('distStockReservations').doc('qa-other-warehouse-reservation').set({ id: 'qa-other-warehouse-reservation', restaurantId: 'sanjose', branchId: 'main', schemaVersion: 1, productId: 'qa-source-product', productName: 'QA Producto a granel', lotId: 'qa-other-warehouse-lot', lotCode: 'QA-OTRO-ALMACEN', unitType: 'kg', location: 'warehouse__other-warehouse', purpose: 'repack_pending', originalQuantity: 1, remainingQuantity: 1, consumedQuantity: 0, physicalWeightG: 1000, remainingWeightG: 1000, remainingCostCents: 500, status: 'active', source: 'qa', createdAt: date, createdBy: uid, createdByName: 'QA', history: [] })
  await root.collection('distStockReservations').doc('qa-source-reservation').set({ id: 'qa-source-reservation', restaurantId: 'sanjose', branchId: 'main', schemaVersion: 1, productId: 'qa-source-product', productName: 'QA Producto a granel', lotId: 'qa-source-lot', lotCode: 'QA-ORIGEN-2KG', unitType: 'kg', location: 'central', purpose: 'repack_pending', originalQuantity: 2, remainingQuantity: 2, consumedQuantity: 0, physicalWeightG: 2000, remainingWeightG: 2000, remainingCostCents: 1000, status: 'active', source: 'qa', createdAt: date, createdBy: uid, createdByName: 'Administración QA', history: [] })
  await root.collection('distLots').doc('qa-assessment-lot').set({ id: 'qa-assessment-lot', restaurantId: 'sanjose', productId: 'qa-assessment-product', productName: 'QA Paquete para evaluación', unitType: 'package', lotCode: 'QA-ASSESSMENT', manufacturedOn: sourceManufacturedOn, expiresOn: safeExpiry, productionCost: null, quantities: { central: 2 }, processingUnavailable: { central: { courtesy: 0, repackPending: 0, reviewHold: 2 } }, processingPhysicalWeightGRemaining: 500, processingCostCentsRemaining: 250, processingCommercialBlocked: true, processingDestinationKind: 'review_hold', quarantined: true, processingReview: { caseId: 'qa-assessment-case', latestReviewId: 'qa-assessment-existing-review', revision: 1, status: 'in_review', updatedAt: date, updatedBy: uid } })
  await root.collection('distBalances').doc('central__qa-assessment-product').set({ id: 'central__qa-assessment-product', restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: 'qa-assessment-product', unitType: 'package', quantity: 2 })
  await root.collection('distStockReservations').doc('qa-assessment-reservation').set({ id: 'qa-assessment-reservation', restaurantId: 'sanjose', branchId: 'main', schemaVersion: 1, productId: 'qa-assessment-product', productName: 'QA Paquete para evaluación', lotId: 'qa-assessment-lot', lotCode: 'QA-ASSESSMENT', unitType: 'package', location: 'central', purpose: 'review_hold', originalQuantity: 2, remainingQuantity: 2, consumedQuantity: 0, physicalWeightG: 500, remainingWeightG: 500, remainingCostCents: 250, status: 'active', source: 'qa', createdAt: date, createdBy: uid, createdByName: 'Administración QA', history: [] })
  await root.collection('distProcessingReviews').doc('qa-assessment-existing-review').set({ id: 'qa-assessment-existing-review', caseId: 'qa-assessment-case', restaurantId: 'sanjose', lotId: 'qa-assessment-lot', productId: 'qa-assessment-product', productName: 'QA Paquete para evaluación', lotCode: 'QA-ASSESSMENT', reservationId: 'qa-assessment-reservation', location: 'central', commercialQuantity: 2, commercialUnit: 'package', historicalAssignedWeightG: 500, physicalWeightG: null, weightDifferenceG: null, costCents: 250, packageCondition: 'package_damaged_partial', productObservation: 'uncertain', status: 'in_review', action: 'start_review', observations: 'Revisión previa de QA', reason: 'Caso sintético para validar evaluación', evidenceRefs: [], revision: 1, reviewedAt: date, reviewedBy: uid, reviewedByName: 'Administración QA' })
  await root.collection('distProcessingEvidence').doc('qa-disposition-evidence').set({ id: 'qa-disposition-evidence', restaurantId: 'sanjose', status: 'verified', evidenceType: 'measurement_record', lotId: 'qa-assessment-lot', reservationId: 'qa-assessment-reservation', reviewCaseId: 'qa-assessment-case', reviewRevision: 1, location: 'central', uploadedBy: uid, recordedAt: date, bucket: 'qa-fixture', objectPath: 'processing-evidence/sanjose/ui-fixture/qa-assessment.pdf', objectGeneration: '1', sha256: 'd'.repeat(64), byteSize: 512, contentType: 'application/pdf', viewers: [uid], verificationMethod: 'emulator_fixture', objectExists: true })
  await root.collection('distStockReservations').doc('qa-other-reservation').set({ id: 'qa-other-reservation', restaurantId: 'sanjose', branchId: 'main', schemaVersion: 1, productId: 'qa-source-product', productName: 'QA Producto a granel', lotId: 'qa-other-lot', lotCode: 'QA-OTRO-1KG', unitType: 'kg', location: 'central', purpose: 'review_hold', originalQuantity: 1, remainingQuantity: 1, consumedQuantity: 0, physicalWeightG: null, remainingWeightG: null, remainingCostCents: 500, status: 'active', source: 'qa', createdAt: date, createdBy: uid, createdByName: 'Administración QA', history: [] })
  await root.collection('distProcessingQualityAuthorizations').doc(uid).set({ id: 'qa-auth', authorizationId: 'qa-auth', restaurantId: 'sanjose', status: 'active', beneficiaryUid: uid, grantedBy: 'qa-system-fixture', grantedByName: 'Emulator fixture', expiresAt: '2999-12-31T23:59:59.000Z' })

  // Crea una venta derivada QR a través del handler real. La única autorización
  // se ejecuta en este proceso de Emulator; la prueba de navegador hará luego
  // el procedimiento visual de custodia y devolución bancaria.
  process.env.FUNCTIONS_EMULATOR = 'true'
  process.env.SANJOSE_DERIVED_SALES_EMULATOR_TEST = 'true'
  const voidProductId = 'qa-derived-qr-void-product'
  const voidLotId = 'qa-derived-qr-void-lot'
  const voidBatchId = 'qa-derived-qr-void-batch'
  const voidSaleOperationId = 'qa-derived-qr-void-sale'
  await root.collection('distProducts').doc(voidProductId).set({ id: voidProductId, restaurantId: 'sanjose', name: 'QA Sachet anulación QR', unitType: 'package', active: true, productionCost: 999, referencePrice: 45 })
  await root.collection('distLots').doc(voidLotId).set({
    id: voidLotId, restaurantId: 'sanjose', productId: voidProductId, productName: 'QA Sachet anulación QR', unitType: 'package',
    lotCode: 'QA-QR-VOID-LOT', manufacturedOn: '2026-10-20', expiresOn: safeExpiry, productionCost: 1.25,
    quantities: { central: 1 }, processingCommercialBlocked: true, processingBatchId: voidBatchId,
    processingDestinationId: 'qa-qr-void-destination', processingDestinationKind: 'finished',
    processingPhysicalWeightGRemaining: 250, processingCostCentsRemaining: 125,
    processingSourceAllocationBasis: 'batch_blend_accounting_allocation',
    processingByLocation: { central: { segments: [{ segmentId: `${voidBatchId}:${voidLotId}`, batchId: voidBatchId,
      destinationId: 'qa-qr-void-destination', sourceMovementId: 'qa-qr-void-output', weightBasis: 'documented_average',
      remainingQuantity: 1, remainingWeightG: 250, remainingCostCents: 125 }] } },
  })
  await root.collection('distBalances').doc(`central__${voidProductId}`).set({ id: `central__${voidProductId}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: voidProductId, unitType: 'package', quantity: 1 })
  await root.collection('distProcessingBatches').doc(voidBatchId).set({ id: voidBatchId, restaurantId: 'sanjose', status: 'confirmed', result: { derivedLots: [{ lotId: voidLotId, productId: voidProductId, commercialQuantity: 1, netWeightG: 250, costCents: 125 }] } })
  await root.collection('distStockMovements').doc('qa-qr-void-output').set({ id: 'qa-qr-void-output', restaurantId: 'sanjose', productId: voidProductId, type: 'processing_output', fromLocation: '', toLocation: 'central', quantity: 1, physicalWeightG: 250, costCents: 125, batchId: voidBatchId, lotId: voidLotId })
  const voidOperationRef = root.collection('distOperations').doc(voidSaleOperationId)
  await voidOperationRef.set({ id: voidSaleOperationId, restaurantId: 'sanjose', createdBy: uid, createdAt: date, type: 'sale', status: 'queued', payload: {
    sourceLocation: 'centralWarehouse', routeId: 'administracion', routeName: 'Administración', dispatchId: '',
    lines: [{ productId: voidProductId, quantity: 1, actualUnitPrice: 45 }], cashAmount: 0, qrAmount: 45, creditAmount: 0, paymentKind: 'qr',
  } })
  await waitForOperation(voidOperationRef)
  assert.equal((await voidOperationRef.get()).data()?.status, 'confirmed', 'venta QR fixture de sachet creada por el trigger real de Emulator')
  await root.collection('distQrVerifications').doc(`sale_${voidSaleOperationId}`).set({
    id: `sale_${voidSaleOperationId}`, restaurantId: 'sanjose', routeId: 'administracion', sourceType: 'sale',
    sourceId: voidSaleOperationId, sourceRevision: 0, amount: 45, reference: 'QA-QR-IN-2026-001', verifiedBy: uid, verifiedAt: date,
  })
  const qrSaleAfterSeed = (await root.collection('distSales').doc(voidSaleOperationId).get()).data()
  assert.equal(qrSaleAfterSeed.dayKey, boliviaDayKey, 'la venta fixture pertenece a la jornada actual de Bolivia')

  await waitForVite()
  if (process.env.SANJOSE_ANDROID_QA === 'true') {
    const { _android } = await import('@playwright/test')
    const devices = await _android.devices()
    assert.equal(devices.length, 1, 'Android QA requires exactly one isolated emulator')
    const device = devices[0]
    await device.shell('am start -n com.pachax.flow.qa/com.pachax.flow.MainActivity')
    await delay(1000)
    const webview = await device.webView({ pkg: 'com.pachax.flow.qa' })
    const nativePage = await webview.page()
    await nativePage.goto('http://localhost:5174/scripts/processing-ui-harness.html')
    await nativePage.getByRole('heading', { name: 'Sacheteado y Embolsado' }).waitFor({ timeout: 60000 })
    const nativeSize = await nativePage.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }))
    assert.ok(nativeSize.scroll <= nativeSize.width + 1)
    await nativePage.getByRole('button', { name: 'Tutorial · Nueva elaboración', exact: true }).click()
    const nativeWalkthrough = nativePage.getByRole('dialog', { name: /Tutorial de sacheteado/ })
    await nativeWalkthrough.waitFor()
    assert.match(await nativeWalkthrough.innerText(), /Paso 1 de 20/i)
    await nativePage.getByRole('button', { name: 'Siguiente', exact: true }).click()
    await nativeWalkthrough.getByRole('heading', { name: 'Lote de origen', exact: true }).waitFor()
    await nativeWalkthrough.getByRole('button', { name: 'Anterior', exact: true }).click()
    assert.match(await nativeWalkthrough.innerText(), /Paso 1 de 20/i)
    const nativeTooltip = await nativeWalkthrough.evaluate(element => { const rect = element.getBoundingClientRect(); return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } })
    const nativeViewport = await nativePage.evaluate(() => ({ width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }))
    assert.ok(nativeTooltip.left >= 0 && nativeTooltip.top >= 0 && nativeTooltip.right <= nativeViewport.width + 1 && nativeTooltip.bottom <= nativeViewport.height + 1, 'tutorial dentro de viewport Android WebView')
    await nativePage.getByRole('button', { name: 'Cerrar tutorial' }).click()
    await nativePage.screenshot({ path: join(tmpdir(), 'sanjose-native-tutorial-qa.png'), fullPage: true })
    await device.close()
    console.log('PASS Android WebView QA: Sacheteado walkthrough opens, navigates, scrolls, highlights anchors and fits the viewport')
  }
  const browserType = process.env.SANJOSE_UI_ENGINE === 'webkit' ? webkit : chromium
  browser = await browserType.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const pageErrors = []
  const channelSessions = new Set()
  const interruptedSessions = new Set()
  page.on('request', request => {
    if (/127\.0\.0\.1:8085\/google\.firestore\.v1\.Firestore\/(Listen|Write)\/channel/.test(request.url())) {
      const sid = new URL(request.url()).searchParams.get('SID')
      if (sid) channelSessions.add(sid)
    }
  })
  page.on('pageerror', error => {
    const sid = error.message.match(/[?&]SID=([^&\s]+)/)?.[1]
    // WebKit surfaces the deliberately interrupted XHR stream as a pageerror.
    // Limit the exception to session IDs captured at the exact injected outage.
    if (process.env.SANJOSE_UI_ENGINE === 'webkit' && sid && interruptedSessions.has(decodeURIComponent(sid))
      && /127\.0\.0\.1:8085\/google\.firestore\.v1\.Firestore\/(Listen|Write)\/channel/.test(error.message)
      && error.message.includes('due to access control checks.')) {
      console.log('EXPECTED WebKit transport abort from a deliberately interrupted session')
      return
    }
    pageErrors.push(error.message); console.error('QA browser error:', error.message)
  })
  const navigateQA = async url => {
    // Full document navigation terminates the previous document's XHR channels.
    // Errors from new sessions remain failures.
    for (const sid of channelSessions) interruptedSessions.add(sid)
    await page.goto(url)
  }
  await navigateQA('http://127.0.0.1:5174/scripts/processing-ui-harness.html')
  await page.getByRole('heading', { name: 'Sacheteado y Embolsado' }).waitFor()

  const assertNoHorizontalOverflow = async (width, height) => {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(200)
    const sizes = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth }))
    assert.ok(sizes.document <= sizes.viewport + 1, `overflow horizontal a ${width}px: ${JSON.stringify(sizes)}`)
  }
  for (const [width, height] of [[320, 740], [360, 800], [375, 812], [390, 844], [414, 896], [768, 1024], [1280, 900], [1440, 900]]) {
    for (const tab of ['Nueva elaboración', 'Mercadería reservada', 'Revisión de producto', 'Reenvasado', 'Historial']) {
      await page.getByRole('button', { name: tab, exact: true }).click()
      await assertNoHorizontalOverflow(width, height)
      if (tab === 'Nueva elaboración') await page.getByRole('button', { name: /1\. Origen/ }).waitFor({ timeout: 5000 })
      if (tab === 'Mercadería reservada') {
        try { await page.getByText(/Las cantidades reservadas están inmovilizadas/).waitFor({ timeout: 10000 }) }
        catch (error) { console.error('Contenido visible en reservas QA:', (await page.locator('body').innerText()).slice(0, 3000), 'URL:', page.url(), 'JS:', pageErrors); await page.screenshot({ path: join(tmpdir(), 'processing-reservations-failure.png'), fullPage: true }); throw error }
      }
      if (tab === 'Revisión de producto') await page.getByText('Revisión física').waitFor({ timeout: 5000 })
      if (tab === 'Reenvasado') await page.getByText('Reenvasado guiado').waitFor({ timeout: 5000 })
      if (tab === 'Historial') await page.getByText('Elaboraciones', { exact: true }).waitFor({ timeout: 5000 })
    }
    await page.screenshot({ path: join(tmpdir(), `sanjose-processing-${width}.png`), fullPage: true })
  }

  await page.getByRole('button', { name: 'Mercadería reservada', exact: true }).click()
  const courtesyCard = page.locator('#reservation-qa-courtesy-reservation')
  await courtesyCard.getByText('QA Producto reservado para cortesía').waitFor({ timeout: 15000 })
  await courtesyCard.getByText('Cantidad original').waitFor()
  await courtesyCard.getByText('Motivo original: Reserva sintética para probar administración').first().waitFor()
  await courtesyCard.getByRole('button', { name: 'Cancelar cortesía y devolver a stock', exact: true }).click()
  const courtesyReleaseDialog = page.getByRole('dialog', { name: 'Resolver reserva de cortesía' })
  await courtesyReleaseDialog.getByText(/Cantidad restante:/).waitFor()
  assert.match(await courtesyReleaseDialog.innerText(), /3(?:[.,]000)? kg/, 'la confirmación identifica los 3 kg que se liberarán')
  await courtesyReleaseDialog.getByPlaceholder('Explica por qué ya no corresponde reservar esta cortesía.').fill('La cortesía ya no corresponde')
  await courtesyReleaseDialog.getByLabel(/Confirmo que el remanente permanece en almacén/).check()
  await courtesyReleaseDialog.getByRole('button', { name: 'Confirmar acción', exact: true }).click()
  await page.getByRole('status').filter({ hasText: 'Cortesía cancelada y remanente devuelto al stock comercial.' }).waitFor({ timeout: 30000 })
  const releasedCourtesy = (await root.collection('distStockReservations').doc('qa-courtesy-reservation').get()).data()
  assert.equal(releasedCourtesy.status, 'released', 'la acción de UI completa la liberación aprobada en servidor')
  assert.equal((await root.collection('distBalances').doc('central__qa-courtesy-product').get()).data().quantity, 10, 'la liberación desde UI no altera existencia física')
  assert.equal((await root.collection('distLots').doc('qa-courtesy-lot').get()).data().processingUnavailable.central.courtesy, 0, 'la UI refresca el agregado de cortesía liberado')
  console.log('PASS Reservas UI: detalle, confirmación explícita y liberación administrativa sin efecto físico')

  await navigateQA('http://127.0.0.1:5174/scripts/processing-ui-harness.html?inventory=1')
  await page.getByRole('heading', { name: 'Inventario' }).waitFor({ timeout: 30000 })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Ver lotes de QA Producto a granel' }).click()
  const inventoryLotsDialog = page.getByRole('dialog', { name: 'Lotes del producto' })
  await inventoryLotsDialog.getByText('Pendiente de reenvasado: 2 kg').waitFor()
  await inventoryLotsDialog.getByText('Inmovilizado para revisión: 1 kg').waitFor()
  for (const width of [320, 360, 390, 414, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: width < 500 ? 820 : 900 })
    await page.waitForTimeout(100)
    const sizes = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth }))
    assert.ok(sizes.document <= sizes.viewport + 1, `Inventario/reservas tiene overflow horizontal a ${width}px: ${JSON.stringify(sizes)}`)
  }
  const repackLotCard = inventoryLotsDialog.locator('article').filter({ hasText: 'QA-ORIGEN-2KG' })
  await repackLotCard.getByRole('button', { name: 'Ver reserva', exact: true }).click()
  await page.locator('#reservation-qa-source-reservation').getByRole('button', { name: 'Ir a reenvasado' }).waitFor()
  assert.equal(await page.locator('#reservation-qa-source-reservation').getByRole('button', { name: 'Liberar reserva', exact: true }).count(), 0, 'reenvasado no ofrece liberación simple')
  console.log('PASS Inventario responsive: detalle por finalidad y navegación desde lote a su reserva exacta')

  // Report fixture exceeds one server page; no business operations are seeded in production.
  const reportSeed = db.batch()
  for (let index = 0; index < 52; index++) {
    const id = `qa-report-${index}`
    const reportBatch = {
      id, operationId: id, restaurantId: 'sanjose', branchId: 'central', schemaVersion: 1,
      status: 'confirmed', processType: 'bagging', processingDate: boliviaDayKey,
      sourceProductId: 'qa-source-product', sourceProductName: `QA report ${index}`, sourceLocation: 'central',
      sourceAllocations: [], inputWeightG: 250, destinations: [{ id: 'finished', kind: 'finished', productId: 'qa-sachet-product', lotId: `${id}-lot`, lotCode: `${id}-lot`, commercialUnit: 'package', commercialQuantity: 1, netWeightG: 250, costCents: 125, sourceAllocations: [] }],
      packagingMaterials: [], costComponents: [], responsibleUid: uid, responsibleName: 'QA report owner', createdAt: date, dayKey: boliviaDayKey, sourceCostCents: 125, auditEventIds: [], reversal: { status: 'blocked', dependencyIds: [], reason: 'fixture' },
    }
    if (index === 51) {
      delete reportBatch.processingDate
      reportBatch.processType = 'repackaging'
      reportBatch.sourceUnitType = 'kg'
      reportBatch.sourceAllocations = [{ lotId: 'qa-free-lot', lotCode: 'QA-LIBRE-1KG', quantity: 0.25, productionCost: 5, expiresOn: safeExpiry }]
      reportBatch.result = { sourceLotId: 'qa-free-lot', openedQuantity: 0.25 }
      delete reportBatch.destinations[0].kind
    }
    reportSeed.set(root.collection('distProcessingBatches').doc(id), reportBatch)
  }
  await reportSeed.commit()
  await Promise.all([
    ['qa-expense-filter-admin', 'administration', 'administration-1', 'QA egreso administración', 11],
    ['qa-expense-filter-indirect', 'indirect', 'indirect-1', 'QA egreso indirecto', 17],
  ].map(([id, group, categoryId, concept, amount]) => root.collection('distExpenses').doc(id).set({
    id, restaurantId: 'sanjose', branchId: 'main', createdAt: date, createdBy: uid, dayKey: boliviaDayKey, schemaVersion: 1,
    operationId: id, group, groupName: group === 'administration' ? 'Gastos de administración' : 'Gastos indirectos', categoryId,
    categoryName: categoryId, economicType: 'operating_expense', affectsOperatingResult: true, classificationStatus: 'reviewed',
    classificationSource: 'admin_review', transactionKind: 'expense', concept, amount, paymentMethod: 'cash', cashPaidAmount: amount,
    routeId: 'administracion', routeName: 'Administración', registeredByUid: uid, registeredByName: 'Administración QA',
  })))
  await navigateQA('http://127.0.0.1:5174/scripts/processing-ui-harness.html')
  await page.getByRole('button', { name: 'Historial', exact: true }).click()
  await page.getByRole('button', { name: 'Reportes', exact: true }).click()
  await page.getByText(/52 filtrados \/ 52 registros cargados/).waitFor({ timeout: 30000 })
  assert.equal(await page.locator('#processing-report-print-root tbody tr').count(), 52)
  assert.doesNotMatch(await page.locator('#processing-report-print-root').innerText(), /NaN/, 'historical repack weights are normalized without invented values')
  const excelDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Excel', exact: true }).click()
  const excelFile = await (await excelDownload).path()
  const { default: ExcelJS } = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(excelFile)
  let exportedRows = 0
  workbook.worksheets[0].eachRow(row => { if (JSON.stringify(row.values).includes('QA report ')) exportedRows++ })
  assert.equal(exportedRows, 52, 'Excel contains both complete Firestore pages')
  const pdfDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'PDF', exact: true }).click()
  const pdfFile = await (await pdfDownload).path()
  const { readFile } = await import('node:fs/promises')
  const pdfBytes = await readFile(pdfFile)
  assert.equal(pdfBytes.subarray(0, 4).toString(), '%PDF')
  assert.ok(pdfBytes.length > 1000)
  await page.evaluate(() => { window.__qaPrinted = false; window.print = () => { window.__qaPrinted = true } })
  await page.getByRole('button', { name: 'Imprimir', exact: true }).click()
  assert.equal(await page.evaluate(() => window.__qaPrinted), true)
  await page.getByRole('button', { name: 'Elaboraciones', exact: true }).first().click()
  console.log('PASS complete 52-record Firestore report including historical repack: screen, real Excel/PDF downloads and print action')

  const releaseUiPrefix = `qa-release-ui-${Date.now().toString(36)}`
  const releaseUiSourceId = `${releaseUiPrefix}-source`
  const releaseUiTargetId = `${releaseUiPrefix}-sachet`
  const releaseUiSourceLotId = `${releaseUiPrefix}-source-lot`
  const releaseUiBatchId = `${releaseUiPrefix}-batch`
  const releaseUiBatchOperationId = `${releaseUiPrefix}-batch-op`
  const releaseUiLotCode = `SJ-${releaseUiPrefix.toUpperCase()}`
  const releaseUiSourceName = `QA Origen de liberación ${releaseUiPrefix}`
  await root.collection('distProducts').doc(releaseUiSourceId).set({ id: releaseUiSourceId, restaurantId: 'sanjose', name: releaseUiSourceName, unitType: 'kg', active: true, productionCost: 5 })
  await root.collection('distProducts').doc(releaseUiTargetId).set({ id: releaseUiTargetId, restaurantId: 'sanjose', name: `QA Sachet liberable ${releaseUiPrefix}`, unitType: 'package', active: true, productionCost: 999 })
  await root.collection('distLots').doc(releaseUiSourceLotId).set({ id: releaseUiSourceLotId, restaurantId: 'sanjose', productId: releaseUiSourceId, productName: releaseUiSourceName, unitType: 'kg', lotCode: `SRC-${releaseUiPrefix}`, manufacturedOn: '2026-10-20', expiresOn: safeExpiry, productionCost: 5, quantities: { central: 1 } })
  await root.collection('distBalances').doc(`central__${releaseUiSourceId}`).set({ id: `central__${releaseUiSourceId}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: releaseUiSourceId, unitType: 'kg', quantity: 1 })
  const releaseUiBatchOperation = root.collection('distOperations').doc(releaseUiBatchOperationId)
  await releaseUiBatchOperation.set({ id: releaseUiBatchOperationId, restaurantId: 'sanjose', createdBy: uid, createdAt: date, type: 'confirmProcessingBatch', status: 'queued', payload: {
    batchId: releaseUiBatchId, processType: 'bagging', sourceProductId: releaseUiSourceId, location: 'central', processingDate: boliviaDayKey, inputWeightG: 1000,
    sourceAllocations: [{ lotId: releaseUiSourceLotId, quantity: 1, measuredNetWeightG: 1000 }],
    destinations: [{ id: 'finished', kind: 'finished', productId: releaseUiTargetId, commercialQuantity: 4, netWeightG: 1000, nominalWeightG: 250, weightBasis: 'measured_total', lotCode: releaseUiLotCode, manufacturedOn: '2026-10-20', packagedOn: boliviaDayKey, expiresOn: safeExpiry }],
    packagingMaterials: [], costComponents: [],
  } })
  const releaseUiBatchResult = await waitForOperation(releaseUiBatchOperation)
  assert.equal(releaseUiBatchResult.status, 'confirmed', `synthetic batch for release UI: ${releaseUiBatchResult.error || ''}`)
  const releaseUiLotId = releaseUiBatchResult.result.derivedLots.find(row => row.destinationKind === 'finished').lotId
  const releaseUiMovementCount = (await root.collection('distStockMovements').get()).size
  await navigateQA('http://127.0.0.1:5174/scripts/processing-ui-harness.html?release=1&role=admin')
  await page.getByLabel('Fundamento de liberación').waitFor({ timeout: 30000 })
  const releaseUiLot = (await root.collection('distLots').doc(releaseUiBatchResult.result.derivedLots.find(row => row.destinationKind === 'finished').lotId).get()).data()
  await page.evaluate(lot => window.__qaUpdateReleaseLot?.(lot), releaseUiLot)
  const releasePanel = page.locator('section').filter({ hasText: `Liberación comercial · ${releaseUiLotCode}` }).last()
  await releasePanel.getByLabel('Fundamento de liberación').fill('Producto apto para despacho y venta')
  const qualityAuthorizationRef = root.collection('distProcessingQualityAuthorizations').doc(uid)
  const savedQualityAuthorization = await qualityAuthorizationRef.get()
  if (savedQualityAuthorization.exists) await qualityAuthorizationRef.delete()
  await releasePanel.getByRole('button', { name: 'Liberar para despacho y venta', exact: true }).click()
  await releasePanel.getByText('Lote liberado para despacho y venta.', { exact: true }).waitFor({ timeout: 30000 })
  assert.doesNotMatch(await releasePanel.innerText(), /autorización vigente de Calidad|Verifica tu autorización de Calidad/i)
  const releasedUiLot = (await root.collection('distLots').doc(releaseUiLotId).get()).data()
  await page.evaluate(lot => window.__qaUpdateReleaseLot?.(lot), releasedUiLot)
  await releasePanel.getByText('Autorizado para uso comercial; se mantienen los controles de inventario y reservas.', { exact: true }).waitFor()
  const releaseUiOperation = (await root.collection('distOperations').where('type', '==', 'releaseProcessingLot').get()).docs.map(row => row.data()).find(row => row.payload.lotId === releaseUiLotId)
  assert.equal(releasedUiLot.processingCommercialRelease.approvedBy, uid)
  assert.equal(releasedUiLot.processingCommercialRelease.reason, 'Producto apto para despacho y venta')
  assert.equal(releaseUiOperation.status, 'confirmed')
  assert.equal(releaseUiOperation.payload.authorizationReference, undefined)
  assert.equal((await qualityAuthorizationRef.get()).exists, false, 'liberación confirmada sin documento de autorización')
  if (savedQualityAuthorization.exists) await qualityAuthorizationRef.set(savedQualityAuthorization.data())
  assert.equal((await root.collection('distStockMovements').get()).size, releaseUiMovementCount, 'la liberación no crea movimientos ni vuelve a descontar inventario')
  console.log('PASS release UI: Administración libera batch existente sin autorización de Calidad; UI confirma y conserva stock/trazabilidad')
  await navigateQA('http://127.0.0.1:5174/scripts/processing-ui-harness.html')
  await page.getByRole('heading', { name: 'Sacheteado y Embolsado' }).waitFor()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Nueva elaboración', exact: true }).click()
  await page.locator('[data-processing-anchor="source-product"]').click()
  await page.getByRole('dialog', { name: 'Seleccionar producto a granel' }).getByText("QA Mortadela a granel", { exact: true }).click()
  await page.getByRole('checkbox', { name: 'Seleccionar lote ORIGEN-QA-CANTIDAD' }).check()
  await page.getByLabel('Kg reales utilizados').fill('99')
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await page.locator('[data-processing-anchor="finished-product"]').first().click()
  await page.getByRole('dialog', { name: 'Seleccionar SKU de destino' }).getByText("QA Mortadela jamonada porcionada 1 kg", { exact: true }).click()
  await page.getByLabel(/Cantidad comercial/).fill('1')
  await page.getByLabel('Peso neto real medido (g)').first().fill('99000')
  await page.getByLabel('Peso nominal (g, informativo)').fill('1000')
  await page.getByLabel('Código de lote físico').fill('QA-CANTIDAD-99')
  await page.locator('[data-processing-anchor="expiry-date"] input[type="date"]').fill('2026-12-31')
  assert.equal(await page.getByText('Inventario que se creará: 1 paquete', { exact: true }).count(), 1, 'la categoría Otros no cambia la unidad package del SKU')
  const quantityWarningText = 'Registraste 1 paquete de 1.000 g, pero el peso neto real total es 99.000 g.'
  await page.getByRole('alert').filter({ hasText: quantityWarningText }).waitFor()
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await page.getByText('Masa conciliada exactamente: 0 g de diferencia.', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Confirmar elaboración', exact: true }).isDisabled(), true, 'la cantidad absurda bloquea confirmación aunque la masa concilie')
  await page.getByText(quantityWarningText, { exact: false }).first().waitFor()
  await page.getByRole('button', { name: '2. Producción', exact: true }).click()
  await page.getByLabel(/Cantidad comercial/).fill('99')
  await page.getByText('Inventario que se creará: 99 paquetes', { exact: true }).waitFor()
  assert.equal(await page.getByRole('alert').filter({ hasText: quantityWarningText }).count(), 0, 'la advertencia desaparece al corregir la cantidad')
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  const resultingInventory = page.locator('[data-processing-anchor="inventory-result"]')
  await resultingInventory.getByText('99 paquetes', { exact: true }).waitFor()
  await resultingInventory.getByText('Peso físico total: 99.000 kg', { exact: true }).waitFor()
  await resultingInventory.getByText('Peso nominal: 1.000 g por paquete', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Confirmar elaboración', exact: true }).isEnabled(), true)
  await page.getByRole('button', { name: 'Confirmar elaboración', exact: true }).click()
  const quantityConfirmation = page.getByText(/^Identificador:/)
  try { await quantityConfirmation.waitFor({ timeout: 30000 }) }
  catch (error) { throw new Error(`La elaboración de cantidad QA no se confirmó. alertas=${JSON.stringify(await page.getByRole('alert').allTextContents())}; status=${JSON.stringify(await page.getByRole('status').allTextContents())}; pantalla=${(await page.locator('#root').innerText()).slice(-2500)}`, { cause: error }) }
  const confirmedBatchId = (await quantityConfirmation.innerText()).match(/Identificador:\s*(\S+)/)?.[1]
  assert.ok(confirmedBatchId, 'el estado identifica la elaboración confirmada por el servidor')
  const quantityBatch = (await root.collection('distProcessingBatches').doc(confirmedBatchId).get()).data()
  assert.ok(quantityBatch, 'elaboración sintética confirmada por el servidor')
  assert.equal(quantityBatch.destinations.find(row => row.kind === 'finished').commercialQuantity, 99)
  assert.equal(quantityBatch.destinations.find(row => row.kind === 'finished').commercialUnit, 'package')
  const quantityOutput = quantityBatch.result.derivedLots.find(row => row.destinationKind === 'finished')
  const quantityLot = (await root.collection('distLots').doc(quantityOutput.lotId).get()).data()
  assert.equal(quantityLot.quantities.central, 99)
  assert.equal(quantityLot.processingPhysicalWeightGRemaining, 99000)
  assert.equal(quantityLot.processingPackageWeightLedger.packageCount, 99)
  assert.equal(quantityLot.processingPackageWeightLedger.measuredNetWeightG, 99000)
  assert.equal((await root.collection('distBalances').doc('central__qa-quantity-target').get()).data().quantity, 99)
  assert.equal((await root.collection('distProducts').doc('qa-quantity-target').get()).data().category, 'Otros')
  console.log('PASS Cantidad comercial: UI bloquea 1 paquete/99.000 g; al corregir a 99 crea 99 paquetes con 99.000 g, aunque category=Otros')

  await page.setViewportSize({ width: 360, height: 800 })
  await page.getByRole('button', { name: 'Nueva elaboración', exact: true }).click()
  const walkthroughDraftKey = `sanjose_processing_draft_v1:${uid}`
  const walkthroughDraftBefore = await page.evaluate(key => localStorage.getItem(key), walkthroughDraftKey)
  const operationsBeforeWalkthrough = (await root.collection('distOperations').get()).size
  await page.getByRole('button', { name: 'Tutorial · Nueva elaboración', exact: true }).click()
  const walkthrough = page.getByRole('dialog', { name: /Tutorial de sacheteado/ })
  await walkthrough.waitFor()
  assert.match(await walkthrough.innerText(), /Paso 1 de 20/i)
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click()
  await walkthrough.getByRole('button', { name: 'Anterior', exact: true }).click()
  assert.match(await walkthrough.innerText(), /Paso 1 de 20/i, 'Anterior vuelve al paso previo')
  for (const [width, height] of [[320, 740], [360, 800], [390, 844], [414, 896], [768, 1024], [1280, 900], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(500)
    const bounds = await walkthrough.boundingBox()
    assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= height + 1, `tooltip dentro de viewport ${width}x${height}: ${JSON.stringify(bounds)}`)
    assert.equal(await page.locator('[data-processing-arrow="true"]').count(), 1, `flecha de anclaje visible en ${width}px`)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  const walkthroughTitles = ['Producto a granel', 'Lote de origen', 'Kg reales utilizados', 'Fecha del proceso', 'Destino físico', 'SKU terminado existente', 'Cantidad comercial', 'Peso neto real medido (g)', 'Peso nominal informativo', 'Código de lote', 'Fecha de elaboración', 'Fecha de embolsado', 'Fecha de vencimiento', 'Base del peso real', 'Descarte físico real', 'Materiales', 'Notas', 'Guardar borrador', 'Resumen final', 'Confirmar elaboración']
  for (let index = 0; index < walkthroughTitles.length; index++) {
    console.log(`QA walkthrough step ${index + 1}: ${walkthroughTitles[index]}`)
    assert.match(await walkthrough.innerText(), new RegExp(`Paso ${index + 1} de 20`, 'i'))
    assert.ok((await walkthrough.getByRole('heading', { name: walkthroughTitles[index], exact: true }).count()) === 1, `contenido del paso ${index + 1}: ${walkthroughTitles[index]}`)
    const targetName = ['source-product','source-product','source-product','processing-date','destination-kind','finished-product','commercial-quantity','net-weight','nominal-weight','lot-code','manufactured-date','packaged-date','expiry-date','net-weight','destination-kind','materials','notes','save-draft','summary-metrics','confirm'][index]
    const target = page.locator(`[data-processing-anchor="${targetName}"]`).first()
    assert.ok(await target.count(), `anchor ${targetName} del paso ${index + 1} está presente; contenido: ${(await page.locator('#root').innerText()).slice(-900)}`)
    const box = await target.boundingBox()
    assert.ok(box, `anchor del paso ${index + 1} existe`)
    const arrow = page.locator('[data-processing-arrow="true"]')
    await arrow.waitFor({ state: 'attached', timeout: 4000 }).catch(() => { throw new Error(`no se posicionó flecha para paso ${index + 1} anchor ${targetName}`) })
    const arrowEnd = await arrow.getAttribute('d')
    const end = arrowEnd.match(/L ([\d.]+) ([\d.]+)$/)
    assert.ok(end && Math.abs(Number(end[1]) - (box.x + box.width / 2)) < 2 && Math.abs(Number(end[2]) - (box.y + box.height / 2)) < 2, `la flecha apunta al centro del anchor del paso ${index + 1}`)
    if (index < walkthroughTitles.length - 1) {
      await page.getByRole('button', { name: 'Siguiente', exact: true }).click()
      await page.waitForTimeout(800)
    }
  }
  await page.getByRole('button', { name: 'Cerrar tutorial' }).click()
  assert.equal(await walkthrough.count(), 0, 'Cerrar elimina el walkthrough')
  await page.getByRole('button', { name: 'Tutorial · Nueva elaboración', exact: true }).click()
  assert.match(await page.getByRole('dialog', { name: /Tutorial de sacheteado/ }).innerText(), /Paso 1 de 20/i, 'el tutorial se puede reabrir desde el inicio')
  await page.locator('[data-processing-anchor="source-product"]').waitFor()
  await page.getByRole('button', { name: 'Cerrar tutorial' }).click()
  assert.equal(await page.evaluate(key => localStorage.getItem(key), walkthroughDraftKey), walkthroughDraftBefore, 'el tutorial no cambia ningún valor del borrador local')
  assert.equal((await root.collection('distOperations').get()).size, operationsBeforeWalkthrough, 'el tutorial no crea operaciones ni confirma movimientos')
  console.log('PASS: walkthrough interactivo de 20 pasos; navegación, anchors, flecha, scroll y tooltips dentro de 320/360/390/414/768/1440 px; no cambia borrador ni crea operaciones')

  await page.locator('[data-processing-anchor="source-product"]').click()
  await page.getByRole('dialog', { name: 'Seleccionar producto a granel' }).getByText("QA Producto a granel", { exact: true }).click()
  await page.getByRole('checkbox', { name: 'Seleccionar lote QA-LIBRE-1KG' }).check()
  await page.getByLabel('Kg reales utilizados').fill('41.05')
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await page.locator('[data-processing-anchor="finished-product"]').first().click()
  const weightDestination = page.getByRole('dialog', { name: 'Seleccionar SKU de destino' })
  await weightDestination.getByPlaceholder('Buscar...').fill('QA Sachet')
  try { await weightDestination.getByRole('button', { name: /QA Sachet 1 kg/i }).click({ timeout: 8000 }) }
  catch (error) { throw new Error('Opciones de SKU: ' + (await weightDestination.innerText()), { cause: error }) }
  await page.getByLabel(/Cantidad comercial/).fill('40')
  await page.getByLabel('Peso neto real medido (g)').first().fill('40500')
  await page.getByLabel('Peso nominal (g, informativo)').fill('1000')
  const nominalSummary = page.getByLabel('Resumen de peso nominal, real y merma por sobrepeso')
  await nominalSummary.waitFor()
  assert.match(await nominalSummary.innerText(), /40 paquetes × 1\.000 g nominales = 40\.000 g de peso nominal total/)
  assert.match(await nominalSummary.innerText(), /Peso neto real: 40\.500 g/)
  assert.match(await nominalSummary.innerText(), /Sobrepeso no cobrado \/ merma incluida en sachets: 500 g/)
  assert.match(await nominalSummary.innerText(), /no es descarte físico/)
  await page.getByRole('button', { name: 'Añadir salida' }).click()
  await page.locator('[data-processing-anchor="destination-kind"]').nth(1).selectOption('discard')
  await page.getByLabel('Peso neto real medido (g)').nth(1).fill('550')
  await page.getByLabel('Motivo / condición').fill('QA descarte real medido de 550 g')
  for (const width of [320, 360, 375, 390, 414]) await assertNoHorizontalOverflow(width, 800)
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  const processingReview = page.getByText('Peso del proceso pendiente de asignar', { exact: true })
  await processingReview.waitFor()
  assert.match(await page.locator('#root').innerText(), /Merma por sobrepeso no cobrado, incluida en sachets: 500 g/)
  assert.match(await page.locator('#root').innerText(), /Descarte físico real: 550 g/)
  assert.match(await page.locator('#root').innerText(), /Merma total informativa: 1\.050 g/)
  assert.match(await page.locator('#root').innerText(), /no genera descuentos ni costos adicionales/)
  await page.getByText('Masa conciliada exactamente: 0 g de diferencia.', { exact: true }).waitFor()
  assert.equal((await root.collection('distOperations').get()).size, operationsBeforeWalkthrough, 'la vista del resumen no confirma ni crea operaciones')
  console.log('PASS: Playwright UI 41.050/40.500/550 g; sobrepeso 500 g y merma informativa 1.050 g se separan de la masa y no crean operaciones')
  await page.getByRole('button', { name: '1. Origen', exact: true }).click()
  if (process.env.SANJOSE_WALKTHROUGH_ONLY !== 'true') {
  await page.locator('[data-processing-anchor="source-product"]').click()
  await page.getByRole('dialog', { name: 'Seleccionar producto a granel' }).getByText("QA Producto a granel", { exact: true }).click()
  await page.getByRole('checkbox', { name: 'Seleccionar lote QA-LIBRE-1KG' }).check()
  const mobileKgInput = page.getByLabel('Kg reales utilizados')
  assert.equal(await mobileKgInput.getAttribute('inputmode'), 'decimal', 'el campo de kilogramos solicita teclado decimal en Android')
  await mobileKgInput.fill('0.5')
  await assertNoHorizontalOverflow(360, 800)
  await page.screenshot({ path: join(tmpdir(), 'sanjose-processing-360-form.png'), fullPage: true })

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Revisión de producto', exact: true }).click()
  await page.getByLabel('Reserva para revisar').selectOption('qa-source-reservation')
  await page.getByPlaceholder('Describe lo observado; separa peso asignado y medido.').fill('Borrador conservado del lote de 2 kg')
  await page.getByPlaceholder('Motivo de la revisión o solicitud').fill('Revisión de origen A')
  await page.getByLabel('Reserva para revisar').selectOption('qa-other-reservation')
  assert.equal(await page.getByPlaceholder('Describe lo observado; separa peso asignado y medido.').inputValue(), '', 'cambiar de lote no mezcla observaciones')
  await page.getByLabel('Reserva para revisar').selectOption('qa-source-reservation')
  assert.equal(await page.getByPlaceholder('Describe lo observado; separa peso asignado y medido.').inputValue(), 'Borrador conservado del lote de 2 kg', 'al volver se recupera el borrador propio')
  await page.getByLabel('Acción').selectOption('start_review')
  const reviewDraftKey = 'sanjose_processing_review_draft_v1:' + uid + ':qa-source-reservation'
  const originalReviewDraft = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), reviewDraftKey)
  assert.ok(originalReviewDraft?.operationId)
  const lostOperationId = originalReviewDraft.operationId
  let operationWriteWasCommitted = false
  let connectionDroppedAfterCommit = false
  let faultInjectionArmed = false
  await page.route('**/google.firestore.v1.Firestore/**', async route => {
    const request = route.request()
    const url = request.url()
    const decodedBody = decodeURIComponent(request.postData() || '')
    const isLostOperationWrite = request.method() === 'POST' && url.includes('/Write/channel') && decodedBody.includes(lostOperationId) && decodedBody.includes('distOperations')
    if (faultInjectionArmed && isLostOperationWrite) {
      if (operationWriteWasCommitted) {
        // Block the SDK retry so it cannot overwrite the already-confirmed
        // operation while the explicit getDocFromServer recovery is tested.
        await route.abort('failed')
        return
      }
      const response = await route.fetch()
      assert.equal(response.status(), 200, 'el Emulator persiste la operación antes de perderse la respuesta')
      operationWriteWasCommitted = true
      for (const sid of channelSessions) interruptedSessions.add(sid)
      await page.context().setOffline(true)
      connectionDroppedAfterCommit = true
      await route.abort('failed')
      return
    }
    await route.continue()
  })
  faultInjectionArmed = true
  await page.getByRole('button', { name: 'Registrar revisión' }).click()
  await page.getByText('Resultado pendiente de comprobación.').waitFor({ timeout: 90000 })
  assert.equal(operationWriteWasCommitted, true, 'se confirmó la escritura en Emulator')
  assert.equal(connectionDroppedAfterCommit, true, 'la conexión se interrumpió tras persistir la operación')
  const draftDuringUnknown = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), reviewDraftKey)
  assert.equal(draftDuringUnknown.operationId, lostOperationId, 'el ID se conserva mientras el resultado es desconocido')
  assert.equal(draftDuringUnknown.observations, 'Borrador conservado del lote de 2 kg', 'se conservan las observaciones')
  assert.equal(await page.getByPlaceholder('Describe lo observado; separa peso asignado y medido.').isDisabled(), true)
  await page.context().setOffline(false)
  await page.unroute('**/google.firestore.v1.Firestore/**')
  let confirmedAfterReconnect = false
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const snapshot = await root.collection('distOperations').doc(lostOperationId).get()
    if (snapshot.data()?.status === 'confirmed') {
      await new Promise(resolve => setTimeout(resolve, 750))
      if ((await root.collection('distOperations').doc(lostOperationId).get()).data()?.status === 'confirmed') { confirmedAfterReconnect = true; break }
    }
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  assert.equal(confirmedAfterReconnect, true, 'el servidor terminó la única operación persistida después del reintento de red')
  const checkStatusButton = page.getByRole('button', { name: 'Comprobar estado de la revisión' })
  if (await checkStatusButton.isVisible().catch(() => false)) await checkStatusButton.click()
  try { await page.getByText('Revisión registrada. La reserva, el inventario, los costos y el Kardex no se modificaron.').waitFor({ timeout: 30000 }) }
  catch (error) { console.error('No se recuperó confirmación:', { operation: (await root.collection('distOperations').doc(lostOperationId).get()).data(), text: await page.locator('body').innerText(), draft: await page.evaluate(key => localStorage.getItem(key), reviewDraftKey), pageErrors }); throw error }
  const lostOperation = (await root.collection('distOperations').doc(lostOperationId).get()).data()
  assert.equal(lostOperation.status, 'confirmed')
  assert.equal(lostOperation.type, 'recordProcessingReview')
  assert.equal(lostOperation.payload.observations, 'Borrador conservado del lote de 2 kg')
  const lostReviewId = lostOperation.result.reviewId
  assert.ok(lostReviewId)
  assert.equal((await root.collection('distProcessingReviews').doc(lostReviewId).get()).exists, true)

  // Un rechazo definitivo corregido crea otro ID; el primer intento permanece rechazado.
  await page.getByLabel('Reserva para revisar').selectOption('qa-other-reservation')
  await page.getByPlaceholder('Describe lo observado; separa peso asignado y medido.').fill('Observación corregida luego del rechazo')
  await page.getByPlaceholder('Motivo de la revisión o solicitud').fill('Motivo corregido')
  await page.getByLabel('Acción').selectOption('start_review')
  const rejectedDraftKey = 'sanjose_processing_review_draft_v1:' + uid + ':qa-other-reservation'
  const rejectedOperationId = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null')?.operationId, rejectedDraftKey)
  await page.getByRole('button', { name: 'Registrar revisión' }).click()
  await page.getByText('La operación fue rechazada. Corrige un dato para iniciar un intento nuevo; las observaciones permanecen guardadas.').waitFor({ timeout: 30000 })
  assert.equal((await root.collection('distOperations').doc(rejectedOperationId).get()).data().status, 'rejected')
  await page.getByPlaceholder('Motivo de la revisión o solicitud').fill('Motivo corregido para reintento')
  await page.getByLabel('Acción').selectOption('record_observation')
  const retryOperationId = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null')?.operationId, rejectedDraftKey)
  assert.notEqual(retryOperationId, rejectedOperationId, 'un rechazo definitivo corregido utiliza un ID nuevo')
  await page.getByRole('button', { name: 'Registrar revisión' }).click()
  await page.getByText('Revisión registrada. La reserva, el inventario, los costos y el Kardex no se modificaron.').waitFor({ timeout: 30000 })
  assert.equal((await root.collection('distOperations').doc(retryOperationId).get()).data().status, 'confirmed')

  const lotAfterStart = (await root.collection('distLots').doc('qa-source-lot').get()).data()
  const revision = lotAfterStart.processingReview.revision
  const caseId = lotAfterStart.processingReview.caseId
  const evidenceId = 'qa-ui-verified-evidence'
  await root.collection('distProcessingEvidence').doc(evidenceId).set({ id: evidenceId, restaurantId: 'sanjose', status: 'verified', evidenceType: 'measurement_record', lotId: 'qa-source-lot', reservationId: 'qa-source-reservation', reviewCaseId: caseId, reviewRevision: revision, location: 'central', uploadedBy: uid, recordedAt: new Date().toISOString(), bucket: 'qa-fixture', objectPath: 'processing-evidence/sanjose/ui-fixture/qa-source-lot.pdf', objectGeneration: '1', sha256: 'c'.repeat(64), byteSize: 512, contentType: 'application/pdf', viewers: [uid], verificationMethod: 'emulator_fixture', objectExists: true })
  await page.evaluate(lot => window.__qaUpdateSourceLot?.(lot), lotAfterStart)

  await page.getByLabel('Reserva para revisar').selectOption('qa-other-reservation')
  await page.getByLabel('Reserva para revisar').selectOption('qa-source-reservation')
  await page.waitForTimeout(200)
  await page.getByLabel('Reserva para revisar').selectOption('qa-source-reservation')
  await page.getByLabel('Acción').selectOption('authorize_repack')
  await page.getByLabel('Condición del envase').selectOption('no_package')
  await page.getByLabel('Estado observado del alimento').selectOption('apparently_apt')
  await page.getByLabel('Peso físico medido (g)').fill('2000')
  await page.getByPlaceholder('Describe lo observado; separa peso asignado y medido.').fill('Producto apto; peso medido 2000 g en UI QA')
  await page.getByPlaceholder('Motivo de la revisión o solicitud').fill('Autorización sintética de reenvasado QA')
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Registrar revisión' }).click()
  await page.getByText('Revisión registrada. La reserva, el inventario, los costos y el Kardex no se modificaron.').waitFor({ timeout: 30000 })
  const lotAfterAuthorization = (await root.collection('distLots').doc('qa-source-lot').get()).data()
  assert.equal(lotAfterAuthorization.processingReview.status, 'authorized_for_repack')
  await page.evaluate(lot => window.__qaUpdateSourceLot?.(lot), lotAfterAuthorization)

  await page.getByRole('button', { name: 'Reenvasado', exact: true }).click()
  await page.getByLabel('Origen autorizado').selectOption('qa-source-reservation')
  await page.getByRole('button', { name: 'Siguiente' }).click()
  await page.getByLabel('Peso neto medido al abrir (g)').fill('2000')
  await page.getByRole('button', { name: 'Siguiente' }).click()
  const output = page.locator('article').filter({ has: page.getByLabel('SKU de salida') }).first()
  await page.getByLabel('SKU de salida').selectOption('qa-sachet-product')
  await page.getByLabel('Cantidad comercial (package)').fill('8')
  await page.getByLabel('Peso neto real (g)').fill('2000')
  await page.getByLabel('Código de lote').fill('QA-SACHET-8-UI')
  await page.getByLabel('Fecha de reenvasado').fill('2026-10-29')
  await page.getByLabel('Vencimiento').fill(safeExpiry)
  await page.getByRole('button', { name: 'Siguiente' }).click()
  await page.getByLabel('Motivo del reenvasado').fill('Flujo completo visual sintético: 2 kg en 8 sachets')
  await page.getByRole('button', { name: 'Siguiente' }).click()
  await page.getByLabel('Motivo y observación de confirmación').fill('Confirmación E2E exclusiva del Emulator')
  await page.getByRole('button', { name: 'Confirmar reenvasado en QA' }).click()
  await page.getByText('Reenvasado confirmado por el servidor de QA. Las nuevas presentaciones siguen bloqueadas para venta.').waitFor({ timeout: 30000 })

  const reservation = (await root.collection('distStockReservations').doc('qa-source-reservation').get()).data()
  const sourceBalance = (await root.collection('distBalances').doc('central__qa-source-product').get()).data()
  const targetBalance = (await root.collection('distBalances').doc('central__qa-sachet-product').get()).data()
  assert.equal(reservation.remainingQuantity, 0)
  assert.equal(sourceBalance.quantity, 2)
  assert.equal(targetBalance.quantity, 8)
  assert.equal(pageErrors.length, 0, `errores JS: ${pageErrors.join('; ')}`)

  await page.getByRole('button', { name: 'Historial', exact: true }).click()
  await page.getByRole('button', { name: 'Reenvasados', exact: true }).click()
  await page.getByText(/Reenvasado de QA Producto a granel/).waitFor({ timeout: 30000 })
  await page.getByText(/QA-SACHET-8-UI/).waitFor()

  // La evaluación documenta una propuesta de destino, sin alterar inventario ni costo.
  const assessmentEvidenceId = 'qa-disposition-evidence'
  const assessmentLotForUi = (await root.collection('distLots').doc('qa-assessment-lot').get()).data()
  await page.evaluate(lot => window.__qaUpdateAssessmentLot?.(lot), assessmentLotForUi)
  await page.getByRole('button', { name: 'Revisión de producto', exact: true }).click()
  await page.getByLabel('Reserva para revisar').selectOption('qa-assessment-reservation')
  await page.getByText('Lote QA-ASSESSMENT · Almacén central').waitFor({ timeout: 10000 })
  await page.getByLabel('Acción').selectOption('record_disposition_assessment')
  await page.getByLabel('Evaluación de Calidad').selectOption('partially_recoverable')
  await page.getByLabel('Peso físico medido (g)').fill('470')
  await page.getByLabel('Gramos recuperables propuestos').fill('300')
  await page.getByLabel('Gramos de descarte pendientes').fill('170')
  await page.getByPlaceholder('Describe lo observado; separa peso asignado y medido.').fill('Medición de cuarentena ingresada en la interfaz de QA')
  await page.getByPlaceholder('Motivo de la revisión o solicitud').fill('Registrar propuesta sin modificar inventario')
  await page.locator('label').filter({ hasText: assessmentEvidenceId }).locator('input[type="checkbox"]').check()
  await page.getByRole('button', { name: 'Registrar revisión' }).click()
  try { await page.getByText(/parcialmente recuperable propuesto/).waitFor({ timeout: 30000 }) }
  catch (error) {
    console.error('QA assessment lot state:', JSON.stringify((await root.collection('distLots').doc('qa-assessment-lot').get()).data()?.processingReview))
    console.error('QA assessment UI:', (await page.locator('body').innerText()).slice(-2200))
    throw error
  }
  const assessmentLotAfter = (await root.collection('distLots').doc('qa-assessment-lot').get()).data()
  assert.equal(assessmentLotAfter.processingReview.status, 'pending_economic_disposition')
  assert.equal(assessmentLotAfter.quantities.central, 2)
  assert.equal((await root.collection('distStockReservations').doc('qa-assessment-reservation').get()).data().remainingQuantity, 2)
  assert.equal((await root.collection('distBalances').doc('central__qa-assessment-product').get()).data().quantity, 2)
  assert.equal((await root.collection('distStockMovements').where('productId', '==', 'qa-assessment-product').get()).size, 0)

  // Navegación habitual de DistributionApp con cuentas ficticias autenticadas en Emulator.
  await navigateQA('http://127.0.0.1:5174/scripts/processing-ui-harness.html?app=1&role=admin')
  await page.getByRole('button', { name: 'Sacheteado y Embolsado' }).waitFor({ timeout: 30000 })
  await page.getByRole('button', { name: 'Sacheteado y Embolsado' }).click()
  await page.getByRole('heading', { name: 'Sacheteado y Embolsado' }).waitFor()
  await page.getByText('QA-LIBRE-1KG').click()
  const fullAppQuantity = page.getByLabel('Kg reales utilizados')
  try { await fullAppQuantity.fill('0.5') }
  catch (error) { console.error('Formulario de elaboración no visible en navegación app completa:', { text: await page.locator('body').innerText(), pageErrors }); throw error }
  await page.getByRole('button', { name: 'Inventario', exact: true }).click()
  await page.getByText('Inventario').first().waitFor()
  await page.getByRole('button', { name: 'Sacheteado y Embolsado' }).click()
  await page.getByText('QA-LIBRE-1KG').waitFor()
  assert.equal(await page.getByLabel('Kg reales utilizados').inputValue(), '0.5', 'navegar a otro módulo y volver conserva el borrador')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Egresos', exact: true }).click()
  await page.getByRole('heading', { name: 'Egresos', exact: true }).waitFor()
  const expenseSelects = page.locator('select')
  assert.ok(await expenseSelects.count() >= 6, `controles de filtro presentes en Egresos: ${(await page.locator('body').innerText()).slice(-1600)}`)
  const expenseOrigin = expenseSelects.nth(0)
  const expenseGroup = expenseSelects.nth(1)
  const expenseCategory = expenseSelects.nth(2)
  const expenseStatus = expenseSelects.nth(3)
  const expensePayment = expenseSelects.nth(4)
  const expenseSearch = page.getByPlaceholder('Concepto u observación')
  const categoryOptionValues = () => expenseCategory.locator('option').evaluateAll(options => options.map(option => option.value))
  for (const [width, height] of [[375, 812], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    const weekPreset = page.getByRole('button', { name: 'Semana', exact: true })
    await weekPreset.click()
    const weekPresetClass = await weekPreset.getAttribute('class')
    await expenseGroup.selectOption('administration')
    assert.ok((await categoryOptionValues()).every(value => value === 'all' || value.startsWith('administration-')), `a ${width}px el selector limita categorías al grupo de Administración`)
    await expenseOrigin.selectOption('administracion')
    await expensePayment.selectOption('cash')
    await expenseStatus.selectOption('all')
    await expenseCategory.selectOption('all')
    await expenseSearch.fill('QA egreso administración')
    await page.getByText('QA egreso administración').waitFor()
    assert.equal(await page.getByText('QA egreso indirecto').count(), 0, `a ${width}px el resultado coincide con el grupo seleccionado`)
    await expenseCategory.selectOption('administration-1')
    await expenseGroup.selectOption('indirect')
    assert.equal(await expenseCategory.inputValue(), 'all', `a ${width}px una categoría de otro grupo vuelve a Todas las categorías`)
    assert.ok((await categoryOptionValues()).every(value => value === 'all' || value.startsWith('indirect-')), `a ${width}px cambiar de grupo actualiza las opciones inmediatamente`)
    assert.equal(await expenseOrigin.inputValue(), 'administracion', 'cambiar grupo conserva origen')
    assert.equal(await expensePayment.inputValue(), 'cash', 'cambiar grupo conserva forma de pago')
    assert.equal(await expenseStatus.inputValue(), 'all', 'cambiar grupo conserva estado')
    assert.equal(await expenseSearch.inputValue(), 'QA egreso administración', 'cambiar grupo conserva búsqueda')
    assert.equal(await weekPreset.getAttribute('class'), weekPresetClass, 'cambiar grupo conserva el período por fecha')
    await expenseSearch.fill('')
    await expenseCategory.selectOption('all')
    await page.getByText('QA egreso indirecto').waitFor()
    assert.equal(await page.getByText('QA egreso administración').count(), 0, `a ${width}px el resultado coincide con el segundo grupo`)
    await expenseGroup.selectOption('all')
    assert.ok((await categoryOptionValues()).includes('administration-1') && (await categoryOptionValues()).includes('indirect-1'), 'Todos los grupos muestra ambas categorías')
    await expenseCategory.selectOption('all')
    await page.getByText('QA egreso administración').waitFor()
    await page.getByText('QA egreso indirecto').waitFor()
    const viewport = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }))
    assert.ok(viewport.scroll <= viewport.client + 1, `el panel Egresos no desborda a ${width}px: ${JSON.stringify(viewport)}`)
  }
  await page.getByRole('button', { name: 'Cuentas por pagar', exact: true }).click()
  await page.getByRole('heading', { name: 'Cuentas por pagar', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Proveedores', exact: true }).click()
  await page.getByRole('heading', { name: 'Proveedores', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Nuevo proveedor', exact: true }).click()
  await page.getByLabel(/Nombre comercial/).fill('QA proveedor UI')
  await page.getByLabel('Razón social', { exact: true }).fill('QA proveedor UI SRL')
  await page.getByLabel('NIT', { exact: true }).fill('0012345')
  await page.getByLabel('Dirección', { exact: true }).fill('Dirección de prueba Emulator')
  await page.getByLabel('Correo electrónico', { exact: true }).fill('qa-proveedor@example.test')
  await page.getByRole('button', { name: 'Guardar proveedor', exact: true }).click()
  await page.getByText('0012345', { exact: true }).waitFor({ timeout: 30000 })
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Desactivar', exact: true }).click()
  await page.getByText('Inactivo', { exact: true }).last().waitFor({ timeout: 30000 })
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Reactivar', exact: true }).click()
  await page.getByText('Activo', { exact: true }).last().waitFor({ timeout: 30000 })
  await page.locator('[role="dialog"][aria-label="Proveedores"]').getByRole('button', { name: 'Cerrar', exact: true }).last().click()
  // El título del formulario fue actualizado a «Registrar compra a proveedor»;
  // conservar el recorrido con el nombre visible actual, sin cambiar Compras.
  await page.getByRole('button', { name: 'Registrar compra a proveedor', exact: true }).click()
  await page.getByLabel('Tipo de comprobante').selectOption('invoice')
  await page.getByLabel('Número de comprobante').fill('0007-A')
  assert.equal(await page.getByLabel('Número de comprobante').inputValue(), '0007-A', 'el formulario de compra conserva ceros iniciales y series en el comprobante')
  assert.equal(pageErrors.length, 0, 'la navegación habitual admin no genera errores JavaScript')

  const boliviaDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  await page.addInitScript(key => localStorage.setItem(key, 'ok'), 'sanjose_warehouse_shift_' + boliviaDay)
  await navigateQA('http://127.0.0.1:5174/scripts/processing-ui-harness.html?app=1&role=warehouse')
  await page.getByRole('button', { name: 'Sacheteado y Embolsado' }).waitFor({ timeout: 30000 })
  await page.getByRole('button', { name: 'Sacheteado y Embolsado' }).click()
  await page.getByText('Almacén asignado:').waitFor()
  await page.getByRole('button', { name: 'Mercadería reservada' }).click()
  await page.getByText('QA-ALMACEN-PROPIO').waitFor({ timeout: 30000 })
  assert.equal(await page.getByText('QA-OTRO-ALMACEN').count(), 0, 'Almacén solo consulta la reserva de su ubicación asignada')

  await navigateQA('http://127.0.0.1:5174/scripts/processing-ui-harness.html?app=1&role=distributor')
  await page.getByRole('heading', { name: /Embutidos San José/ }).waitFor({ timeout: 30000 })
  assert.equal(await page.getByRole('button', { name: 'Sacheteado y Embolsado' }).count(), 0, 'el distribuidor no ve el módulo en la navegación habitual')
  assert.equal(pageErrors.length, 0, 'los recorridos por rol no generan errores JavaScript')

  // Anulación y reembolso QR enteros desde SellView, verificando cada tamaño.
  await navigateQA('http://127.0.0.1:5174/scripts/processing-ui-harness.html?sell=1')
  await page.getByRole('button', { name: 'Historial' }).waitFor({ timeout: 30000 })
  await page.getByRole('button', { name: 'Historial' }).click()
  const saleCard = page.locator('article').filter({ hasText: 'QA Sachet anulación QR' }).first()
  await saleCard.getByRole('button', { name: 'Anular' }).waitFor({ timeout: 30000 })
  await saleCard.getByRole('button', { name: 'Anular' }).click()
  await page.getByRole('heading', { name: 'Anular venta completa' }).waitFor()
  const assertVoidNoHorizontalOverflow = async (width, height) => {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(150)
    const sizes = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth }))
    assert.ok(sizes.document <= sizes.viewport + 1, `overflow horizontal en modal de anulación a ${width}px: ${JSON.stringify(sizes)}`)
  }
  for (const [width, height] of [[320, 740], [360, 800], [375, 812], [390, 844], [414, 896], [768, 1024], [1280, 900], [1440, 900]]) {
    await assertVoidNoHorizontalOverflow(width, height)
    await page.getByLabel('Qué ocurrió con esta venta').selectOption('recorded_in_error_never_delivered')
    await page.getByPlaceholder('Ej.: venta registrada por error; la mercadería no fue entregada').fill('Venta de QA registrada por error; paquete quedó bajo custodia')
    await page.locator('label').filter({ hasText: 'Administración verificó físicamente los paquetes en Almacén central' }).locator('input[type="checkbox"]').check()
    await page.locator('label').filter({ hasText: 'Confirmo que se devolvieron Bs 45.00 por QR' }).locator('input[type="checkbox"]').check()
    await page.getByLabel('Referencia bancaria de devolución QR').fill('QA-QR-OUT-2026-001')
    await page.screenshot({ path: join(tmpdir(), `sanjose-qr-void-${width}.png`), fullPage: true })
    if (width !== 1440) {
      await page.getByLabel('Qué ocurrió con esta venta').selectOption('')
      await page.getByPlaceholder('Ej.: venta registrada por error; la mercadería no fue entregada').fill('')
      await page.locator('label').filter({ hasText: 'Administración verificó físicamente los paquetes en Almacén central' }).locator('input[type="checkbox"]').uncheck()
      await page.locator('label').filter({ hasText: 'Confirmo que se devolvieron Bs 45.00 por QR' }).locator('input[type="checkbox"]').uncheck()
      await page.getByLabel('Referencia bancaria de devolución QR').fill('')
    }
  }
  const confirmVoidButton = page.getByRole('button', { name: 'Confirmar anulación' })
  assert.equal(await confirmVoidButton.isEnabled(), true, 'la interfaz permite confirmar tras completar custodia y reembolso QR')
  await confirmVoidButton.click()
  await page.getByText('Venta anulada correctamente. Los productos volvieron al stock de origen.').waitFor({ timeout: 30000 })
  const finalSale = (await root.collection('distSales').doc(voidSaleOperationId).get()).data()
  const refund = (await root.collection('distClaims').where('saleId', '==', voidSaleOperationId).get()).docs.map(doc => doc.data()).find(row => row.isDerivedSaleVoid)
  const voidMovements = (await root.collection('distStockMovements').where('saleId', '==', voidSaleOperationId).get()).docs.map(doc => doc.data()).filter(row => row.type === 'sale_void')
  const finalVoidLot = (await root.collection('distLots').doc(voidLotId).get()).data()
  assert.ok(finalSale.voidedAt, 'la venta se anuló desde la interfaz')
  assert.equal(refund.qrOut, 45, 'el reembolso QR quedó auditado una sola vez')
  assert.equal(refund.qrRefundReference, 'QA-QR-OUT-2026-001')
  assert.equal(finalVoidLot.quantities.central, 1, 'se restauró exactamente un paquete bajo custodia')
  assert.equal(finalVoidLot.processingPhysicalWeightGRemaining, 250, 'se restauraron exactamente los 250 g históricos')
  assert.equal(finalVoidLot.processingCostCentsRemaining, 125, 'se restauraron exactamente los 125 centavos históricos')
  assert.equal(voidMovements.length, 1, 'se registró un solo movimiento de restitución')
  assert.equal(pageErrors.length, 0, `errores JavaScript del recorrido QR: ${pageErrors.join('; ')}`)
  console.log(`PASS: Playwright ${process.env.SANJOSE_UI_ENGINE === 'webkit' ? 'WebKit' : 'Chromium'} + Functions/Firestore/Auth Emulator; sacheteado y anulación/reembolso QR revisados en 320, 360, 375, 390, 414, 768 y 1440 px; un paquete, 250 g y 125 centavos restaurados una sola vez. Capturas sintéticas guardadas en ${tmpdir()}`)
  }
} finally {
  await browser?.close()
  vite.kill('SIGTERM')
  await app.delete()
}
