import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { evaluateLotContinuation, isCompatiblePrimaryProcessType } from '../src/modules/distribution/domain/processingContinuation.ts'
import { evaluateProductCompatibility } from '../src/modules/distribution/domain/processingCompatibility.ts'

const req = createRequire(import.meta.url)
const backendCont = req('../functions/processing-continuation.cjs')
const backendCompat = req('../functions/processing-compatibility.cjs')

const makeProduct = (id, name, unitType, processingConfig) => ({
  id,
  name,
  unitType,
  category: unitType === 'kg' ? 'Granel' : 'Al vacio',
  referencePrice: 20,
  active: true,
  sortOrder: 0,
  restaurantId: 'sanjose',
  createdAt: '2026-10-01T00:00:00Z',
  ...(processingConfig ? { processingConfig } : {}),
})

const makeLot = (partial) => ({
  restaurantId: 'sanjose',
  productName: partial.productId,
  unitType: 'kg',
  manufacturedOn: '2026-12-10',
  expiresOn: '2026-12-20',
  productionCost: 30,
  quantities: { central: 0 },
  quarantined: false,
  legacy: false,
  createdAt: '2026-12-10T10:00:00Z',
  createdBy: 'qa-admin',
  ...partial,
})

assert.equal(
  isCompatiblePrimaryProcessType('portioning', 'bagging'),
  backendCont.isCompatiblePrimaryProcessType('portioning', 'bagging'),
)
assert.equal(
  isCompatiblePrimaryProcessType('bagging', 'portioning'),
  backendCont.isCompatiblePrimaryProcessType('bagging', 'portioning'),
)
assert.equal(
  isCompatiblePrimaryProcessType('repackaging', 'bagging'),
  backendCont.isCompatiblePrimaryProcessType('repackaging', 'bagging'),
)

const products = {
  tarSrc: makeProduct('sku-chorizo-de-freir-a-granel-muplsf4q', 'Chorizo de FREIR a granel', 'kg'),
  tarDst: makeProduct('vac-chorizo-freir-500', 'Sachet Chorizo de freír tipo TARATEÑO 500G', 'package'),
  picanteSrc: makeProduct('sku-chorizo-parrillero-precocido-picante-gra-mwyv7q81', 'Chorizo parrillero CRUDO PICANTE granel', 'kg'),
  picanteDst: makeProduct('sku-chorizo-parrillero-criollo-picante-1-kg-mupl8ttm', 'Sachet Chorizo parrillero criollo CRUDO PICANTE 1kg', 'package'),
  precocidoDst: makeProduct('sku-chorizo-parrillero-precocido-ahumado-pic-muomke0s', 'Sachet Chorizo parrillero PRECOCIDO ahumado PICANTE 500 gr', 'package'),
  vienaSrc: makeProduct('gra-viena', 'Salchicha tipo VIENA Granel 1', 'kg'),
  vienaClasico: makeProduct('sku-sachet-salchicha-tipo-viena-clasico-420--mxesldnf', 'Sachet Salchicha tipo Viena Clásico 420 gr', 'package'),
  vienaCoctel: makeProduct('vac-viena-coctelera-500', 'Sachet Salchicha tipo Viena COCTELERA 500 gr', 'package'),
  jamonSrc: makeProduct('gra-jamon-cerdo', 'JAMON de cerdo Granel', 'kg'),
  jamonDst: makeProduct('sku-jamon-de-cerdo-porcionado-mw2xnw7q', 'Jamon de cerdo PORCIONADO 1Kg', 'package'),
  mortSrc: makeProduct('sku-mortadela-jamonada-granel--mu5xjuz6', 'Mortadela JAMONADA Granel', 'kg'),
  mortDst: makeProduct('sku-mortadela-jamonada-porcionado-mw2maek0', 'Mortadela jamonada PORCIONADO 1 KG', 'package'),
  tocinoSrc: makeProduct('sku-tocino-ahumado-granel--mu5yrwfw', 'Tocino ahumado granel', 'kg'),
  tocinoDst: makeProduct('vac-tocino-ahumado-150', 'SACHET TOCINO ahumado 140 gr', 'package'),
  serviceDst: makeProduct('sku-transporte-envios-mwf4d5gv', 'TRANSPORTE - ENVIOS', 'package'),
  customBagOnly: makeProduct('sku-custom-bag', 'Presentación Especial Picante 250g', 'package', {
    sourceProductId: 'sku-chorizo-parrillero-precocido-picante-gra-mwyv7q81',
    allowedProcessTypes: ['bagging'],
    thermalState: 'raw',
    flavorProfile: 'spicy',
    smoked: false,
  }),
}

