// Prueba E2E de navegador (Playwright + Vite + Firebase Emulator) para continuación de lotes y compatibilidad de productos.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from '@playwright/test'

process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085'
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9095'
const req = createRequire(new URL('../../functions/package.json', import.meta.url))
const { initializeApp } = req('firebase-admin/app')
const { getAuth } = req('firebase-admin/auth')
const { getFirestore } = req('firebase-admin/firestore')

const app = initializeApp({ projectId: 'demo-pachax-audit' }, 'processing-integrity-browser-e2e')
const auth = getAuth(app)
const db = getFirestore(app)
const root = db.doc('restaurants/sanjose')

const uid = 'processing-ui-qa'
const email = 'processing-ui-qa@example.test'
const password = 'QA-only-password-123!'
const prefix = `pbe${Date.now().toString(36)}`
const boliviaDate = (offsetDays = 0) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const date = new Date(`${today}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + offsetDays)
  return date.toISOString().slice(0, 10)
}
const dSrcMfg = boliviaDate(-7)
const dSrcExp = boliviaDate(10)
const dFirstPkg = boliviaDate(-5)
const dDiffMfg = boliviaDate(-3)
const dDiffExp = boliviaDate(15)
const dFinExp = boliviaDate(25)

const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--mode', 'emulator', '--host', '127.0.0.1', '--port', '5175', '--strictPort'], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    VITE_USE_FIREBASE_EMULATOR: 'true',
    VITE_FIREBASE_API_KEY: 'fake-api-key',
    VITE_FIREBASE_AUTH_DOMAIN: 'demo-pachax-audit.firebaseapp.com',
    VITE_FIREBASE_PROJECT_ID: 'demo-pachax-audit',
    VITE_FIREBASE_STORAGE_BUCKET: 'demo-pachax-audit.appspot.com',
    VITE_FIREBASE_MESSAGING_SENDER_ID: '123456789',
    VITE_FIREBASE_APP_ID: '1:123456789:web:processing-integrity-qa',
  },
})

let viteOutput = ''
vite.stdout.on('data', chunk => { viteOutput += chunk.toString() })
vite.stderr.on('data', chunk => { viteOutput += chunk.toString() })

async function waitForVite() {
  for (let tries = 0; tries < 60; tries++) {
    if (vite.exitCode !== null) throw new Error('Vite QA server exited early: ' + viteOutput.slice(-3000))
    try {
      const response = await fetch('http://127.0.0.1:5175/scripts/processing-ui-harness.html')
      if (response.ok) return
    } catch { /* wait */ }
    await delay(400)
  }
  throw new Error('Vite QA server did not become ready.')
}

let browser
try {
  await auth.createUser({ uid, email, password }).catch(async err => {
    if (err.code !== 'auth/uid-already-exists' && err.code !== 'auth/email-already-exists') throw err
  })
  await root.collection('members').doc(uid).set({ uid, role: 'admin', active: true, displayName: 'Administración QA Browser' })

  const srcPid = `${prefix}-chorizo-crudo-picante`
  const dstCompat1kg = `${prefix}-sachet-crudo-picante-1kg`
  const dstIncompatPrecocido = `${prefix}-sachet-precocido-picante-500`
  const dstIncompatMortadela = `${prefix}-sachet-mortadela-primavera`

  await Promise.all([
    root.collection('distProducts').doc(srcPid).set({
      id: srcPid, restaurantId: 'sanjose', name: 'Chorizo parrillero CRUDO PICANTE granel', category: 'Granel', unitType: 'kg', active: true, productionCost: 36.63, referencePrice: 40,
    }),
    root.collection('distProducts').doc(dstCompat1kg).set({
      id: dstCompat1kg, restaurantId: 'sanjose', name: 'Sachet Chorizo parrillero criollo CRUDO PICANTE 1kg', category: 'Al vacio', unitType: 'package', documentedPackageWeightKg: 1, active: true, productionCost: 40, referencePrice: 50,
    }),
    root.collection('distProducts').doc(dstIncompatPrecocido).set({
      id: dstIncompatPrecocido, restaurantId: 'sanjose', name: 'Sachet Chorizo parrillero PRECOCIDO ahumado PICANTE 500 gr', category: 'Al vacio', unitType: 'package', active: true, productionCost: 22, referencePrice: 30,
    }),
    root.collection('distProducts').doc(dstIncompatMortadela).set({
      id: dstIncompatMortadela, restaurantId: 'sanjose', name: 'Sachet Mortadela PRIMAVERA', category: 'Al vacio', unitType: 'package', active: true, productionCost: 8, referencePrice: 12,
    }),
  ])

  const doc1Id = `${prefix}-intake-021226-a`
  const doc2Id = `${prefix}-intake-021226-b`
  const docMismatchId = `${prefix}-intake-051226`
  const prevBatchId = `${prefix}-prev-batch`
  const prevFinLotId = `${prefix}-prev-031226`

  await Promise.all([
    root.collection('distLots').doc(doc1Id).set({
      id: doc1Id, restaurantId: 'sanjose', productId: srcPid, productName: 'Chorizo parrillero CRUDO PICANTE granel',
      unitType: 'kg', lotCode: '021226', manufacturedOn: dSrcMfg, expiresOn: dSrcExp, productionCost: 36.63, quantities: { central: 0 }, createdAt: new Date().toISOString(), createdBy: uid,
    }),
    root.collection('distLots').doc(doc2Id).set({
      id: doc2Id, restaurantId: 'sanjose', productId: srcPid, productName: 'Chorizo parrillero CRUDO PICANTE granel',
      unitType: 'kg', lotCode: '021226', manufacturedOn: dSrcMfg, expiresOn: dSrcExp, productionCost: 36.63, quantities: { central: 8.78 }, createdAt: new Date().toISOString(), createdBy: uid,
    }),
    root.collection('distLots').doc(docMismatchId).set({
      id: docMismatchId, restaurantId: 'sanjose', productId: srcPid, productName: 'Chorizo parrillero CRUDO PICANTE granel',
      unitType: 'kg', lotCode: '051226', manufacturedOn: dDiffMfg, expiresOn: dDiffExp, productionCost: 36.63, quantities: { central: 5 }, createdAt: new Date().toISOString(), createdBy: uid,
    }),
    root.collection('distBalances').doc(`central__${srcPid}`).set({
      id: `central__${srcPid}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: srcPid, unitType: 'kg', quantity: 13.78,
    }),
    root.collection('distLots').doc(prevFinLotId).set({
      id: prevFinLotId, restaurantId: 'sanjose', productId: dstCompat1kg, productName: 'Sachet Chorizo parrillero criollo CRUDO PICANTE 1kg',
      unitType: 'package', lotCode: '031226', manufacturedOn: dSrcMfg, packagedOn: dFirstPkg, expiresOn: dFinExp, productionCost: 36.63, quantities: { central: 0 },
      processingBatchId: prevBatchId, processingDestinationKind: 'finished', processingSourceLotIds: [doc1Id],
      createdAt: new Date().toISOString(), createdBy: uid,
    }),
    root.collection('distProcessingBatches').doc(prevBatchId).set({
      id: prevBatchId, restaurantId: 'sanjose', status: 'confirmed', processType: 'bagging', sourceProductId: srcPid,
      sourceLocation: 'central', processingDate: dFirstPkg, inputWeightG: 22000, destinations: [], sourceAllocations: [], packagingMaterials: [], costComponents: [],
    }),
  ])

  await waitForVite()
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const pageErrors = []
  page.on('pageerror', err => pageErrors.push(err.message))

  await page.addInitScript(() => {
    if (!sessionStorage.getItem('qa_cleared')) {
      localStorage.clear()
      sessionStorage.setItem('qa_cleared', '1')
    }
  })
  await page.goto('http://127.0.0.1:5175/scripts/processing-ui-harness.html?app=1')
  await page.getByRole('button', { name: /Sacheteado y Embolsado/i }).first().click({ timeout: 30000 })
  await page.getByRole('heading', { name: 'Sacheteado y Embolsado' }).waitFor({ timeout: 30000 })

  // 1. Seleccionar origen y lote incompatible 051226 para verificar bloqueo temprano
  await page.locator('[data-processing-anchor="source-product"]').click()
  await page.getByRole('dialog', { name: 'Seleccionar producto a granel' }).getByText('Chorizo parrillero CRUDO PICANTE granel', { exact: true }).click()
  await page.getByRole('checkbox', { name: 'Seleccionar lote 051226' }).check()
  await page.getByLabel('Kg reales utilizados').fill('5')
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()

  // 2. Verificar que selector de destinos filtra incompatibles (precocido y mortadela excluidos)
  await page.locator('[data-processing-anchor="finished-product"]').first().click()
  const picker = page.getByRole('dialog', { name: 'Seleccionar SKU de destino' })
  await picker.getByText('Sachet Chorizo parrillero criollo CRUDO PICANTE 1kg', { exact: true }).waitFor()
  assert.equal(await picker.getByText('Sachet Chorizo parrillero PRECOCIDO ahumado PICANTE 500 gr', { exact: true }).count(), 0, 'UI no ofrece precocido desde origen crudo')
  assert.equal(await picker.getByText('Sachet Mortadela PRIMAVERA', { exact: true }).count(), 0, 'UI no ofrece mortadela desde chorizo')
  await picker.getByText('Sachet Chorizo parrillero criollo CRUDO PICANTE 1kg', { exact: true }).click()

  // 3. Ingresar lote 031226 con origen 051226 -> debe diagnosticar origen incompatible y bloquear avance en Paso 2
  await page.getByLabel('Código de lote físico').fill('031226')
  await page.getByText(/pertenece a un origen diferente al registrado en 031226/).waitFor()
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  assert.equal(await page.getByLabel('Código de lote físico').isVisible(), true, 'mantiene usuario en Paso 2 cuando hay origen incompatible')
  console.log('PASS Browser UI: selector filtra incompatibles y continuación bloquea origen distinto antes del último paso')

  // 4. Volver a Paso 1, seleccionar nuevo documento interno compatible 021226 (8.780 kg) y confirmar
  await page.getByRole('button', { name: '1. Origen', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Seleccionar lote 051226' }).uncheck()
  await page.getByRole('checkbox', { name: 'Seleccionar lote 021226' }).check()
  await page.getByLabel('Kg reales utilizados').fill('8.78')
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()

  await page.getByText(/corresponde al mismo origen físico registrado de 031226/).waitFor()
  await page.getByRole('checkbox', { name: /Confirmo que es el mismo lote físico/ }).check()
  assert.equal(await page.locator('[data-processing-anchor="manufactured-date"]').getAttribute('readonly'), '', 'elaboración heredada queda protegida')
  await page.getByLabel(/Cantidad comercial/).fill('6')
  await page.getByLabel('Peso neto real medido (g)').first().fill('6150')
  await page.getByLabel('Peso nominal (g, informativo)').fill('1000')

  await page.getByRole('button', { name: 'Añadir salida' }).click()
  await page.locator('[data-processing-anchor="destination-kind"]').nth(1).selectOption('discard')
  await page.getByLabel('Peso neto real medido (g)').nth(1).fill('2630')
  await page.getByLabel('Motivo / condición').fill('Recortes de porcionado picante verificados')

  for (const [w, h] of [[320, 740], [390, 844], [768, 1024], [1280, 900]]) {
    await page.setViewportSize({ width: w, height: h })
    await delay(100)
    const sizes = await page.evaluate(() => ({ vw: document.documentElement.clientWidth, sw: document.documentElement.scrollWidth }))
    assert.ok(sizes.sw <= sizes.vw + 1, `Sin overflow horizontal en ${w}px (${JSON.stringify(sizes)})`)
  }

  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await page.getByText('Masa conciliada exactamente: 0 g de diferencia.', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Confirmar elaboración', exact: true }).click()
  await page.getByText('¡Elaboración confirmada en el servidor!', { exact: true }).waitFor({ timeout: 30000 })

  assert.equal((await root.collection('distBalances').doc(`central__${dstCompat1kg}`).get()).data().quantity, 6)
  assert.equal((await root.collection('distLots').doc(doc2Id).get()).data().quantities.central, 0)
  assert.equal(pageErrors.length, 0, `Sin errores JS en navegador: ${pageErrors.join('; ')}`)
  console.log('PASS Browser UI: continuación de 031226 con 021226 confirmada de punta a punta y responsive 320-1280px')

  // 5. Incidente TARATEÑO 14/12/2026 de punta a punta (lote previo portioning -> UI bagging),
  //    persistencia de casilla tras ediciones, recarga y rechazo del servidor + reintento exitoso
  const tarSrcId = `${prefix}-tar-freir`
  const tarDst500Id = `${prefix}-tar-500`
  const tarLot101226Id = `${prefix}-tar-intake-101226`
  const tarPrevBatchId = `${prefix}-tar-prev-portioning`
  const tarPrevFinLotId = `${prefix}-tar-fin-121226`
  const tempVoidedExpenseId = `${prefix}-temp-expense`

  await Promise.all([
    root.collection('distProducts').doc(tarSrcId).set({
      id: tarSrcId, restaurantId: 'sanjose', name: 'Chorizo de FREIR a granel', category: 'Granel', unitType: 'kg', active: true, productionCost: 36.59, referencePrice: 42,
    }),
    root.collection('distProducts').doc(tarDst500Id).set({
      id: tarDst500Id, restaurantId: 'sanjose', name: 'Sachet Chorizo de freír tipo TARATEÑO 500G', category: 'Al vacio', unitType: 'package', documentedPackageWeightKg: 0.5, active: true, productionCost: 19, referencePrice: 25,
    }),
    root.collection('distLots').doc(tarLot101226Id).set({
      id: tarLot101226Id, restaurantId: 'sanjose', productId: tarSrcId, productName: 'Chorizo de FREIR a granel',
      unitType: 'kg', lotCode: '101226', manufacturedOn: dSrcMfg, expiresOn: dSrcExp, productionCost: 36.59, quantities: { central: 7.76 }, createdAt: new Date().toISOString(), createdBy: uid,
    }),
    root.collection('distBalances').doc(`central__${tarSrcId}`).set({
      id: `central__${tarSrcId}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: tarSrcId, unitType: 'kg', quantity: 7.76,
    }),
    root.collection('distLots').doc(tarPrevFinLotId).set({
      id: tarPrevFinLotId, restaurantId: 'sanjose', productId: tarDst500Id, productName: 'Sachet Chorizo de freír tipo TARATEÑO 500G',
      unitType: 'package', lotCode: '121226', manufacturedOn: dSrcMfg, packagedOn: dFirstPkg, expiresOn: dFinExp, productionCost: 18.660938, quantities: { central: 32 },
      processingBatchId: tarPrevBatchId, processingDestinationKind: 'finished', processingSourceLotIds: [tarLot101226Id],
      createdAt: new Date().toISOString(), createdBy: uid,
    }),
    root.collection('distBalances').doc(`central__${tarDst500Id}`).set({
      id: `central__${tarDst500Id}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: tarDst500Id, unitType: 'package', quantity: 32,
    }),
    root.collection('distProcessingBatches').doc(tarPrevBatchId).set({
      id: tarPrevBatchId, restaurantId: 'sanjose', status: 'confirmed', processType: 'portioning', sourceProductId: tarSrcId,
      sourceProductName: 'Chorizo de FREIR a granel', sourceLocation: 'central', processingDate: dFirstPkg, inputWeightG: 16860,
      destinations: [], sourceAllocations: [], packagingMaterials: [], costComponents: [],
    }),
    root.collection('distExpenses').doc(tempVoidedExpenseId).set({
      id: tempVoidedExpenseId, restaurantId: 'sanjose', concept: 'Bolsas QA Tarateño', amount: 50, dayKey: boliviaDate(0),
      createdAt: new Date().toISOString(), voided: false,
    }),
  ])

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.getByRole('button', { name: 'Iniciar otra elaboración' }).click()
  await page.locator('[data-processing-anchor="source-product"]').click()
  await page.getByRole('dialog', { name: 'Seleccionar producto a granel' }).getByText('Chorizo de FREIR a granel', { exact: true }).click()
  await page.getByRole('checkbox', { name: 'Seleccionar lote 101226' }).check()
  await page.getByLabel('Kg reales utilizados').fill('4.12')
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()

  await page.locator('[data-processing-anchor="finished-product"]').first().click()
  await page.getByRole('dialog', { name: 'Seleccionar SKU de destino' }).getByText('Sachet Chorizo de freír tipo TARATEÑO 500G', { exact: true }).click()
  await page.getByLabel('Código de lote físico').fill('121226')
  await page.getByText(/El lote fuente 101226 es compatible con el origen registrado de 121226/).waitFor()
  const contCheckbox = page.getByRole('checkbox', { name: /Confirmo que es el mismo lote físico/ })
  await contCheckbox.check()
  assert.equal(await contCheckbox.isChecked(), true, 'casilla marcada tras verificar compatibilidad')

  // Editar cantidad, peso, fecha embolsado y añadir segundo destino -> la casilla NO debe desmarcarse
  await page.getByLabel(/Cantidad comercial/).fill('6')
  await page.getByLabel(/Cantidad comercial/).fill('8')
  await page.getByLabel('Peso neto real medido (g)').first().fill('4020')
  await page.getByLabel('Peso nominal (g, informativo)').fill('500')
  await page.locator('[data-processing-anchor="packaged-date"]').fill(dFirstPkg)
  await page.getByRole('button', { name: 'Añadir salida' }).click()
  await page.locator('[data-processing-anchor="destination-kind"]').nth(1).selectOption('discard')
  await page.getByLabel('Peso neto real medido (g)').nth(1).fill('100')
  await page.getByLabel('Motivo / condición').fill('REVENTADOS')
  assert.equal(await contCheckbox.isChecked(), true, 'casilla se conserva marcada tras editar cantidades, pesos, fecha y añadir salida')

  // Retroceder a Paso 1, modificar cantidad del mismo lote 101226 y volver -> casilla sigue marcada
  await page.getByRole('button', { name: '1. Origen', exact: true }).click()
  await page.getByLabel('Kg reales utilizados').fill('4.1')
  await page.getByLabel('Kg reales utilizados').fill('4.12')
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  assert.equal(await contCheckbox.isChecked(), true, 'casilla se conserva marcada al volver al Paso 1 y editar kg del mismo lote')

  // Paso 3: agregar material vinculado a egreso, agregar nota, luego recargar página y recuperar borrador
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await page.locator('[data-processing-anchor="materials"]').click()
  await page.getByRole('button', { name: 'Añadir material' }).click()
  await page.getByPlaceholder('Bolsa, etiqueta…').fill('Bolsas 500g')
  await page.getByLabel('Usado').fill('8')
  await page.getByLabel('Vincular egreso existente (opcional)').first().selectOption(tempVoidedExpenseId)
  await page.locator('[data-processing-anchor="notes"]').fill('ELVIA QA')
  await delay(250)

  await page.reload()
  await page.getByRole('button', { name: /Sacheteado y Embolsado/i }).first().click({ timeout: 30000 })
  await page.getByRole('button', { name: '2. Producción', exact: true }).click()
  assert.equal(await page.getByRole('checkbox', { name: /Confirmo que es el mismo lote físico/ }).isChecked(), true, 'casilla se conserva marcada después de recargar borrador')

  // Forzar rechazo real en servidor (egreso anulado) y verificar que recoverRejected conserva casilla y datos
  await root.collection('distExpenses').doc(tempVoidedExpenseId).update({ voided: true })
  await page.getByRole('button', { name: '4. Confirmación', exact: true }).click()
  await page.getByRole('button', { name: 'Confirmar elaboración', exact: true }).click()
  await page.getByText(/El servidor rechazó la operación sin confirmarla/).waitFor({ timeout: 30000 })
  await page.getByRole('button', { name: '2. Producción', exact: true }).click()
  assert.equal(await page.getByRole('checkbox', { name: /Confirmo que es el mismo lote físico/ }).isChecked(), true, 'recoverRejected conserva la casilla marcada cuando el rechazo no fue por continuación')
  assert.equal(await page.getByLabel(/Cantidad comercial/).inputValue(), '8', 'conserva datos introducidos')

  // Quitar material vinculado al egreso anulado y confirmar en servidor de punta a punta
  await page.getByRole('button', { name: '3. Materiales', exact: true }).click()
  await page.locator('[data-processing-anchor="materials"]').click()
  await page.getByRole('button', { name: 'Quitar material' }).click()
  await page.getByRole('button', { name: '4. Confirmación', exact: true }).click()
  await page.getByText('Masa conciliada exactamente: 0 g de diferencia.', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Confirmar elaboración', exact: true }).click()
  await page.getByText('¡Elaboración confirmada en el servidor!', { exact: true }).waitFor({ timeout: 30000 })

  const tarAfterLots = await root.collection('distLots').where('productId', '==', tarDst500Id).where('lotCode', '==', '121226').get()
  assert.equal(tarAfterLots.size, 2, 'lote 121226 conserva lote inicial y suma nueva incorporación independiente')
  const tarNewBatches = await root.collection('distProcessingBatches').where('sourceProductId', '==', tarSrcId).get()
  assert.equal(tarNewBatches.size, 2, 'exactamente una nueva elaboración confirmada para TARATEÑO')
  assert.equal((await root.collection('distLots').doc(tarLot101226Id).get()).data().quantities.central, 3.64)
  assert.equal((await root.collection('distBalances').doc(`central__${tarDst500Id}`).get()).data().quantity, 40)
  console.log('PASS Browser UI TARATEÑO 101226 -> 121226 (portioning -> bagging): persistencia casilla, recarga, rechazo/reintento y confirmación E2E')

  // 6. Segunda familia en navegador: Jamón de cerdo (bagging -> portioning) de punta a punta
  const jamSrcId = `${prefix}-jam-granel`
  const jamDstId = `${prefix}-jam-porc-1kg`
  const jamSrcLotId = `${prefix}-jam-src`
  const jamPrevBatchId = `${prefix}-jam-prev-bagging`
  const jamPrevFinId = `${prefix}-jam-fin`
  await Promise.all([
    root.collection('distProducts').doc(jamSrcId).set({
      id: jamSrcId, restaurantId: 'sanjose', name: 'JAMON de cerdo Granel', category: 'Granel', unitType: 'kg', active: true, productionCost: 28, referencePrice: 35,
    }),
    root.collection('distProducts').doc(jamDstId).set({
      id: jamDstId, restaurantId: 'sanjose', name: 'Jamon de cerdo PORCIONADO 1Kg', category: 'Porcionado', unitType: 'package', documentedPackageWeightKg: 1, active: true, productionCost: 29, referencePrice: 38,
    }),
    root.collection('distLots').doc(jamSrcLotId).set({
      id: jamSrcLotId, restaurantId: 'sanjose', productId: jamSrcId, productName: 'JAMON de cerdo Granel',
      unitType: 'kg', lotCode: 'J10', manufacturedOn: dSrcMfg, expiresOn: dSrcExp, productionCost: 28, quantities: { central: 5 }, createdAt: new Date().toISOString(), createdBy: uid,
    }),
    root.collection('distBalances').doc(`central__${jamSrcId}`).set({
      id: `central__${jamSrcId}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: jamSrcId, unitType: 'kg', quantity: 5,
    }),
    root.collection('distLots').doc(jamPrevFinId).set({
      id: jamPrevFinId, restaurantId: 'sanjose', productId: jamDstId, productName: 'Jamon de cerdo PORCIONADO 1Kg',
      unitType: 'package', lotCode: 'J-12', manufacturedOn: dSrcMfg, packagedOn: dFirstPkg, expiresOn: dFinExp, productionCost: 28, quantities: { central: 3 },
      processingBatchId: jamPrevBatchId, processingDestinationKind: 'finished', processingSourceLotIds: [jamSrcLotId],
      createdAt: new Date().toISOString(), createdBy: uid,
    }),
    root.collection('distBalances').doc(`central__${jamDstId}`).set({
      id: `central__${jamDstId}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: jamDstId, unitType: 'package', quantity: 3,
    }),
    root.collection('distProcessingBatches').doc(jamPrevBatchId).set({
      id: jamPrevBatchId, restaurantId: 'sanjose', status: 'confirmed', processType: 'bagging', sourceProductId: jamSrcId,
      sourceProductName: 'JAMON de cerdo Granel', sourceLocation: 'central', processingDate: dFirstPkg, inputWeightG: 3000,
      destinations: [], sourceAllocations: [], packagingMaterials: [], costComponents: [],
    }),
  ])

  await page.getByRole('button', { name: 'Iniciar otra elaboración' }).click()
  await page.getByRole('combobox', { name: 'Tipo de elaboración' }).selectOption('portioning')
  await page.locator('[data-processing-anchor="source-product"]').click()
  await page.getByRole('dialog', { name: 'Seleccionar producto a granel' }).getByText('JAMON de cerdo Granel', { exact: true }).click()
  await page.getByRole('checkbox', { name: 'Seleccionar lote J10' }).check()
  await page.getByLabel('Kg reales utilizados').fill('2')
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await page.locator('[data-processing-anchor="finished-product"]').first().click()
  await page.getByRole('dialog', { name: 'Seleccionar SKU de destino' }).getByText('Jamon de cerdo PORCIONADO 1Kg', { exact: true }).click()
  await page.getByLabel('Código de lote físico').fill('J-12')
  await page.getByRole('checkbox', { name: /Confirmo que es el mismo lote físico/ }).check()
  await page.getByLabel(/Cantidad comercial/).fill('2')
  await page.getByLabel('Peso neto real medido (g)').first().fill('2000')
  await page.getByLabel('Peso nominal (g, informativo)').fill('1000')
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await page.getByRole('button', { name: 'Confirmar elaboración', exact: true }).click()
  await page.getByText('¡Elaboración confirmada en el servidor!', { exact: true }).waitFor({ timeout: 30000 })
  assert.equal((await root.collection('distBalances').doc(`central__${jamDstId}`).get()).data().quantity, 5)
  assert.equal(pageErrors.length, 0, `Sin errores JS en navegador: ${pageErrors.join('; ')}`)
  console.log('PASS Browser UI Jamón bagging -> portioning confirmado de punta a punta')
} finally {
  await browser?.close()
  if (vite.exitCode === null) vite.kill()
  await app.delete()
}
