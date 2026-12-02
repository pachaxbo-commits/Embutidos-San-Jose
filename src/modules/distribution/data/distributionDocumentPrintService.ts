import { PrintEngineService } from '../../../services/printing/printEngineService'
import { jsPDF, autoTable } from '../../../lib/documentLibraries'
import { getActiveReceiptPrinter } from '../../../services/printing/printerBootstrap'
import type { PrintJobPayload } from '../../../types/printing'
import type { DistClosure, DistDispatch, DistProduct, DistQuote } from '../types'
import { computeLoadedByProduct, round2 } from '../domain/engine'
import { closureReopenEvents, closureReturnSummary } from '../domain/closureAudit'
import { closureRectificationLabel, closureRectificationView } from '../domain/closureRectification'
import { printHtmlDocument, saveAndroidPdf } from '../../../services/printing/documentPrintService'
import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import { getProductPresentation } from '../domain/productPresentation'
import { saveReport } from './reportFiles'
import { buildQuotePrintPayload } from '../domain/quotePrintPayload'

async function printTicket(payload: PrintJobPayload, key: string): Promise<string> {
  const printer = getActiveReceiptPrinter()
  if (!printer) throw new Error('Configura una impresora antes de imprimir.')
  const job = await PrintEngineService.getInstance().submitPrintRequest({
    targetType: 'receipt',
    printerProfileId: printer.id,
    idempotencyKey: `${key}:${Date.now()}`,
    payload,
  })
  if (!['transmitted', 'confirmed'].includes(job.status)) throw new Error(job.lastError || 'La impresora no confirmó el documento.')
  return 'Documento enviado a la impresora.'
}

function basePayload(title: string, subtitle: string, items: PrintJobPayload['items'], message?: string): PrintJobPayload {
  const now = new Date().toLocaleString('es-BO')
  return {
    payloadSchemaVersion: 1,
    templateVersion: 'v1.1-operativo',
    restaurantName: 'EMBUTIDOS SAN JOSÉ',
    branchName: title,
    headerDetails: [subtitle, `EMISIÓN: ${now}`],
    items,
    subtotal: 0,
    discountTotal: 0,
    taxTotal: 0,
    deliveryFee: 0,
    grandTotal: 0,
    customMessage: message,
    footerMessage: `Generado el: ${now}`,
    isCopy: false,
    copies: 1,
    createdIso: new Date().toISOString(),
  }
}

export function printDispatchTicket(dispatch: DistDispatch): Promise<string> {
  const rows = [...computeLoadedByProduct(dispatch).values()]
  return printTicket(
    basePayload(
      'DESPACHO ENTREGADO',
      `${dispatch.routeName} - ${dispatch.distributorName}`,
      rows.map((row) => ({
        name: row.productName,
        basePrice: 0,
        quantity: row.totalLoaded,
        unitLabel: row.unitType === 'kg' ? 'kg' : row.unitType === 'package' ? 'paq' : 'u',
        lineTotal: 0,
        modifiersText: row.dispatchMerma > 0 ? [`Cantidad normal ${round2(row.totalLoaded - row.dispatchMerma)}`, `Merma adicional ${round2(row.dispatchMerma)}`, `Total físico ${round2(row.totalLoaded)}`] : undefined,
      })),
      'Firma de quien recibe: __________________',
    ),
    `dispatch:${dispatch.id}`,
  )
}

export function printQuoteTicket(quote: DistQuote): Promise<string> {
  return printTicket(buildQuotePrintPayload(quote), `quote:${quote.id}`)
}

export function formatDispatchTextSummary(dispatch: DistDispatch): string {
  const loaded = computeLoadedByProduct(dispatch)
  const header = `*EMBUTIDOS SAN JOSÉ*\n*HOJA DE DESPACHO EN RUTA*\nDespacho: ${dispatch.id.slice(-6).toUpperCase()}\nRuta: ${dispatch.routeName}\nDistribuidor: ${dispatch.distributorName}\nFecha: ${new Date(dispatch.createdAt).toLocaleString('es-BO')}`

  const initialLines = dispatch.lines.map(
    (l) => `• ${l.productName}: ${l.quantity} ${l.unitType === 'kg' ? 'kg' : 'paq'}${l.dispatchMerma ? ` (normal ${round2(l.quantity - l.dispatchMerma)} + merma adicional ${round2(l.dispatchMerma)})` : ''}`,
  ).join('\n')

  let additionsText = ''
  const activeAdditions = (dispatch.additions || []).filter((a) => !a.voided)
  if (activeAdditions.length > 0) {
    additionsText = '\n\n*AUMENTOS REGISTRADOS:*\n' + activeAdditions.map((a, i) => {
      const time = new Date(a.createdAt).toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit' })
      const resp = a.warehouseResponsibleName || a.createdByName || 'Almacén'
      const lines = a.quantityByProduct.map(
        (q) => `  + ${q.productName}: ${q.quantity} ${q.unitType === 'kg' ? 'kg' : 'paq'}${q.dispatchMerma ? ` (normal ${round2(q.quantity - q.dispatchMerma)} + merma adicional ${round2(q.dispatchMerma)})` : ''}`,
      ).join('\n')
      return `Aumento #${i + 1} (${time} · ${resp}):\n${lines}`
    }).join('\n')
  }

  const consolidated = '\n\n*TOTAL A RENDICIÓN:*\n' + [...loaded.values()].map(
    (row) => `• ${row.productName}: ${row.totalLoaded} ${row.unitType === 'kg' ? 'kg' : 'paq'}`,
  ).join('\n')

  return `${header}\n\n*CARGA INICIAL:*\n${initialLines}${additionsText}${consolidated}\n\n_Generado el ${new Date().toLocaleString('es-BO')}_`
}

