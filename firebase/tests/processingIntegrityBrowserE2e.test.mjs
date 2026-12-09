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

  await page.addInitScript(() => localStorage.clear())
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
} finally {
  await browser?.close()
  if (vite.exitCode === null) vite.kill()
  await app.delete()
}