const sources = [products.tarSrc, products.picanteSrc, products.vienaSrc, products.jamonSrc, products.mortSrc, products.tocinoSrc]
const targets = Object.values(products).filter(p => p.unitType !== 'kg')
for (const src of sources) {
  for (const dst of targets) {
    for (const flow of ['bagging', 'portioning']) {
      const fe = evaluateProductCompatibility(src, dst, flow)
      const be = backendCompat.evaluateProductCompatibility(src, dst, flow)
      assert.equal(fe.compatible, be.compatible, `Compatibilidad FE/BE ${src.name} -> ${dst.name} (${flow})`)
    }
  }
}

const lotTar10 = makeLot({ id: 'intake_tar_10', productId: products.tarSrc.id, lotCode: '101226', productionCost: 36.59, quantities: { central: 7.76 } })
const lotTarAltDoc = makeLot({ id: 'intake_tar_10_b', productId: products.tarSrc.id, lotCode: '101226', productionCost: 36.59, quantities: { central: 5 } })
const lotTarDiffCost = makeLot({ id: 'intake_tar_diff', productId: products.tarSrc.id, lotCode: '101226', productionCost: 40, quantities: { central: 2 } })
const lotTarOther = makeLot({ id: 'intake_tar_other', productId: products.tarSrc.id, lotCode: '081226', manufacturedOn: '2026-12-08', expiresOn: '2026-12-18', quantities: { central: 4 } })
const lotFin12 = makeLot({
  id: 'proc_tar_12',
  productId: products.tarDst.id,
  unitType: 'package',
  lotCode: '121226',
  packagedOn: '2026-12-12',
  expiresOn: '2027-01-12',
  quantities: { central: 32 },
  processingBatchId: 'batch_tar_portion',
  processingProcessType: 'portioning',
  processingDestinationKind: 'finished',
  processingSourceLotIds: [lotTar10.id],
})
const batchTarPortion = { id: 'batch_tar_portion', processType: 'portioning', sourceProductId: products.tarSrc.id, sourceProductName: products.tarSrc.name }
const batchTarBag = { id: 'batch_tar_bag', processType: 'bagging', sourceProductId: products.tarSrc.id, sourceProductName: products.tarSrc.name }
const batchTarRepack = { id: 'batch_tar_repack', processType: 'repackaging', sourceProductId: products.tarSrc.id, sourceProductName: products.tarSrc.name }

const runParityCase = ({ name, allLots, sameCodeLots, selectedSourceLots, prevBatches, processType = 'bagging', sourceProduct = products.tarSrc, targetProduct = products.tarDst, mfg = '2026-12-10', exp = '2027-01-12', expected }) => {
  const fe = evaluateLotContinuation({
    destinationKind: 'finished',
    destinationProductId: targetProduct.id,
    destinationUnitType: targetProduct.unitType,
    destinationLotCode: '121226',
    sourceProductId: sourceProduct.id,
    sourceProductName: sourceProduct.name,
    processType,
    locationKey: 'central',
    allLots,
    selectedSourceLots,
    previousBatchesById: prevBatches,
  })
  const feAllowed = Boolean(fe?.compatible) && mfg === fe?.primaryLot.manufacturedOn && exp === fe?.primaryLot.expiresOn
  const be = backendCont.validateContinuationServer({
    sameCodeLots,
    sourceLotsById: new Map(allLots.map(l => [l.id, l])),
    selectedSourceLots,
    destination: { id: 'dst-1', lotCode: '121226', continuePhysicalLot: true, manufacturedOn: mfg, expiresOn: exp },
    targetProduct,
    sourceProduct,
    processType,
    currentBatchId: 'next-batch',
    previousBatchesById: new Map(Object.entries(prevBatches).filter(([, v]) => Boolean(v))),
  })
  assert.equal(feAllowed, expected, `FE ${name}: ${fe?.problem}`)
  assert.equal(Boolean(be.ok), expected, `BE ${name}: ${be.error}`)
  assert.equal(feAllowed, Boolean(be.ok), `Paridad FE/BE rota en ${name}`)
}