export function getDispatchEmailSubject(dispatch: DistDispatch): string {
  return `Despacho ${dispatch.routeName} - ${dispatch.distributorName} (${dispatch.id.slice(-6).toUpperCase()})`
}

export function formatDispatchEmailBody(dispatch: DistDispatch): string {
  const loaded = computeLoadedByProduct(dispatch)
  const header = `EMBUTIDOS SAN JOSÉ
HOJA DE DESPACHO EN RUTA
Despacho: ${dispatch.id.slice(-6).toUpperCase()}
Ruta: ${dispatch.routeName}
Distribuidor: ${dispatch.distributorName}
Fecha y hora: ${new Date(dispatch.createdAt).toLocaleString('es-BO')}
Almacén: ${dispatch.warehouseResponsibleName || 'Almacén Central'}`

  const initialLines = dispatch.lines.map(
    (l) => `• ${l.productName}: ${l.quantity} ${l.unitType === 'kg' ? 'kg' : 'paq'}${l.dispatchMerma ? ` (normal ${round2(l.quantity - l.dispatchMerma)} + merma adicional ${round2(l.dispatchMerma)})` : ''}`,
  ).join('\n')

  let additionsText = ''
  const activeAdditions = (dispatch.additions || []).filter((a) => !a.voided)
  if (activeAdditions.length > 0) {
    additionsText = '\n\nAUMENTOS REGISTRADOS:\n' + activeAdditions.map((a, i) => {
      const time = new Date(a.createdAt).toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit' })
      const resp = a.warehouseResponsibleName || a.createdByName || 'Almacén'
      const lines = a.quantityByProduct.map(
        (q) => `  + ${q.productName}: ${q.quantity} ${q.unitType === 'kg' ? 'kg' : 'paq'}${q.dispatchMerma ? ` (normal ${round2(q.quantity - q.dispatchMerma)} + merma adicional ${round2(q.dispatchMerma)})` : ''}`,
      ).join('\n')
      return `Aumento #${i + 1} (${time} · ${resp}):\n${lines}`
    }).join('\n')
  }

  const consolidated = '\n\nTOTAL A RENDICIÓN:\n' + [...loaded.values()].map(
    (row) => `• ${row.productName}: ${row.totalLoaded} ${row.unitType === 'kg' ? 'kg' : 'paq'}`,
  ).join('\n')

  return `${header}\n\nCARGA INICIAL:\n${initialLines}${additionsText}${consolidated}\n\nGenerado el ${new Date().toLocaleString('es-BO')} · Embutidos San José`
}

