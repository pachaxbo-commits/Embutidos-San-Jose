import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { chromium } from '@playwright/test'

let submittedSale = null
const vite = await createServer({
  configFile: false,
  root: process.cwd(),
  server: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'late-sale-qa-adapters',
    enforce: 'pre',
    configureServer(server) {
      server.middlewares.use('/__late-sale-test', (_req, res) => {
        res.setHeader('content-type', 'text/html')
        res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/scripts/late-sale-playwright-entry.tsx"></script></body></html>')
      })
    },
    resolveId(id, importer) {
      if (id.includes('distributionRepository')) return '\0late-sale-repo'
      if (importer?.includes('SellView.tsx') && id === '../data/distributionRepository') return '\0late-sale-repo'
      if (importer?.includes('SellView.tsx') && id === '../data/operationQueue') return '\0late-sale-queue'
      if (importer?.includes('SellView.tsx') && id === '../state/useDistributionStore') return '\0late-sale-stock'
    },
    load(id) {
      if (id === '\0late-sale-repo') return `export const newOperationId = (prefix='qa') => prefix+'-'+Math.random().toString(36).slice(2); export const registerSale = async input => { window.__submittedSale = input; return { ...input, id: input.operationId, createdAt: new Date().toISOString(), pendingConfirmation: false, lines: input.lines || [] } }; export const saveCustomer = async input => ({ ...input, id:'qa-customer' }); export const correctSale = async () => {}; export const voidSale = async () => {}`
      if (id === '\0late-sale-queue') return `export const submitOperation = async () => ({})`
      if (id === '\0late-sale-stock') return `export function useStockIndex(balances, routeId) { const route = new Map((balances||[]).filter(row => row.locationKind==='route' && (!routeId || row.routeId===routeId)).map(row => [row.productId, Number(row.quantity)||0])); const central = new Map((balances||[]).filter(row => row.locationKind!=='route').map(row => [row.productId, Number(row.quantity)||0])); return { route, central } }`
    },
  }],
})
let browser
try {
  await vite.listen()
  const address = vite.httpServer.address()
  const port = typeof address === 'object' && address ? address.port : 0
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => console.error('BROWSER PAGE ERROR:', error.message))
  page.on('console', message => { if (message.type() === 'error') console.error('BROWSER CONSOLE:', message.text()) })
  await page.goto(`http://127.0.0.1:${port}/__late-sale-test`)
  await page.waitForTimeout(1000)
  for (let index = 1; index <= 12; index++) {
    await page.getByRole('button', { name: new RegExp(`^Producto QA ${index}`) }).first().click()
    const quantity = page.locator('input[type="number"]').first()
    await quantity.fill('1')
    await page.getByRole('button', { name: /Agregar/ }).last().click()
  }
  assert.match(await page.locator('body').innerText(), /12 líneas/)
  await page.mouse.wheel(0, 1250)
  assert.match(await page.locator('body').innerText(), /12 líneas/, 'desplazarse no elimina el carrito')
  await page.getByRole('button', { name: 'Siguiente: Cliente' }).click()
  await page.getByRole('button', { name: /Sin cliente \(venta rapida/ }).click()
  const radios = page.locator('input[name="effective-sale-day"]')
  assert.equal(await radios.count(), 2, 'la fecha efectiva se ofrece solo para un despacho anterior')
  const yesterdayOption = page.getByLabel(/Venta realizada el .* y registrada posteriormente/)
  await yesterdayOption.check()
  await page.getByLabel('Motivo del registro posterior').fill('Venta del domingo registrada el lunes por QA')
  await page.locator('button').filter({ hasText: 'Efectivo' }).last().click()
  await page.locator('input[type="number"]').first().fill('120')
  await page.getByRole('button', { name: /Confirmar venta/ }).click()
  await page.waitForTimeout(500)
  if (!(await page.evaluate(() => Boolean(window.__submittedSale)))) console.log('Submit blocked:', (await page.locator('body').innerText()).slice(-1000))
  await page.waitForFunction(() => Boolean(window.__submittedSale))
  submittedSale = await page.evaluate(() => window.__submittedSale)
  assert.equal(submittedSale.lines.length, 12)
  assert.equal(submittedSale.effectiveDayKey, new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() - 86400000)))
  assert.match(submittedSale.lateEntryReason, /domingo/)

  await page.goto(`http://127.0.0.1:${port}/__late-sale-test?today=1`)
  await page.getByRole('button', { name: /^Producto QA 1/ }).first().click()
  await page.locator('input[type="number"]').first().fill('1')
  await page.getByRole('button', { name: /Agregar/ }).last().click()
  await page.getByRole('button', { name: 'Siguiente: Cliente' }).click()
  await page.getByRole('button', { name: /Sin cliente \(venta rapida/ }).click()
  assert.equal(await page.locator('input[name="effective-sale-day"]').count(), 0, 'el despacho del día conserva el flujo normal, sin selector de fecha')
  console.log('PASS Playwright: 12 productos sintéticos, selector efectivo solo para ruta anterior, payload auditable y flujo de hoy intacto.')
} finally {
  await browser?.close()
  await vite.close()
}