runParityCase({
  name: 'TARATEÑO portioning -> bagging',
  allLots: [lotTar10, lotFin12],
  sameCodeLots: [lotFin12],
  selectedSourceLots: [lotTar10],
  prevBatches: { [batchTarPortion.id]: batchTarPortion },
  processType: 'bagging',
  expected: true,
})
runParityCase({
  name: 'TARATEÑO bagging -> portioning',
  allLots: [lotTar10, { ...lotFin12, processingBatchId: batchTarBag.id, processingProcessType: 'bagging' }],
  sameCodeLots: [{ ...lotFin12, processingBatchId: batchTarBag.id, processingProcessType: 'bagging' }],
  selectedSourceLots: [lotTar10],
  prevBatches: { [batchTarBag.id]: batchTarBag },
  processType: 'portioning',
  expected: true,
})
runParityCase({
  name: 'Mismo lote físico nuevo doc',
  allLots: [lotTar10, lotTarAltDoc, lotFin12],
  sameCodeLots: [lotFin12],
  selectedSourceLots: [lotTarAltDoc],
  prevBatches: { [batchTarPortion.id]: batchTarPortion },
  expected: true,
})
runParityCase({
  name: 'Repackaging previo rechazado',
  allLots: [lotTar10, { ...lotFin12, processingBatchId: batchTarRepack.id, processingProcessType: 'repackaging' }],
  sameCodeLots: [{ ...lotFin12, processingBatchId: batchTarRepack.id, processingProcessType: 'repackaging' }],
  selectedSourceLots: [lotTar10],
  prevBatches: { [batchTarRepack.id]: batchTarRepack },
  expected: false,
})
runParityCase({
  name: 'Producto de origen distinto rechazado',
  allLots: [lotTar10, lotFin12],
  sameCodeLots: [lotFin12],
  selectedSourceLots: [lotTar10],
  prevBatches: { [batchTarPortion.id]: batchTarPortion },
  sourceProduct: products.picanteSrc,
  expected: false,
})
runParityCase({
  name: 'Origen diferente rechazado',
  allLots: [lotTar10, lotTarOther, lotFin12],
  sameCodeLots: [lotFin12],
  selectedSourceLots: [lotTarOther],
  prevBatches: { [batchTarPortion.id]: batchTarPortion },
  expected: false,
})
runParityCase({
  name: 'Costo histórico ambiguo rechazado',
  allLots: [lotTar10, lotTarDiffCost, lotFin12],
  sameCodeLots: [lotFin12],
  selectedSourceLots: [lotTarDiffCost],
  prevBatches: { [batchTarPortion.id]: batchTarPortion },
  expected: false,
})
runParityCase({
  name: 'Fecha de elaboración distinta rechazada',
  allLots: [lotTar10, lotFin12],
  sameCodeLots: [lotFin12],
  selectedSourceLots: [lotTar10],
  prevBatches: { [batchTarPortion.id]: batchTarPortion },
  mfg: '2026-12-11',
  expected: false,
})

console.log('test-processing-parity: 100% paridad frontend/backend en compatibilidad, continuación y rechazos PASS')