export function getGmailComposeUrl(subject: string, body: string): string {
  return `https://mail.google.com/mail/?view=cm&fs=1&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

export function getOutlookComposeUrl(subject: string, body: string): string {
  return `https://outlook.live.com/mail/0/deeplink/compose?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

export function getMailtoUrl(subject: string, body: string): string {
  return `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

export async function generateDispatchPdf(dispatch: DistDispatch, products: DistProduct[] = []) {

  const doc = new jsPDF({ orientation: 'portrait', format: 'letter' })
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const productsMap = new Map<string, DistProduct>(products.map((p) => [p.id, p]))

  // Header Bar
  doc.setFillColor(200, 16, 46)
  doc.rect(0, 0, pageWidth, 6, 'F')

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(16)
  doc.setTextColor(200, 16, 46)
  doc.text('EMBUTIDOS SAN JOSÉ', 14, 17)

  doc.setFontSize(12)
  doc.setTextColor(30, 41, 59)
  doc.text('HOJA DE DESPACHO Y CONTROL DE CARGA EN RUTA', 14, 24)

  // Metadatos
  doc.setFillColor(248, 250, 252)
  doc.rect(14, 28, pageWidth - 28, 22, 'F')

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  doc.setTextColor(51, 65, 85)
  doc.text(`Despacho N°: ${dispatch.id.slice(-6).toUpperCase()}          Fecha y hora de salida: ${new Date(dispatch.createdAt).toLocaleString('es-BO')}`, 18, 34)
  doc.text(`Ruta asignada: ${dispatch.routeName}          Distribuidor: ${dispatch.distributorName}`, 18, 40)
  doc.text(`Almacén origen: Almacén central          Encargado almacén: ${dispatch.warehouseResponsibleName || 'Registro de almacén'}`, 18, 46)

  // SECCIÓN 1: CARGA INICIAL
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9.5)
  doc.setTextColor(30, 41, 59)
  doc.text('1. CARGA INICIAL (SALIDA DE ALMACÉN)', 14, 56)

  autoTable(doc, {
    startY: 59,
    head: [['Producto', 'Detalle de presentación', 'Lote', 'Vencimiento', 'Normal', 'Merma adicional', 'Total físico', 'Unidad']],
    body: dispatch.lines.map((l) => {
      const prod = productsMap.get(l.productId)
      const pres = getProductPresentation(prod)
      const lot = l.allocations?.[0]?.lotCode || l.lotCode || 'Stock central'
      const exp = l.allocations?.[0]?.expiresOn || l.expiresOn || '—'
      return [
        l.productName,
        pres || '—',
        lot,
        exp,
        l.unitType === 'kg' ? Number(l.normalQuantity ?? (l.quantity - (l.dispatchMerma || 0))).toFixed(2) : String(l.quantity),
        l.unitType === 'kg' ? Number(l.dispatchMerma || 0).toFixed(2) : '0',
        l.unitType === 'kg' ? l.quantity.toFixed(2) : String(l.quantity),
        l.unitType === 'kg' ? 'kg' : 'paquetes',
      ]
    }),
    theme: 'grid',
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8 },
    bodyStyles: { fontSize: 8, cellPadding: 2 },
    rowPageBreak: 'avoid',
    columnStyles: {
      0: { cellWidth: 46, fontStyle: 'bold' },
      1: { cellWidth: 35, textColor: [71, 85, 105] },
      2: { cellWidth: 22 },
      3: { cellWidth: 20 },
      4: { cellWidth: 17, halign: 'right' },
      5: { cellWidth: 17, halign: 'right' },
      6: { cellWidth: 17, halign: 'right', fontStyle: 'bold' },
      7: { cellWidth: 13.9, halign: 'center' },
    },
    margin: { top: 14, bottom: 14, left: 14, right: 14 },
  })

  // SECCIÓN 2: AUMENTOS EN RUTA
  let y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8

  const activeAdditions = (dispatch.additions || []).filter((a) => !a.voided)
  if (activeAdditions.length > 0) {
    if (y > pageHeight - 35) {
      doc.addPage()
      y = 20
    }
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(180, 83, 9)
    doc.text('2. AUMENTOS DE CARGA REGISTRADOS DURANTE EL DÍA', 14, y)

    activeAdditions.forEach((add, i) => {
      if (y > pageHeight - 30) {
        doc.addPage()
        y = 15
      }
      y += 5
      doc.setFillColor(254, 243, 199)
      doc.rect(14, y, pageWidth - 28, 7.5, 'F')
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(8)
      doc.setTextColor(146, 64, 14)
      const time = new Date(add.createdAt).toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit' })
      const resp = add.warehouseResponsibleName || add.createdByName || 'Almacén'
      doc.text(`AUMENTO #${i + 1}  ·  HORA: ${time}  ·  ENCARGADO: ${resp}`, 18, y + 5)

      autoTable(doc, {
        startY: y + 8,
        head: [['Producto', 'Detalle de presentación', 'Lote asignado', 'Vencimiento', 'Normal', 'Merma adicional', 'Total físico añadido', 'Unidad']],
        body: add.quantityByProduct.map((l) => {
          const prod = productsMap.get(l.productId)
          const pres = getProductPresentation(prod)
          const lot = l.allocations?.[0]?.lotCode || l.lotCode || 'Stock almacén'
          const exp = l.allocations?.[0]?.expiresOn || l.expiresOn || '—'
          return [
            l.productName,
            pres || '—',
            lot,
            exp,
            l.unitType === 'kg' ? Number(l.normalQuantity ?? (l.quantity - (l.dispatchMerma || 0))).toFixed(2) : `+${String(l.quantity)}`,
            l.unitType === 'kg' ? Number(l.dispatchMerma || 0).toFixed(2) : '0',
            `+${l.unitType === 'kg' ? l.quantity.toFixed(2) : String(l.quantity)}`,
            l.unitType === 'kg' ? 'kg' : 'paquetes',
          ]
        }),
        theme: 'grid',
        headStyles: { fillColor: [217, 119, 6], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 7.5 },
        bodyStyles: { fontSize: 7.5, cellPadding: 2, fillColor: [255, 251, 235] },
        rowPageBreak: 'avoid',
        columnStyles: {
          0: { cellWidth: 46, fontStyle: 'bold' },
          1: { cellWidth: 35 },
          2: { cellWidth: 22 },
          3: { cellWidth: 20 },
          4: { cellWidth: 17, halign: 'right' },
          5: { cellWidth: 17, halign: 'right' },
          6: { cellWidth: 17, halign: 'right', fontStyle: 'bold', textColor: [180, 83, 9] },
          7: { cellWidth: 13.9, halign: 'center', textColor: [180, 83, 9] },
        },
        margin: { top: 14, bottom: 14, left: 14, right: 14 },
      })
      y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY
    })
    y += 8
  }

  // SECCIÓN 3: CONSOLIDADO A RENDICIÓN
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8
  if (y > pageHeight - 35) {
    doc.addPage()
    y = 20
  }
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9.5)
  doc.setTextColor(30, 41, 59)
  doc.text('3. CONSOLIDADO TOTAL ENTREGADO A LA RUTA (CARGA INICIAL + AUMENTOS)', 14, y)

  const loadedMap = computeLoadedByProduct(dispatch)
  autoTable(doc, {
    startY: y + 3,
    head: [['Producto', 'Detalle de presentación', 'Carga inicial', 'Aumentos', 'Merma adicional', 'TOTAL A RENDICIÓN', 'Unidad']],
    body: [...loadedMap.entries()].map(([productId, row]) => {
      const prod = productsMap.get(productId)
      const pres = getProductPresentation(prod)
      return [
        row.productName,
        pres || '—',
        row.unitType === 'kg' ? row.initialDispatch.toFixed(2) : String(row.initialDispatch),
        row.additions > 0 ? `+${row.unitType === 'kg' ? row.additions.toFixed(2) : String(row.additions)}` : '0',
        row.unitType === 'kg' ? row.dispatchMerma.toFixed(2) : '0',
        row.unitType === 'kg' ? row.totalLoaded.toFixed(2) : String(row.totalLoaded),
        row.unitType === 'kg' ? 'kg' : 'paquetes',
      ]
    }),
    theme: 'grid',
    headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8 },
    bodyStyles: { fontSize: 8, cellPadding: 2 },
    rowPageBreak: 'avoid',
    columnStyles: {
      0: { cellWidth: 48, fontStyle: 'bold' },
      1: { cellWidth: 36 },
      2: { cellWidth: 21, halign: 'right' },
      3: { cellWidth: 19, halign: 'right', textColor: [180, 83, 9] },
      4: { cellWidth: 20, halign: 'right', textColor: [180, 83, 9] },
      5: { cellWidth: 29, halign: 'right', fontStyle: 'bold', textColor: [200, 16, 46] },
      6: { cellWidth: 14.9, halign: 'center' },
    },
    margin: { top: 14, bottom: 14, left: 14, right: 14 },
  })

  // SECCIÓN 4: CORRECCIONES AUDITADAS (si existen)
  if (dispatch.corrections && dispatch.corrections.length > 0) {
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8
    if (y > pageHeight - 35) {
      doc.addPage()
      y = 20
    }
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(180, 83, 9)
    doc.text('4. CORRECCIONES AUDITADAS DE CARGA (AUMENTOS / DISMINUCIONES)', 14, y)

    autoTable(doc, {
      startY: y + 3,
      head: [['Hora', 'Tipo', 'Producto', 'Cant. Anterior', 'Cant. Nueva', 'Ajuste', 'Motivo', 'Responsable']],
      body: dispatch.corrections.map((c) => {
        const time = new Date(c.correctedAt).toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit' })
        const delta = c.newQuantity - c.oldQuantity
        const deltaText = `${delta > 0 ? '+' : ''}${c.unitType === 'kg' ? delta.toFixed(2) : String(delta)}`
        return [
          time,
          c.targetType === 'initial' ? 'Carga Inicial' : 'Aumento',
          c.productName,
          c.unitType === 'kg' ? c.oldQuantity.toFixed(2) : String(c.oldQuantity),
          c.unitType === 'kg' ? c.newQuantity.toFixed(2) : String(c.newQuantity),
          deltaText,
          c.reason,
          c.correctedByName,
        ]
      }),
      theme: 'grid',
      headStyles: { fillColor: [180, 83, 9], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 7 },
      bodyStyles: { fontSize: 7, cellPadding: 2, fillColor: [255, 251, 235] },
      rowPageBreak: 'avoid',
      columnStyles: {
        0: { cellWidth: 16 },
        1: { cellWidth: 20 },
        2: { cellWidth: 36, fontStyle: 'bold' },
        3: { cellWidth: 19, halign: 'right' },
        4: { cellWidth: 19, halign: 'right' },
        5: { cellWidth: 16, halign: 'right', fontStyle: 'bold' },
        6: { cellWidth: 38 },
        7: { cellWidth: 23.9 },
      },
      margin: { top: 14, bottom: 14, left: 14, right: 14 },
    })
  }

  // Firmas
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 22
  if (y > pageHeight - 25) {
    doc.addPage()
    y = 35
  }
  doc.setDrawColor(71, 85, 105)
  doc.setLineWidth(0.5)
  doc.line(30, y, 90, y)
  doc.line(125, y, 185, y)

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  doc.setTextColor(71, 85, 105)
  doc.text(`Entrega Almacén (${dispatch.warehouseResponsibleName || 'Almacén'})`, 32, y + 4)
  doc.text(`Recibe Conforme Distribuidor (${dispatch.distributorName})`, 127, y + 4)

  // Encabezado decorativo y pie de página en todas las páginas generadas
  const pageCount = doc.getNumberOfPages()
  for (let page = 1; page <= pageCount; page++) {
    doc.setPage(page)
    doc.setFillColor(200, 16, 46)
    doc.rect(0, 0, pageWidth, 6, 'F')
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(148, 163, 184)
    doc.text(`Generado el: ${new Date().toLocaleString('es-BO')} · Embutidos San José`, 14, pageHeight - 8)
    doc.text(`Página ${page} de ${pageCount}`, pageWidth - 28, pageHeight - 8)
  }

  return doc
}

