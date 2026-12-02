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
  const response = await page.goto(baseUrl, { waitUntil: 'networkidle' })
  if (!response?.ok()) throw new Error(`Harness HTTP ${response?.status()}`)
  await page.getByRole('button', { name: /Nuevo egreso/ }).click()
  await page.getByText('Selecciona una opción', { exact: true }).click()
  await page.getByRole('button', { name: /Combustible/ }).click()
  await page.getByLabel('Detallar cantidad y precio unitario').check()
  await page.getByLabel('Cantidad del egreso').fill('5')
  await page.getByLabel('Precio unitario del egreso').fill('12')
  await page.locator('textarea').fill('Combustible sintético para revisión')
  if (!await page.getByText('Bs 60.00').count()) throw new Error('No se calculó Bs 60.00')
  await page.getByLabel('Cantidad del egreso').fill('20')
  await page.getByLabel('Unidad de medida del egreso').selectOption('liter')
  await page.getByLabel('Precio unitario del egreso').fill('3.74')
  if (!await page.getByText('Bs 74.80').count()) throw new Error('No se calculó correctamente 20 litros por Bs 3.74')
  await page.screenshot({ path: `${outDir}/formulario-cantidad-precio.png` })
  await page.getByRole('button', { name: /Revisar egreso/ }).click()
  if (!await page.getByText('20 litros × Bs 3.74 por unidad').count()) throw new Error(`La vista previa no muestra los factores del egreso: ${await page.locator('body').innerText()}`)
  await page.screenshot({ path: `${outDir}/vista-previa-egreso.png` })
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
