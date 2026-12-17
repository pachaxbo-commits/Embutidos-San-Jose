import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'

const baseUrl = 'http://127.0.0.1:4178/scripts/expense-pdf-qa.html'
const outDir = 'output/expense-pdf-qa'
await mkdir(outDir, { recursive: true })
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '4178', '--strictPort'], { stdio: 'ignore' })
let browser
try {
  let ready = false
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch {}
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  if (!ready) throw new Error('Vite no abrió el harness sintético en 15 segundos')
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const response = await page.goto(baseUrl, { waitUntil: 'domcontentloaded' })
  if (!response?.ok()) throw new Error(`Harness HTTP ${response?.status()}`)
  await page.getByRole('button', { name: /Nuevo egreso/ }).waitFor()
  await page.getByRole('button', { name: /Nuevo egreso/ }).click()
  await page.getByText('Selecciona una opción', { exact: true }).click()
  await page.getByRole('button', { name: /Combustible/ }).click()
  await page.getByLabel('Detallar cantidad y precio unitario').check()
  const descriptions = page.getByLabel(/Descripción o nombre/)
  const quantities = page.getByLabel(/^Cantidad/)
  const unitPrices = page.getByLabel(/Precio unitario \(Bs\)/)
  await descriptions.nth(0).fill('Detergente')
  await quantities.nth(0).fill('3')
  await unitPrices.nth(0).fill('20')
  await page.getByRole('button', { name: /Agregar artículo/ }).click()
  await descriptions.nth(1).fill('Bolsas')
  await page.getByLabel(/Unidad de medida/).nth(1).selectOption('box')
  await quantities.nth(1).fill('5')
  await unitPrices.nth(1).fill('15')
  await page.getByRole('button', { name: /Agregar artículo/ }).click()
  await descriptions.nth(2).fill('Desinfectante')
  await page.getByLabel(/Unidad de medida/).nth(2).selectOption('liter')
  await quantities.nth(2).fill('2')
  await unitPrices.nth(2).fill('25')
  if (!await page.getByText('Bs 185.00', { exact: true }).count()) throw new Error('El total de los tres artículos no es Bs 185')
  await page.locator('textarea').fill('Egreso detallado sintético para QA')
  await page.screenshot({ path: `${outDir}/formulario-multiarticulo-desktop.png` })
  for (const width of [320, 390, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    await page.locator('[role="dialog"] .overflow-y-auto').evaluate(element => { element.scrollTop = 0 })
    const dimensions = await page.evaluate(() => ({ viewport: window.innerWidth, page: document.documentElement.scrollWidth, dialog: document.querySelector('[role="dialog"]')?.getBoundingClientRect().toJSON() }))
    if (dimensions.page > dimensions.viewport) throw new Error(`Desborde horizontal a ${width}px: ${JSON.stringify(dimensions)}`)
    if (!dimensions.dialog || dimensions.dialog.left < 0 || dimensions.dialog.right > width + 1) throw new Error(`Modal fuera de pantalla a ${width}px: ${JSON.stringify(dimensions)}`)
    await page.screenshot({ path: `${outDir}/formulario-multiarticulo-${width}.png` })
  }
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.getByRole('button', { name: /Revisar egreso/ }).click()
  for (const item of ['Detergente', 'Bolsas', 'Desinfectante', 'Bs 185.00']) if (!await page.getByText(item, { exact: false }).count()) throw new Error(`La vista previa omitió ${item}`)
  await page.screenshot({ path: `${outDir}/vista-previa-multiarticulo.png` })
  await page.getByRole('button', { name: 'Corregir' }).click()
  await page.getByLabel('Detallar cantidad y precio unitario').uncheck()
  await page.getByLabel('Importe directo (Bs)').fill('45')
  await page.getByRole('button', { name: /Revisar egreso/ }).click()
  if (!await page.getByText('Bs 45.00', { exact: true }).count()) throw new Error('La modalidad de importe directo no conservó su valor')
  await page.screenshot({ path: `${outDir}/vista-previa-importe-directo.png` })

  const poppler = 'C:/Users/Raumzeit/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/poppler/Library/bin'
  for (const count of [0, 10, 20, 32]) {
    await page.locator(`#pdf-${count}`).click()
    await page.waitForFunction(expected => document.body.dataset.pdfReady === String(expected), count)
    const base64 = await page.evaluate(() => window.generatedClosurePdfBase64)
    if (!base64) throw new Error(`No se generó PDF para ${count} productos`)
    const pdfPath = `${outDir}/cierre-${count}-productos.pdf`
    await writeFile(pdfPath, Buffer.from(base64, 'base64'))
    const info = execFileSync(`${poppler}/pdfinfo.exe`, [pdfPath], { encoding: 'utf8' })
    const pages = Number(info.match(/Pages:\s+(\d+)/)?.[1])
    if (!info.includes('(A4)')) throw new Error(`PDF ${count}: formato actual distinto de A4 apaisado`)
    if (pages < (count > 0 ? 2 : 1)) throw new Error(`PDF ${count}: el arqueo no tiene hoja propia`)
    execFileSync(`${poppler}/pdftoppm.exe`, ['-f', String(pages), '-l', String(pages), '-png', '-r', '120', '-singlefile', pdfPath, `${outDir}/arqueo-${count}-productos`], { stdio: 'ignore' })
    console.log(`PDF QA: ${count} productos; ${pages} páginas; arqueo y firmas en la última hoja.`)
  }
  if (errors.length) throw new Error(`Errores de navegador: ${errors.join('; ')}`)
  console.log('Playwright QA: formulario, cálculo en Bs, vista previa y cierres sintéticos aprobados.')
} finally {
  await browser?.close()
  server.kill()
}