export async function downloadDispatchPdf(dispatch: DistDispatch, products: DistProduct[] = []): Promise<void> {
  const doc = await generateDispatchPdf(dispatch, products)
  const filename = `Despacho-SanJose-${dispatch.id.slice(-6).toUpperCase()}.pdf`
  await saveReport(
    new Uint8Array(doc.output('arraybuffer')),
    filename,
    'application/pdf',
  )
}

export async function printDispatchSheet(dispatch: DistDispatch, products: DistProduct[] = []): Promise<void> {
  const doc = await generateDispatchPdf(dispatch, products)
  const blob = new Blob([doc.output('arraybuffer')], { type: 'application/pdf' })
  const blobUrl = URL.createObjectURL(blob)
  const iframe = document.createElement('iframe')
  iframe.style.display = 'none'
  iframe.src = blobUrl
  document.body.appendChild(iframe)
  iframe.onload = () => {
    iframe.contentWindow?.print()
    setTimeout(() => {
      document.body.removeChild(iframe)
      URL.revokeObjectURL(blobUrl)
    }, 60_000)
  }
}

export async function shareDispatch(dispatch: DistDispatch, products: DistProduct[] = []): Promise<boolean> {
  const doc = await generateDispatchPdf(dispatch, products)
  const filename = `despacho-san-jose-${dispatch.id.slice(-6)}.pdf`
  const bytes = new Uint8Array(doc.output('arraybuffer'))

  if (Capacitor.isNativePlatform()) {
    let binary = ''
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
    const base64 = btoa(binary)
    const path = `shared/${filename}`
    const written = await Filesystem.writeFile({ path, data: base64, directory: Directory.Cache, recursive: true })
    await Share.share({ title: 'Despacho Embutidos San José', dialogTitle: 'Compartir despacho', files: [written.uri] })
    return true
  }

  const nav = navigator as Navigator & { share?: (data: { title: string; files: File[] }) => Promise<void>; canShare?: (data: { files: File[] }) => boolean }
  const file = new File([bytes], filename, { type: 'application/pdf' })
  if (nav.share && (!nav.canShare || nav.canShare({ files: [file] }))) {
    await nav.share({ title: 'Despacho Embutidos San José', files: [file] })
    return true
  }

  await downloadDispatchPdf(dispatch, products)
  return true
}

