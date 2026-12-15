// Regresión transaccional de integridad de elaboraciones (Bloque A + Bloque B) en Firebase Emulator.
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { initializeTestEnvironment } from '@firebase/rules-unit-testing'

const req = createRequire(new URL('../../functions/package.json', import.meta.url))
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085'
const { initializeApp } = req('firebase-admin/app')
const { getFirestore } = req('firebase-admin/firestore')
const { processCommand } = req('./operations.cjs')

const projectId = 'demo-pachax-audit'
const adminApp = initializeApp({ projectId }, 'qa-processing-integrity')
const db = getFirestore(adminApp)
const root = db.doc('restaurants/sanjose')
const env = await initializeTestEnvironment({
  projectId,
  firestore: { host: '127.0.0.1', port: 8085, rules: fs.readFileSync('firebase/firestore.rules', 'utf8') },
})
const prefix = `pi${Date.now().toString(36)}`
const adminUid = `${prefix}-admin`
const warehouseUid = `${prefix}-wh`

const boliviaDate = (offsetDays = 0) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const date = new Date(`${today}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + offsetDays)
  return date.toISOString().slice(0, 10)
}

const dSrcMfg = boliviaDate(-7)
const dSrcExp = boliviaDate(10)
const dFirstPkg = boliviaDate(-5)
const dToday = boliviaDate(0)
const dFinExp = boliviaDate(25)

const run = async (actor, type, payload, expectedStatus = 'confirmed', operationId = `${prefix}-${Math.random().toString(36).slice(2)}`) => {
  const ref = root.collection('distOperations').doc(operationId)
  await ref.set({
    id: operationId,
    restaurantId: 'sanjose',
    createdBy: actor,
    createdAt: new Date().toISOString(),
    type,
    payload,
    status: 'queued',
  })
  await processCommand(db, ref)
  const doc = (await ref.get()).data()
  if (expectedStatus) assert.equal(doc.status, expectedStatus, `${type}: ${doc.error || 'estado inesperado'}`)
  return { ...doc, operationId }
}

const read = async (col, id) => (await root.collection(col).doc(id).get()).data()

try {
  await root.collection('members').doc(adminUid).set({ role: 'admin', active: true, displayName: 'QA Admin Integridad' })
  await root.collection('members').doc(warehouseUid).set({ role: 'warehouse', active: true, warehouseId: 'central', displayName: 'QA Almacén Integridad' })

  // === CASO A SINTETIZADO: dos documentos internos del mismo lote físico 021226 ===
  const srcPicanteId = `${prefix}-chorizo-crudo-picante-granel`
  const dstPicante1kgId = `${prefix}-sachet-chorizo-crudo-picante-1kg`
  const dstPicante500Id = `${prefix}-sachet-chorizo-crudo-picante-500`
  const dstPrecocidoPicId = `${prefix}-sachet-chorizo-precocido-picante-500`
  const dstCrudoRegularId = `${prefix}-sachet-chorizo-crudo-regular-1kg`
  const dstMortadelaId = `${prefix}-sachet-mortadela-primavera`

  await Promise.all([
    root.collection('distProducts').doc(srcPicanteId).set({
      id: srcPicanteId, restaurantId: 'sanjose', name: 'Chorizo parrillero CRUDO PICANTE granel', unitType: 'kg', active: true, productionCost: 36.63, referencePrice: 40,
    }),
    root.collection('distProducts').doc(dstPicante1kgId).set({
      id: dstPicante1kgId, restaurantId: 'sanjose', name: 'Sachet Chorizo parrillero criollo CRUDO PICANTE 1kg', unitType: 'package', active: true, productionCost: 40, referencePrice: 50,
    }),
    root.collection('distProducts').doc(dstPicante500Id).set({
      id: dstPicante500Id, restaurantId: 'sanjose', name: 'Sachet Chorizo parrillero criollo CRUDO PICANTE 500 GR', unitType: 'package', active: true, productionCost: 20, referencePrice: 26,
    }),
    root.collection('distProducts').doc(dstPrecocidoPicId).set({
      id: dstPrecocidoPicId, restaurantId: 'sanjose', name: 'Sachet Chorizo parrillero PRECOCIDO ahumado PICANTE 500 gr', unitType: 'package', active: true, productionCost: 22, referencePrice: 30,
    }),
    root.collection('distProducts').doc(dstCrudoRegularId).set({
      id: dstCrudoRegularId, restaurantId: 'sanjose', name: 'Sachet Chorizo parrillero criollo CRUDO 1kg', unitType: 'package', active: true, productionCost: 40, referencePrice: 50,
    }),
    root.collection('distProducts').doc(dstMortadelaId).set({
      id: dstMortadelaId, restaurantId: 'sanjose', name: 'Sachet Mortadela PRIMAVERA', unitType: 'package', active: true, productionCost: 8, referencePrice: 12,
    }),
  ])

  const lotDoc1 = `${prefix}-src-021226-doc1`
  const lotDoc2 = `${prefix}-src-021226-doc2`
  const lotDiffOrigin = `${prefix}-src-051226`

  await root.collection('distLots').doc(lotDoc1).set({
    id: lotDoc1, restaurantId: 'sanjose', productId: srcPicanteId, productName: 'Chorizo parrillero CRUDO PICANTE granel',
    unitType: 'kg', lotCode: '021226', manufacturedOn: dSrcMfg, expiresOn: dSrcExp, productionCost: 36.63, quantities: { central: 22 },
  })
  await root.collection('distBalances').doc(`central__${srcPicanteId}`).set({
    id: `central__${srcPicanteId}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: srcPicanteId, unitType: 'kg', quantity: 22,
  })

  // 1. Primera elaboración consume completamente lotDoc1 (22 kg) creando lote terminado 031226 (15 x 1kg + 12 x 500g + 470g descarte)
  const batchA1 = await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-batch-a1`,
    processType: 'bagging',
    sourceProductId: srcPicanteId,
    location: 'central',
    processingDate: dFirstPkg,
    inputWeightG: 22000,
    sourceAllocations: [{ lotId: lotDoc1, quantity: 22, measuredNetWeightG: 22000 }],
    destinations: [
      { id: 'd1', kind: 'finished', productId: dstPicante1kgId, commercialQuantity: 15, netWeightG: 15300, nominalWeightG: 1000, weightBasis: 'measured_total', lotCode: '031226', manufacturedOn: dSrcMfg, packagedOn: dFirstPkg, expiresOn: dFinExp },
      { id: 'd2', kind: 'finished', productId: dstPicante500Id, commercialQuantity: 12, netWeightG: 6230, nominalWeightG: 500, weightBasis: 'measured_total', lotCode: '031226', manufacturedOn: dSrcMfg, packagedOn: dFirstPkg, expiresOn: dFinExp },
      { id: 'd3', kind: 'discard', netWeightG: 470, reason: 'Pedazos verificados' },
    ],
  })
  assert.equal(batchA1.status, 'confirmed')
  assert.equal((await read('distLots', lotDoc1)).quantities.central, 0)

  // BLOQUE B: Intentar transformar crudo picante -> precocido picante, crudo regular o mortadela rechaza ANTES de tocar inventario
  await root.collection('distLots').doc(lotDoc2).set({
    id: lotDoc2, restaurantId: 'sanjose', productId: srcPicanteId, productName: 'Chorizo parrillero CRUDO PICANTE granel',
    unitType: 'kg', lotCode: '021226', manufacturedOn: dSrcMfg, expiresOn: dSrcExp, productionCost: 36.63, quantities: { central: 8.78 },
  })
  await root.collection('distBalances').doc(`central__${srcPicanteId}`).set({
    id: `central__${srcPicanteId}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: srcPicanteId, unitType: 'kg', quantity: 8.78,
  })

  for (const [label, targetId, regex] of [
    ['precocido', dstPrecocidoPicId, /precocido.*crudo/i],
    ['regular', dstCrudoRegularId, /PICANTE.*regular/i],
    ['otra familia', dstMortadelaId, /familia distinta/i],
  ]) {
    const rej = await run(adminUid, 'confirmProcessingBatch', {
      batchId: `${prefix}-bad-target-${label.replace(/\s+/g, '-')}`,
      processType: 'bagging',
      sourceProductId: srcPicanteId,
      location: 'central',
      processingDate: dToday,
      inputWeightG: 8780,
      sourceAllocations: [{ lotId: lotDoc2, quantity: 8.78, measuredNetWeightG: 8780 }],
      destinations: [
        { id: 'f1', kind: 'finished', productId: targetId, commercialQuantity: 9, netWeightG: 8780, weightBasis: 'measured_total', lotCode: '091226', manufacturedOn: dSrcMfg, packagedOn: dToday, expiresOn: dFinExp },
      ],
    }, 'rejected')
    assert.match(rej.error, regex, `servidor debe rechazar destino incompatible (${label})`)
    assert.equal((await read('distLots', lotDoc2)).quantities.central, 8.78, `stock intacto tras rechazo (${label})`)
  }
  console.log('PASS Bloque B servidor: crudo->precocido, picante->regular y otra familia rechazados sin modificar stock')

  // 2. Continuar lote terminado 031226 usando nuevo documento interno lotDoc2 (mismo lote físico 021226)
  // incluso aunque lotDoc1 esté agotado y con otra fecha de embolsado posterior (dToday)
  const batchA2 = await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-batch-a2`,
    processType: 'bagging',
    sourceProductId: srcPicanteId,
    location: 'central',
    processingDate: dToday,
    inputWeightG: 8780,
    sourceAllocations: [{ lotId: lotDoc2, quantity: 8.78, measuredNetWeightG: 8780 }],
    destinations: [
      { id: 'd1', kind: 'finished', productId: dstPicante1kgId, commercialQuantity: 6, netWeightG: 6150, nominalWeightG: 1000, weightBasis: 'measured_total', lotCode: '031226', continuePhysicalLot: true, manufacturedOn: dSrcMfg, packagedOn: dToday, expiresOn: dFinExp },
      { id: 'd2', kind: 'finished', productId: dstPicante500Id, commercialQuantity: 5, netWeightG: 2630, nominalWeightG: 500, weightBasis: 'measured_total', lotCode: '031226', continuePhysicalLot: true, manufacturedOn: dSrcMfg, packagedOn: dToday, expiresOn: dFinExp },
    ],
  })
  assert.equal(batchA2.status, 'confirmed')
  assert.equal((await read('distLots', lotDoc2)).quantities.central, 0)
  assert.equal((await read('distBalances', `central__${dstPicante1kgId}`)).quantity, 21)
  assert.equal((await read('distBalances', `central__${dstPicante500Id}`)).quantity, 17)
  console.log('PASS Caso A servidor: continuación de 031226 usando nuevo documento interno del lote físico 021226 confirmada con balance exacto')

  // 3. Origen realmente incompatible rechazado claramente
  const dDiffMfg = boliviaDate(-3)
  await root.collection('distLots').doc(lotDiffOrigin).set({
    id: lotDiffOrigin, restaurantId: 'sanjose', productId: srcPicanteId, productName: 'Chorizo parrillero CRUDO PICANTE granel',
    unitType: 'kg', lotCode: '051226', manufacturedOn: dDiffMfg, expiresOn: boliviaDate(15), productionCost: 36.63, quantities: { central: 5 },
  })
  await root.collection('distBalances').doc(`central__${srcPicanteId}`).set({
    id: `central__${srcPicanteId}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: srcPicanteId, unitType: 'kg', quantity: 5,
  })
  const mismatchOp = await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-batch-mismatch`,
    processType: 'bagging',
    sourceProductId: srcPicanteId,
    location: 'central',
    processingDate: dToday,
    inputWeightG: 5000,
    sourceAllocations: [{ lotId: lotDiffOrigin, quantity: 5, measuredNetWeightG: 5000 }],
    destinations: [
      { id: 'd1', kind: 'finished', productId: dstPicante1kgId, commercialQuantity: 5, netWeightG: 5000, weightBasis: 'measured_total', lotCode: '031226', continuePhysicalLot: true, manufacturedOn: dSrcMfg, packagedOn: dToday, expiresOn: dFinExp },
    ],
  }, 'rejected')
  assert.match(mismatchOp.error, /origen diferente al registrado en 031226/)
  assert.equal((await read('distLots', lotDiffOrigin)).quantities.central, 5)
  console.log('PASS Origen incompatible rechazado con mensaje descriptivo sin tocar inventario')

  // 4. Multi-lote (A agotado + B parcial): continuar lote terminado C solo con B
  const srcA = `${prefix}-src-a`
  const srcB = `${prefix}-src-b`
  const dABMfg = boliviaDate(-4)
  await root.collection('distLots').doc(srcA).set({
    id: srcA, restaurantId: 'sanjose', productId: srcPicanteId, productName: 'Chorizo parrillero CRUDO PICANTE granel',
    unitType: 'kg', lotCode: '101226A', manufacturedOn: dABMfg, expiresOn: boliviaDate(20), productionCost: 36.63, quantities: { central: 10 },
  })
  await root.collection('distLots').doc(srcB).set({
    id: srcB, restaurantId: 'sanjose', productId: srcPicanteId, productName: 'Chorizo parrillero CRUDO PICANTE granel',
    unitType: 'kg', lotCode: '101226B', manufacturedOn: dABMfg, expiresOn: boliviaDate(20), productionCost: 36.63, quantities: { central: 12 },
  })
  await root.collection('distBalances').doc(`central__${srcPicanteId}`).set({
    id: `central__${srcPicanteId}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: srcPicanteId, unitType: 'kg', quantity: 27,
  })
  await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-subset-init`,
    processType: 'bagging',
    sourceProductId: srcPicanteId,
    location: 'central',
    processingDate: boliviaDate(-2),
    inputWeightG: 15000,
    sourceAllocations: [
      { lotId: srcA, quantity: 10, measuredNetWeightG: 10000 },
      { lotId: srcB, quantity: 5, measuredNetWeightG: 5000 },
    ],
    destinations: [
      { id: 'c1', kind: 'finished', productId: dstPicante1kgId, commercialQuantity: 15, netWeightG: 15000, weightBasis: 'measured_total', lotCode: 'LOT-C', manufacturedOn: dABMfg, packagedOn: boliviaDate(-2), expiresOn: dFinExp },
    ],
  })
  assert.equal((await read('distLots', srcA)).quantities.central, 0)
  // Ahora srcA está agotado (0 kg) y srcB tiene 7 kg. Continuar LOT-C usando solo srcB!
  const subsetCont = await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-subset-cont`,
    processType: 'bagging',
    sourceProductId: srcPicanteId,
    location: 'central',
    processingDate: dToday,
    inputWeightG: 7000,
    sourceAllocations: [{ lotId: srcB, quantity: 7, measuredNetWeightG: 7000 }],
    destinations: [
      { id: 'c1', kind: 'finished', productId: dstPicante1kgId, commercialQuantity: 7, netWeightG: 7000, weightBasis: 'measured_total', lotCode: 'LOT-C', continuePhysicalLot: true, manufacturedOn: dABMfg, packagedOn: dToday, expiresOn: dFinExp },
    ],
  })
  assert.equal(subsetCont.status, 'confirmed')
  assert.equal((await read('distLots', srcB)).quantities.central, 0)
  console.log('PASS Subconjunto con lote agotado confirmado sin exigir consumo ficticio del lote agotado')

  // 5. Producto nuevo configurado explícitamente con processingConfig
  const customProduct = `${prefix}-custom-config`
  await root.collection('distProducts').doc(customProduct).set({
    id: customProduct, restaurantId: 'sanjose', name: 'Presentación Especial Picante 250g', unitType: 'package', active: true, productionCost: 10, referencePrice: 15,
    processingConfig: { sourceProductId: srcPicanteId, allowedSourceProductIds: [srcPicanteId], allowedProcessTypes: ['bagging'], thermalState: 'raw', flavorProfile: 'spicy', smoked: false },
  })
  const rejectedPortion = await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-custom-portion`,
    processType: 'portioning',
    sourceProductId: srcPicanteId,
    location: 'central',
    processingDate: dToday,
    inputWeightG: 1000,
    sourceAllocations: [{ lotId: lotDiffOrigin, quantity: 1, measuredNetWeightG: 1000 }],
    destinations: [
      { id: 'cu', kind: 'finished', productId: customProduct, commercialQuantity: 4, netWeightG: 1000, weightBasis: 'measured_total', lotCode: 'CUSTOM-1', manufacturedOn: dDiffMfg, packagedOn: dToday, expiresOn: dFinExp },
    ],
  }, 'rejected')
  assert.match(rejectedPortion.error, /no está habilitado para Porcionado/)
  const okBagging = await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-custom-bagging`,
    processType: 'bagging',
    sourceProductId: srcPicanteId,
    location: 'central',
    processingDate: dToday,
    inputWeightG: 1000,
    sourceAllocations: [{ lotId: lotDiffOrigin, quantity: 1, measuredNetWeightG: 1000 }],
    destinations: [
      { id: 'cu', kind: 'finished', productId: customProduct, commercialQuantity: 4, netWeightG: 1000, weightBasis: 'measured_total', lotCode: 'CUSTOM-1', manufacturedOn: dDiffMfg, packagedOn: dToday, expiresOn: dFinExp },
    ],
  })
  assert.equal(okBagging.status, 'confirmed')
  console.log('PASS Configuración explícita de producto nuevo en catálogo verificada en backend')

  // 6. Permiso de descarte de Almacén rechazado sin cambiar stock
  const whDiscard = await run(warehouseUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-wh-discard`,
    processType: 'bagging',
    sourceProductId: srcPicanteId,
    location: 'central',
    processingDate: dToday,
    inputWeightG: 1000,
    sourceAllocations: [{ lotId: lotDiffOrigin, quantity: 1, measuredNetWeightG: 1000 }],
    destinations: [{ id: 'd', kind: 'discard', netWeightG: 1000, reason: 'Merma física de prueba' }],
  }, 'rejected')
  assert.match(whDiscard.error, /descarte real requiere aprobación directa/)
  assert.equal((await read('distLots', lotDiffOrigin)).quantities.central, 4)
  console.log('PASS Permiso de descarte Almacén vs Administración verificado')

  // 7. Viena Granel 1 rechaza COCTELERA / Agua y permite Clásico
  const vienaGranel1Id = `${prefix}-gra-viena-1`
  const vienaClasicoId = `${prefix}-viena-clasico`
  const vienaCocteleraId = `${prefix}-viena-coctelera`
  const vienaLotId = `${prefix}-viena-lot`
  await Promise.all([
    root.collection('distProducts').doc(vienaGranel1Id).set({
      id: vienaGranel1Id, restaurantId: 'sanjose', name: 'Salchicha tipo VIENA Granel 1', unitType: 'kg', active: true, productionCost: 24, referencePrice: 30,
    }),
    root.collection('distProducts').doc(vienaClasicoId).set({
      id: vienaClasicoId, restaurantId: 'sanjose', name: 'Sachet Salchicha tipo Viena Clásico 420 gr', unitType: 'package', active: true, productionCost: 12, referencePrice: 16,
    }),
    root.collection('distProducts').doc(vienaCocteleraId).set({
      id: vienaCocteleraId, restaurantId: 'sanjose', name: 'Sachet Salchicha tipo Viena COCTELERA 500 gr', unitType: 'package', active: true, productionCost: 14, referencePrice: 18,
    }),
    root.collection('distLots').doc(vienaLotId).set({
      id: vienaLotId, restaurantId: 'sanjose', productId: vienaGranel1Id, productName: 'Salchicha tipo VIENA Granel 1',
      unitType: 'kg', lotCode: '121226', manufacturedOn: dDiffMfg, expiresOn: boliviaDate(15), productionCost: 24, quantities: { central: 5 },
    }),
    root.collection('distBalances').doc(`central__${vienaGranel1Id}`).set({
      id: `central__${vienaGranel1Id}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: vienaGranel1Id, unitType: 'kg', quantity: 5,
    }),
  ])
  const rejCoctelera = await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-viena-coctelera-rej`,
    processType: 'bagging',
    sourceProductId: vienaGranel1Id,
    location: 'central',
    processingDate: dToday,
    inputWeightG: 1000,
    sourceAllocations: [{ lotId: vienaLotId, quantity: 1, measuredNetWeightG: 1000 }],
    destinations: [
      { id: 'vc', kind: 'finished', productId: vienaCocteleraId, commercialQuantity: 2, netWeightG: 1000, weightBasis: 'measured_total', lotCode: 'VIENA-C1', manufacturedOn: dDiffMfg, packagedOn: dToday, expiresOn: dFinExp },
    ],
  }, 'rejected')
  assert.match(rejCoctelera.error, /variedad/i)
  const okVienaClasico = await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-viena-clasico-ok`,
    processType: 'bagging',
    sourceProductId: vienaGranel1Id,
    location: 'central',
    processingDate: dToday,
    inputWeightG: 1000,
    sourceAllocations: [{ lotId: vienaLotId, quantity: 1, measuredNetWeightG: 1000 }],
    destinations: [
      { id: 'vok', kind: 'finished', productId: vienaClasicoId, commercialQuantity: 2, netWeightG: 1000, weightBasis: 'measured_total', lotCode: 'VIENA-K1', manufacturedOn: dDiffMfg, packagedOn: dToday, expiresOn: dFinExp },
    ],
  })
  assert.equal(okVienaClasico.status, 'confirmed')
  console.log('PASS Salchicha tipo VIENA Granel 1 restringida a Clásico en backend')

  // 8. Bloqueo de origen ambiguo en backend (mismo código/fechas con costo histórico distinto)
  const ambiguousLotId = `${prefix}-src-021226-ambig-cost`
  await root.collection('distLots').doc(ambiguousLotId).set({
    id: ambiguousLotId, restaurantId: 'sanjose', productId: srcPicanteId, productName: 'Chorizo parrillero CRUDO PICANTE granel',
    unitType: 'kg', lotCode: '021226', manufacturedOn: dSrcMfg, expiresOn: dSrcExp, productionCost: 42.1, quantities: { central: 2 },
  })
  await root.collection('distBalances').doc(`central__${srcPicanteId}`).set({
    id: `central__${srcPicanteId}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: srcPicanteId, unitType: 'kg', quantity: 6,
  })
  const rejAmbiguous = await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-ambiguous-rej`,
    processType: 'bagging',
    sourceProductId: srcPicanteId,
    location: 'central',
    processingDate: dToday,
    inputWeightG: 1000,
    sourceAllocations: [{ lotId: ambiguousLotId, quantity: 1, measuredNetWeightG: 1000 }],
    destinations: [
      { id: 'am', kind: 'finished', productId: dstPicante1kgId, commercialQuantity: 1, netWeightG: 1000, weightBasis: 'measured_total', lotCode: '031226', continuePhysicalLot: true, manufacturedOn: dSrcMfg, packagedOn: dToday, expiresOn: dFinExp },
    ],
  }, 'rejected')
  assert.match(rejAmbiguous.error, /procedencia o costo histórico diferente/i)
  console.log('PASS Continuación con origen ambiguo (costo/procedencia distinta) bloqueada en backend')

  // 9. Incidente real TARATEÑO (portioning -> bagging en lote físico existente 121226 desde 101226)
  const tarSrcId = `${prefix}-tar-freir-granel`
  const tarDstId = `${prefix}-tar-500g`
  const tarSrcLotId = `${prefix}-tar-101226`
  await Promise.all([
    root.collection('distProducts').doc(tarSrcId).set({
      id: tarSrcId, restaurantId: 'sanjose', name: 'Chorizo de FREIR a granel', unitType: 'kg', active: true, productionCost: 36.59, referencePrice: 42,
    }),
    root.collection('distProducts').doc(tarDstId).set({
      id: tarDstId, restaurantId: 'sanjose', name: 'Sachet Chorizo de freír tipo TARATEÑO 500G', unitType: 'package', documentedPackageWeightKg: 0.5, active: true, productionCost: 19, referencePrice: 25,
    }),
    root.collection('distLots').doc(tarSrcLotId).set({
      id: tarSrcLotId, restaurantId: 'sanjose', productId: tarSrcId, productName: 'Chorizo de FREIR a granel',
      unitType: 'kg', lotCode: '101226', manufacturedOn: dSrcMfg, expiresOn: dSrcExp, productionCost: 36.59, quantities: { central: 24.62 },
    }),
    root.collection('distBalances').doc(`central__${tarSrcId}`).set({
      id: `central__${tarSrcId}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: tarSrcId, unitType: 'kg', quantity: 24.62,
    }),
  ])
  const tarInit = await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-tar-init-portion`,
    processType: 'portioning',
    sourceProductId: tarSrcId,
    location: 'central',
    processingDate: dFirstPkg,
    inputWeightG: 16860,
    sourceAllocations: [{ lotId: tarSrcLotId, quantity: 16.86, measuredNetWeightG: 16860 }],
    destinations: [
      { id: 'd-tar-1', kind: 'finished', productId: tarDstId, commercialQuantity: 32, netWeightG: 16320, nominalWeightG: 500, weightBasis: 'measured_total', lotCode: '121226', manufacturedOn: dSrcMfg, packagedOn: dFirstPkg, expiresOn: dFinExp },
      { id: 'd-tar-2', kind: 'discard', netWeightG: 540, reason: 'PEDAZOS' },
    ],
  })
  assert.equal(tarInit.status, 'confirmed')
  assert.equal((await read('distLots', tarSrcLotId)).quantities.central, 7.76)

  const tarCont = await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-tar-cont-bagging`,
    processType: 'bagging',
    sourceProductId: tarSrcId,
    location: 'central',
    processingDate: dToday,
    inputWeightG: 4120,
    sourceAllocations: [{ lotId: tarSrcLotId, quantity: 4.12, measuredNetWeightG: 4120 }],
    destinations: [
      { id: 'd-tar-c1', kind: 'finished', productId: tarDstId, commercialQuantity: 8, netWeightG: 4020, nominalWeightG: 500, weightBasis: 'measured_total', lotCode: '121226', continuePhysicalLot: true, manufacturedOn: dSrcMfg, packagedOn: dFirstPkg, expiresOn: dFinExp },
      { id: 'd-tar-c2', kind: 'discard', netWeightG: 100, reason: 'REVENTADOS' },
    ],
  })
  assert.equal(tarCont.status, 'confirmed')
  assert.equal((await read('distLots', tarSrcLotId)).quantities.central, 3.64)
  assert.equal((await read('distBalances', `central__${tarDstId}`)).quantity, 40)
  console.log('PASS TARATEÑO portioning -> bagging confirmado en backend (saldo 7.76 -> 3.64 kg, 40 paquetes)')

  // 10. Segunda familia (Mortadela bagging -> portioning) y bloqueo explícito si lote previo es repackaging
  const mortSrcId = `${prefix}-mort-jam-granel`
  const mortDstId = `${prefix}-mort-jam-500`
  const mortSrcLotId = `${prefix}-mort-lot-1`
  await Promise.all([
    root.collection('distProducts').doc(mortSrcId).set({
      id: mortSrcId, restaurantId: 'sanjose', name: 'Mortadela JAMONADA Granel', unitType: 'kg', active: true, productionCost: 22, referencePrice: 30,
    }),
    root.collection('distProducts').doc(mortDstId).set({
      id: mortDstId, restaurantId: 'sanjose', name: 'Mortadela jamonada PORCIONADA de 0.5 KG', unitType: 'package', documentedPackageWeightKg: 0.5, active: true, productionCost: 11, referencePrice: 16,
    }),
    root.collection('distLots').doc(mortSrcLotId).set({
      id: mortSrcLotId, restaurantId: 'sanjose', productId: mortSrcId, productName: 'Mortadela JAMONADA Granel',
      unitType: 'kg', lotCode: 'M1012', manufacturedOn: dSrcMfg, expiresOn: dSrcExp, productionCost: 22, quantities: { central: 5 },
    }),
    root.collection('distBalances').doc(`central__${mortSrcId}`).set({
      id: `central__${mortSrcId}`, restaurantId: 'sanjose', locationKind: 'central', warehouseId: 'central', productId: mortSrcId, unitType: 'kg', quantity: 5,
    }),
  ])
  await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-mort-bagging-1`,
    processType: 'bagging',
    sourceProductId: mortSrcId,
    location: 'central',
    processingDate: dFirstPkg,
    inputWeightG: 2000,
    sourceAllocations: [{ lotId: mortSrcLotId, quantity: 2, measuredNetWeightG: 2000 }],
    destinations: [
      { id: 'm1', kind: 'finished', productId: mortDstId, commercialQuantity: 4, netWeightG: 2000, nominalWeightG: 500, weightBasis: 'measured_total', lotCode: 'MORT-12', manufacturedOn: dSrcMfg, packagedOn: dFirstPkg, expiresOn: dFinExp },
    ],
  })
  const mortPortionCont = await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-mort-portion-2`,
    processType: 'portioning',
    sourceProductId: mortSrcId,
    location: 'central',
    processingDate: dToday,
    inputWeightG: 1000,
    sourceAllocations: [{ lotId: mortSrcLotId, quantity: 1, measuredNetWeightG: 1000 }],
    destinations: [
      { id: 'm2', kind: 'finished', productId: mortDstId, commercialQuantity: 2, netWeightG: 1000, nominalWeightG: 500, weightBasis: 'measured_total', lotCode: 'MORT-12', continuePhysicalLot: true, manufacturedOn: dSrcMfg, packagedOn: dToday, expiresOn: dFinExp },
    ],
  })
  assert.equal(mortPortionCont.status, 'confirmed')
  assert.equal((await read('distBalances', `central__${mortDstId}`)).quantity, 6)

  // Lote previo registrado como repackaging debe seguir bloqueando bagging
  const repackPrevBatch = `${prefix}-repack-batch`
  await root.collection('distProcessingBatches').doc(repackPrevBatch).set({
    id: repackPrevBatch, restaurantId: 'sanjose', status: 'confirmed', processType: 'repackaging', sourceProductId: mortSrcId,
  })
  await root.collection('distLots').doc(`${prefix}-repack-fin`).set({
    id: `${prefix}-repack-fin`, restaurantId: 'sanjose', productId: mortDstId, productName: 'Mortadela jamonada PORCIONADA de 0.5 KG',
    unitType: 'package', lotCode: 'MORT-REPACK', manufacturedOn: dSrcMfg, packagedOn: dFirstPkg, expiresOn: dFinExp, productionCost: 11, quantities: { central: 0 },
    processingBatchId: repackPrevBatch, processingDestinationKind: 'finished', processingSourceLotIds: [mortSrcLotId],
  })
  const rejRepackCont = await run(adminUid, 'confirmProcessingBatch', {
    batchId: `${prefix}-mort-repack-rej`,
    processType: 'bagging',
    sourceProductId: mortSrcId,
    location: 'central',
    processingDate: dToday,
    inputWeightG: 1000,
    sourceAllocations: [{ lotId: mortSrcLotId, quantity: 1, measuredNetWeightG: 1000 }],
    destinations: [
      { id: 'mr', kind: 'finished', productId: mortDstId, commercialQuantity: 2, netWeightG: 1000, weightBasis: 'measured_total', lotCode: 'MORT-REPACK', continuePhysicalLot: true, manufacturedOn: dSrcMfg, packagedOn: dToday, expiresOn: dFinExp },
    ],
  }, 'rejected')
  assert.match(rejRepackCont.error, /tipo de elaboración.*no es compatible/i)
  console.log('PASS Segunda familia bagging->portioning confirmada y repackaging rechazado con mensaje claro')

  console.log('ALL PROCESSING INTEGRITY E2E EMULATOR TESTS PASSED')
} finally {
  await env.cleanup()
  await adminApp.delete()
}