export function printClosureTicket(closure: DistClosure): Promise<string> {
  closure = closureRectificationView(closure, closure.rectificationView || 'corrected')
  const latestReopen = closureReopenEvents(closure).at(-1)
  const reopenNote = latestReopen?.reopenedAt
    ? `Reabierto: ${new Date(latestReopen.reopenedAt).toLocaleString('es-BO')}${latestReopen.reason ? ` · ${latestReopen.reason.slice(0, 72)}` : ''}`
    : ''
  return printTicket(
    basePayload(
      'CIERRE DE RUTA',
      `${closure.routeName} - ${closure.distributorName}`,
      closure.products.map((row) => {
        const returned = closureReturnSummary(row)
        const declaredNormal = row.declaredReturnNormal ?? closure.declaredReturns?.[row.productId]
        const declaredMerma = row.declaredReturnMerma ?? closure.declaredReturnMermas?.[row.productId] ?? 0
        const declaredTotal = row.declaredReturn ?? (declaredNormal === undefined ? undefined : Number(declaredNormal) + Number(declaredMerma))
        const declaredText = declaredTotal === undefined
          ? 's/registro'
          : closure.returnDeclarationMode === 'normal_only'
            ? `${declaredNormal} normal (declaración simple)`
            : `normal ${declaredNormal ?? declaredTotal} + merma ${declaredMerma} = ${declaredTotal}`
        return {
          name: row.productName,
          basePrice: 0,
          quantity: row.sold,
          unitLabel: row.unitType === 'kg' ? 'kg vendidos' : 'vendidos',
          lineTotal: 0,
          modifiersText: [`Vendido ${row.sold}`, `Cortesía ${row.courtesy || 0}`, `Debía retornar ${row.expectedReturn}`, `Declarado distribuidor: ${declaredText}`, `Recibido ${row.physicalReturn ?? row.actualReturn + (row.returnMerma || 0) + (row.returnWaste || 0)}${row.physicalReturn === undefined ? ' (aprox.)' : ''}`, `Retorno normal ${returned.normal}`, `Merma recuperable ${returned.recoverableMerma}`, `Total apto recibido ${returned.totalApto}`, `Vuelve al stock vendible ${returned.returnsToSellableStock}; reservado por origen pendiente ${returned.originPendingReceived}${returned.quarantinedSellableOverage > 0 ? ` · ${returned.quarantinedSellableOverage} en cuarentena` : ''}`, `No apto/pérdida ${returned.nonSellable}${row.returnWasteReason ? ` · ${row.returnWasteReason}` : ''}`, `Faltante ${row.shortage ?? 0}`, `Sobrante ${row.overage || 0}`],
        }
      }),
      [closure.status === 'closed'
        ? `EFECTIVO ESPERADO: Bs ${round2(closure.expectedCash).toFixed(2)} | DECLARADO: Bs ${round2(closure.physicalCashDeclared ?? 0).toFixed(2)}`
        : 'Cierre pendiente de completar', reopenNote, closureRectificationLabel(closure), closure.rectification ? `Diferencia original: Bs ${closure.rectification.original.cashDifference.toFixed(2)}` : ''].filter(Boolean).join('\n'),
    ),
    `closure:${closure.id}${closure.rectification ? `:${closure.rectification.id}:${closure.rectificationView}` : ''}`,
  )
}

export async function printOperationalSheet(title: string, subtitle: string, rows: { name: string; detail: string }[], totals: { label: string; value: string }[] = []): Promise<void> {
  const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] || char)
  const now = new Date().toLocaleString('es-BO')
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${escape(title)}</title><style>@page{size:A4;margin:0}*{box-sizing:border-box}body{font-family:Arial;color:#172033;margin:0;padding:18mm}.head{display:flex;gap:20px;align-items:center;border-bottom:4px solid #c8102e}.head img{width:100px}.head h1{margin:0;color:#c8102e}table{width:100%;border-collapse:collapse;margin-top:24px}th{background:#c8102e;color:white;text-align:left;padding:10px}td{padding:11px;border-bottom:1px solid #ddd}.totals{margin-top:22px;margin-left:auto;width:330px}.totals p{display:flex;justify-content:space-between;font-weight:bold}.sign{margin-top:70px;display:flex;justify-content:space-around}.sign span{border-top:1px solid #333;padding:8px 35px}.foot{text-align:center;color:#64748b;margin-top:40px;font-size:11px}</style></head><body><header class="head"><img src="/brand/san-jose-logo.png"><div><h1>${escape(title)}</h1><p>${escape(subtitle)}</p></div></header><table><thead><tr><th>Producto / concepto</th><th>Detalle</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${escape(row.name)}</td><td>${escape(row.detail)}</td></tr>`).join('')}</tbody></table><div class="totals">${totals.map((total) => `<p><span>${escape(total.label)}</span><span>${escape(total.value)}</span></p>`).join('')}</div><div class="sign"><span>Entrega</span><span>Recibe</span></div><p class="foot">Generado el: ${escape(now)} · Embutidos San José</p></body></html>`
  await printHtmlDocument(html, title)
}

export async function generateClosurePdf(closure: DistClosure) {
  closure = closureRectificationView(closure, closure.rectificationView || 'corrected')

  const doc = new jsPDF({ orientation: 'landscape', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()

  // Header Bar
  doc.setFillColor(200, 16, 46)
  doc.rect(0, 0, pageWidth, 6, 'F')

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(16)
  doc.setTextColor(200, 16, 46)
  doc.text('EMBUTIDOS SAN JOSÉ', 14, 17)

  doc.setFontSize(12)
  doc.setTextColor(30, 41, 59)
  const isDirectOrAdmin = closure.closureType === 'admin'
  doc.text(
    isDirectOrAdmin ? 'HOJA DE ARQUEO Y CIERRE DE CAJA ADMINISTRACIÓN' : 'HOJA DE CONCILIACIÓN FÍSICA Y CIERRE DE RUTA',
    14,
    24,
  )

  // Metadatos
  doc.setFillColor(248, 250, 252)
  doc.rect(14, 28, pageWidth - 28, 22, 'F')

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  doc.setTextColor(51, 65, 85)
  const closeDate = closure.closedAt ? new Date(closure.closedAt).toLocaleString('es-BO') : (closure.createdAt ? new Date(closure.createdAt).toLocaleString('es-BO') : 'En curso')
  doc.text(`Cierre N°: ${closure.id.slice(-6).toUpperCase()}          Fecha y hora de cierre: ${closeDate}`, 18, 34)
  doc.text(`Ruta / Canal: ${closure.routeName}          Responsable: ${closure.distributorName}`, 18, 40)
  doc.text(`Recepción almacén: ${closure.warehouseResponsibleName || 'Almacén central'}          Estado: ${closure.status === 'closed' ? 'FINALIZADO' : 'PENDIENTE'}`, 18, 46)

  let y = 54

  if (closure.rectification) {
    const audit = closure.rectification
    const lines = [closureRectificationLabel(closure),
      `${new Date(audit.createdAt).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })} · ${audit.createdByName}`,
      `Motivo: ${audit.reason}`,
      `Diferencia original preservada: Bs ${audit.original.cashDifference.toFixed(2)}. Diferencia conciliada: Bs ${audit.corrected.cashDifference.toFixed(2)}.`,
    ].flatMap(line => doc.splitTextToSize(line, pageWidth - 36))
    doc.setFillColor(239,246,255)
    doc.rect(14,y,pageWidth-28,lines.length*4+6,'F')
    doc.setFontSize(8)
    doc.setTextColor(30,64,175)
    doc.text(lines,18,y+4)
    y += lines.length*4+11
  }

  // Auditoría visible en PDF: conserva cada evento y no inventa datos ausentes.
  const reopenEvents = closureReopenEvents(closure)
  if (reopenEvents.length) {
    for (const [index, event] of reopenEvents.entries()) {
      const lines = [
        `${index === 0 ? 'DOCUMENTO REABIERTO' : 'REAPERTURA'}${event.reopenedAt ? ` · ${new Date(event.reopenedAt).toLocaleString('es-BO')}` : ''}${event.reopenedByName || event.reopenedBy ? ` · ${event.reopenedByName || event.reopenedBy}` : ''}`,
        ...(event.previousClosedAt ? [`Cierre anterior: ${new Date(event.previousClosedAt).toLocaleString('es-BO')}`] : []),
        ...(event.previousWarehouseClosedAt ? [`Recepción anterior de almacén: ${new Date(event.previousWarehouseClosedAt).toLocaleString('es-BO')}`] : []),
        ...(event.reason ? [`Motivo: ${event.reason}`] : []),
      ].flatMap((line) => doc.splitTextToSize(line, pageWidth - 36))
      const blockHeight = Math.max(10, lines.length * 4 + 4)
      doc.setFillColor(254, 243, 199)
      doc.rect(14, y, pageWidth - 28, blockHeight, 'F')
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8)
      doc.setTextColor(146, 64, 14)
      doc.text(lines, 18, y + 4)
      y += blockHeight + 3
    }
    if (closure.closedAt) {
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(8)
      doc.setTextColor(30, 41, 59)
      doc.text(`Cerrado nuevamente: ${new Date(closure.closedAt).toLocaleString('es-BO')}`, 18, y)
      y += 6
    }
  }

  // SECCIÓN 1: PRODUCTOS DEVUELTOS Y VARIACIONES (si existen productos)
  if (closure.products && closure.products.length > 0) {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(30, 41, 59)
    doc.text('1. RENDICIÓN FÍSICA DE PRODUCTOS (DESPACHO VS VENTAS VS DEVOLUCIÓN)', 14, y)

    autoTable(doc, {
      startY: y + 3,
      head: [['Producto', 'Despachado', 'Vendido', 'Cortesía', 'Debía retornar', 'Declarado distribuidor', 'Recibido físico', 'Retorno normal', 'Merma recuperable', 'Total apto recibido', 'Vuelve al stock vendible', 'No apto / pérdida', 'Faltante', 'Sobrante', 'Unidad']],
      body: closure.products.map((row) => [
        row.productName,
        row.unitType === 'kg' ? row.totalLoaded.toFixed(2) : String(row.totalLoaded),
        row.unitType === 'kg' ? row.sold.toFixed(2) : String(row.sold),
        row.unitType === 'kg' ? (row.courtesy || 0).toFixed(2) : String(row.courtesy || 0),
        row.unitType === 'kg' ? row.expectedReturn.toFixed(2) : String(row.expectedReturn),
        (() => { const total = row.declaredReturn ?? (closure.declaredReturns?.[row.productId] === undefined ? undefined : Number(closure.declaredReturns[row.productId]) + Number(closure.declaredReturnMermas?.[row.productId] || 0)); const normal = row.declaredReturnNormal ?? closure.declaredReturns?.[row.productId]; const merma = row.declaredReturnMerma ?? closure.declaredReturnMermas?.[row.productId] ?? 0; return total === undefined ? 'Sin registro' : closure.returnDeclarationMode === 'normal_only' ? `${row.unitType === 'kg' ? Number(normal ?? total).toFixed(2) : String(normal ?? total)} normal (simple)` : normal === undefined ? (row.unitType === 'kg' ? Number(total).toFixed(2) : String(total)) : row.unitType === 'kg' ? `${Number(normal).toFixed(2)} + ${Number(merma).toFixed(2)} = ${Number(total).toFixed(2)}` : String(total) })(),
        (() => { const value = row.physicalReturn ?? row.actualReturn + (row.returnMerma || 0) + (row.returnWaste || 0); const formatted = row.unitType === 'kg' ? Number(value).toFixed(2) : String(value); return row.physicalReturn === undefined ? `${formatted} (aprox.)` : formatted })(),
        row.unitType === 'kg' ? row.actualReturn.toFixed(2) : String(row.actualReturn),
        row.unitType === 'kg' ? (row.returnMerma || 0).toFixed(2) : String(row.returnMerma || 0),
        row.unitType === 'kg' ? (row.actualReturn + (row.returnMerma || 0)).toFixed(2) : String(row.actualReturn + (row.returnMerma || 0)),
        row.unitType === 'kg' ? Math.min(row.expectedReturn, row.actualReturn + (row.returnMerma || 0)).toFixed(2) : String(Math.min(row.expectedReturn, row.actualReturn + (row.returnMerma || 0))),
        row.unitType === 'kg' ? (row.returnWaste || 0).toFixed(2) : String(row.returnWaste || 0),
        row.unitType === 'kg' ? (row.shortage ?? 0).toFixed(2) : String(row.shortage ?? 0),
        row.unitType === 'kg' ? (row.overage || 0).toFixed(2) : String(row.overage || 0),
        row.unitType === 'kg' ? 'kg' : 'paquetes',
      ]),
      theme: 'grid',
      headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 7.5 },
      bodyStyles: { fontSize: 7.5, cellPadding: 2 },
      rowPageBreak: 'avoid',
      columnStyles: {
        0: { cellWidth: pageWidth - 28 - 203, fontStyle: 'bold' },
        1: { cellWidth: 14, halign: 'right' },
        2: { cellWidth: 14, halign: 'right' },
        3: { cellWidth: 14, halign: 'right' },
        4: { cellWidth: 15, halign: 'right' },
        5: { cellWidth: 20, halign: 'right' },
        6: { cellWidth: 17, halign: 'right' },
        7: { cellWidth: 13, halign: 'right', fontStyle: 'bold' },
        8: { cellWidth: 13, halign: 'right' },
        9: { cellWidth: 13, halign: 'right', fontStyle: 'bold' },
        10: { cellWidth: 17, halign: 'right', fontStyle: 'bold' },
        11: { cellWidth: 13, halign: 'right' },
        12: { cellWidth: 13, halign: 'right' },
        13: { cellWidth: 13, halign: 'right' },
        14: { cellWidth: 14, halign: 'center' },
      },
      margin: { left: 14, right: 14 },
    })

    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8
  }

  // El arqueo siempre empieza en una hoja propia; repetir los datos de ruta
  // permite imprimir y firmar esa hoja de manera independiente.
  if (closure.products?.length || closure.rectification || reopenEvents.length) {
    doc.addPage()
    doc.setFillColor(200, 16, 46)
    doc.rect(0, 0, pageWidth, 6, 'F')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(14)
    doc.setTextColor(200, 16, 46)
    doc.text('EMBUTIDOS SAN JOSÉ', 14, 16)
    doc.setFontSize(10)
    doc.setTextColor(30, 41, 59)
    doc.text(isDirectOrAdmin ? 'HOJA DE ARQUEO Y CIERRE DE CAJA ADMINISTRACIÓN' : 'HOJA DE CONCILIACIÓN FÍSICA Y CIERRE DE RUTA', 14, 22)
    doc.setFillColor(248, 250, 252)
    doc.rect(14, 26, pageWidth - 28, 18, 'F')
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(51, 65, 85)
    doc.text(`Cierre N°: ${closure.id.slice(-6).toUpperCase()} · Fecha: ${closeDate}`, 18, 33)
    doc.text(`Ruta / Canal: ${closure.routeName} · Responsable: ${closure.distributorName} · Recibe: ${closure.warehouseResponsibleName || closure.closedBy || 'Administración'}`, 18, 39)
    y = 51
  }

  // SECCIÓN 2: CUADRE FINANCIERO Y EFECTIVO (8 VALORES)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9.5)
  doc.setTextColor(30, 41, 59)
  doc.text('2. CUADRE FINANCIERO Y ARQUEO DE EFECTIVO (8 VALORES)', 14, y)

  const diff = closure.cashDifference
  const diffLabel = diff === 0 ? 'Exacto (Bs 0.00)' : diff > 0 ? `Sobrante (+Bs ${diff.toFixed(2)})` : `Faltante (-Bs ${Math.abs(diff).toFixed(2)})`

  autoTable(doc, {
    startY: y + 3,
    head: [['Concepto financiero', 'Importe (Bs)', 'Observación contable']],
    body: [
      ['1. Ventas en Efectivo', `Bs ${closure.cashSales.toFixed(2)}`, 'Efectivo recaudado de ventas del periodo'],
      ['2. Ventas por QR', `Bs ${closure.qrSales.toFixed(2)}`, 'Transferencias bancarias QR confirmadas'],
      ['3. Crédito Generado', `Bs ${closure.creditGenerated.toFixed(2)}`, 'Ventas a crédito concedidas a clientes'],
      ['4. Cobranzas en Efectivo', `Bs ${closure.cashCollections.toFixed(2)}`, 'Cobros en efectivo de créditos anteriores'],
      ['5. Cobranzas por QR', `Bs ${closure.qrCollections.toFixed(2)}`, 'Cobros por QR de créditos anteriores'],
      ['6. Gastos Operativos de Ruta', `- Bs ${closure.cashExpenses.toFixed(2)}`, 'Combustible, viáticos u otros autorizados'],
      ...(closure.note?.trim() ? [['OBSERVACIONES DEL CIERRE', '', closure.note.trim()]] : []),
      ['7. EFECTIVO ESPERADO EN CAJA', `Bs ${closure.expectedCash.toFixed(2)}`, 'Fórmula: Ventas Ef. + Cobros Ef. - Gastos Ef. ± Reclamos'],
      ['8. EFECTIVO FÍSICO DECLARADO', `Bs ${(closure.physicalCashDeclared ?? 0).toFixed(2)}`, 'Efectivo real contado y entregado'],
      ['DIFERENCIA DE ARQUEO', diffLabel, diff === 0 ? 'Caja cuadrada sin diferencias' : (diff > 0 ? 'Sobrante en caja física' : 'Faltante en caja física')],
    ],
    theme: 'grid',
    headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8 },
    bodyStyles: { fontSize: 8, cellPadding: 2.5 },
    columnStyles: {
      0: { cellWidth: 70, fontStyle: 'bold' },
      1: { cellWidth: 35, halign: 'right', fontStyle: 'bold' },
      2: { cellWidth: pageWidth - 28 - 105, textColor: [71, 85, 105] },
    },
    didParseCell: (data) => {
      const label = String((Array.isArray(data.row.raw) ? data.row.raw[0] : '') || '')
      if (label.startsWith('7. EFECTIVO ESPERADO')) {
        data.cell.styles.fillColor = [241, 245, 249]
        data.cell.styles.fontStyle = 'bold'
      }
      if (label.startsWith('8. EFECTIVO FÍSICO')) {
        data.cell.styles.fillColor = [238, 242, 255]
        data.cell.styles.fontStyle = 'bold'
      }
      if (label === 'DIFERENCIA DE ARQUEO') {
        data.cell.styles.fillColor = diff === 0 ? [236, 253, 245] : (diff > 0 ? [239, 246, 255] : [255, 241, 242])
        data.cell.styles.textColor = diff === 0 ? [6, 95, 70] : (diff > 0 ? [30, 64, 175] : [159, 18, 57])
        data.cell.styles.fontStyle = 'bold'
      }
    },
    margin: { left: 14, right: 14 },
  })

  // Firmas
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 24
  if (y > pageHeight - 20) {
    doc.addPage()
    y = 35
  }

  doc.setDrawColor(71, 85, 105)
  doc.setLineWidth(0.5)
  doc.line(30, y, 90, y)
  doc.line(125, y, 185, y)

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  doc.setTextColor(71, 85, 105)
  doc.text(`Entrega Distribuidor (${closure.distributorName})`, 32, y + 4)
  doc.text(`Recibe Almacén / Admin (${closure.warehouseResponsibleName || closure.closedBy || 'Administración'})`, 127, y + 4)

  // Pie de página
  const pageCount = doc.getNumberOfPages()
  for (let page = 1; page <= pageCount; page++) {
    doc.setPage(page)
    doc.setFontSize(7.5)
    doc.setTextColor(148, 163, 184)
    doc.text(`Generado el: ${new Date().toLocaleString('es-BO')} · Embutidos San José${closure.rectification ? ` · ${closure.rectificationView === 'original' ? 'ORIGINAL PRESERVADO' : 'RECTIFICADO'}` : ''}`, 14, pageHeight - 8)
    doc.text(`Página ${page} de ${pageCount}`, pageWidth - 28, pageHeight - 8)
  }

  return doc
}

function closurePdfFilename(closure: DistClosure) {
  const seller = closure.distributorName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()
  return 'cierre-san-jose-' + (seller || 'vendedor') + '-' + closure.dayKey + '-' + closure.id.replace(/[^a-z0-9_-]/gi, '-') + '.pdf'
}

export async function downloadClosurePdf(closure: DistClosure): Promise<'downloaded' | 'share-fallback'> {
  const doc = await generateClosurePdf(closure)
  const bytes = new Uint8Array(doc.output('arraybuffer'))
  const filename = closurePdfFilename(closure)
  if (Capacitor.isNativePlatform()) {
    let binary = ''
    for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
    if (Capacitor.getPlatform() === "android") {
      if (!Capacitor.isPluginAvailable('SanJoseDocumentPrint')) {
        await shareClosurePdf(closure)
        return 'share-fallback'
      }
      await saveAndroidPdf(filename, btoa(binary))
    } else {
      await Filesystem.writeFile({ path: filename, data: btoa(binary), directory: Directory.Documents })
    }
    return 'downloaded'
  }
  await saveReport(bytes, filename, 'application/pdf')
  return 'downloaded'
}

export async function shareClosurePdf(closure: DistClosure): Promise<boolean> {
  const doc = await generateClosurePdf(closure)
  const filename = closurePdfFilename(closure)
  const bytes = new Uint8Array(doc.output('arraybuffer'))

  if (Capacitor.isNativePlatform()) {
    let binary = ''
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
    const base64 = btoa(binary)
    const path = `shared/${filename}`
    const written = await Filesystem.writeFile({ path, data: base64, directory: Directory.Cache, recursive: true })
    await Share.share({ title: 'Cierre Embutidos San José', dialogTitle: 'Compartir cierre', files: [written.uri] })
    return true
  }

  const nav = navigator as Navigator & { share?: (data: { title: string; files: File[] }) => Promise<void>; canShare?: (data: { files: File[] }) => boolean }
  const file = new File([bytes], filename, { type: 'application/pdf' })
  if (nav.share && (!nav.canShare || nav.canShare({ files: [file] }))) {
    await nav.share({ title: 'Cierre Embutidos San José', files: [file] })
    return true
  }

  await saveReport(bytes, filename, 'application/pdf')
  return true
}

export async function printClosureSheet(closure: DistClosure): Promise<void> {
  const doc = await generateClosurePdf(closure)
  const blob = new Blob([doc.output('arraybuffer')], { type: 'application/pdf' })
  const blobUrl = URL.createObjectURL(blob)
  const iframe = document.createElement('iframe')
  iframe.style.display = 'none'
  iframe.src = blobUrl
  document.body.appendChild(iframe)
  iframe.onload = () => {
    iframe.contentWindow?.print()
    setTimeout(() => {
      document.body.removeChild(iframe)
      URL.revokeObjectURL(blobUrl)
    }, 60_000)
  }
}
