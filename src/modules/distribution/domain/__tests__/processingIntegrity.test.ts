import { evaluateLotContinuation, isCompatiblePrimaryProcessType, physicalSourceLotKey } from '../processingContinuation.ts'
import {
  evaluateProductCompatibility,
  extractProductCompatibilityAttributes,
  getCompatibleDestinationProducts,
  suggestSourceProductForFinished,
} from '../processingCompatibility.ts'
import { normalizeProcessingUiType } from '../processingUi.ts'
import type { DistLot, DistProduct } from '../../types.ts'
import type { ProcessingBatch } from '../processing.ts'

const assert = {
  ok(cond: unknown, msg?: string) {
    if (!cond) throw new Error(msg || 'Assertion failed')
  },
  equal<T>(actual: T, expected: T, msg?: string) {
    if (actual !== expected) throw new Error(`${msg || 'Mismatch'}: esperado ${String(expected)}, recibido ${String(actual)}`)
  },
  notEqual<T>(actual: T, expected: T, msg?: string) {
    if (actual === expected) throw new Error(`${msg || 'Expected different'}: ${String(actual)}`)
  },
  deepEqual(actual: unknown, expected: unknown, msg?: string) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${msg || 'Deep mismatch'}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`)
  },
  match(text: string, regex: RegExp, msg?: string) {
    if (!regex.test(text)) throw new Error(`${msg || 'Regex mismatch'}: "${text}" !~ ${regex}`)
  },
}

const makeProduct = (partial: Partial<DistProduct> & Pick<DistProduct, 'id' | 'name' | 'unitType'>): DistProduct => ({
  category: partial.unitType === 'kg' ? 'Granel' : 'Al vacio',
  referencePrice: 20,
  active: true,
  sortOrder: 0,
  restaurantId: 'sanjose',
  createdAt: '2026-10-01T00:00:00Z',
  ...partial,
})

const makeLot = (partial: Partial<DistLot> & Pick<DistLot, 'id' | 'productId' | 'lotCode'>): DistLot => ({
  restaurantId: 'sanjose',
  productName: partial.productId,
  unitType: 'kg',
  manufacturedOn: '2026-12-02',
  expiresOn: '2026-12-12',
  productionCost: 36.63,
  quantities: { central: 0 },
  quarantined: false,
  legacy: false,
  createdAt: '2026-12-02T10:00:00Z',
  createdBy: 'qa-admin',
  ...partial,
})

// 1. Clave de identidad física
const picanteSrcDoc1 = makeLot({
  id: 'intake_f8b5c438',
  productId: 'sku-chorizo-parrillero-precocido-picante-gra-mwyv7q81',
  lotCode: '021226',
  manufacturedOn: '2026-12-02',
  expiresOn: '2026-12-12',
  quantities: { central: 0 },
})
const picanteSrcDoc2 = makeLot({
  id: 'intake_71834fba',
  productId: 'sku-chorizo-parrillero-precocido-picante-gra-mwyv7q81',
  lotCode: '021226',
  manufacturedOn: '2026-12-02',
  expiresOn: '2026-12-12',
  quantities: { central: 8.78 },
})
const tocinoSameVisibleCode = makeLot({
  id: 'intake_tocino_021226',
  productId: 'sku-tocino-ahumado-granel--mu5yrwfw',
  lotCode: '021226',
  manufacturedOn: '2026-12-02',
  expiresOn: '2027-02-02',
  quantities: { central: 10 },
})
assert.equal(physicalSourceLotKey(picanteSrcDoc1), physicalSourceLotKey(picanteSrcDoc2), 'dos documentos internos del mismo lote físico comparten identidad física')
assert.notEqual(physicalSourceLotKey(picanteSrcDoc1), physicalSourceLotKey(tocinoSameVisibleCode), 'mismo código visible en productos diferentes nunca comparte identidad')

// 2. Caso A real reproducido: continuación con nuevo documento interno del mismo lote físico 021226 aunque el original esté en stock 0
const picanteFinished031226 = makeLot({
  id: 'processing_81cfc08a',
  productId: 'sku-chorizo-parrillero-criollo-picante-1-kg-mupl8ttm',
  unitType: 'package',
  lotCode: '031226',
  manufacturedOn: '2026-12-02',
  packagedOn: '2026-12-03',
  expiresOn: '2027-01-03',
  quantities: { central: 0 },
  processingBatchId: 'processing_batch_8ab54b4b',
  processingDestinationKind: 'finished',
  processingSourceLotIds: ['intake_f8b5c438'],
})
const evalCaseA = evaluateLotContinuation({
  destinationKind: 'finished',
  destinationProductId: picanteFinished031226.productId,
  destinationUnitType: 'package',
  destinationLotCode: '031226',
  sourceProductId: picanteSrcDoc2.productId,
  processType: 'bagging',
  locationKey: 'central',
  allLots: [picanteSrcDoc1, picanteSrcDoc2, picanteFinished031226],
  selectedSourceLots: [picanteSrcDoc2],
})
assert.ok(evalCaseA?.compatible, `Caso A debe ser compatible: ${evalCaseA?.problem}`)
assert.equal(evalCaseA?.compatibilityKind, 'same_physical_new_doc')
assert.match(evalCaseA?.summaryMessage || '', /mismo origen físico registrado/)

// 3. Caso de dos lotes fuente históricos (A agotado + B disponible): continuación usando solo subconjunto B
const jamonLotA = makeLot({ id: 'jamon-a', productId: 'gra-jamon-cerdo', lotCode: '101126', manufacturedOn: '2026-11-10', expiresOn: '2026-12-20', quantities: { central: 0 } })
const jamonLotB = makeLot({ id: 'jamon-b', productId: 'gra-jamon-cerdo', lotCode: '111126', manufacturedOn: '2026-11-11', expiresOn: '2026-12-21', quantities: { central: 12 } })
const jamonFinished = makeLot({
  id: 'jamon-fin-1',
  productId: 'sku-jamon-porcionado-1kg',
  unitType: 'package',
  lotCode: '121126',
  manufacturedOn: '2026-11-10',
  packagedOn: '2026-11-12',
  expiresOn: '2027-01-12',
  quantities: { central: 5 },
  processingBatchId: 'batch-jamon-1',
  processingDestinationKind: 'finished',
  processingSourceLotIds: ['jamon-a', 'jamon-b'],
})
const evalSubset = evaluateLotContinuation({
  destinationKind: 'finished',
  destinationProductId: jamonFinished.productId,
  destinationUnitType: 'package',
  destinationLotCode: '121126',
  sourceProductId: 'gra-jamon-cerdo',
  processType: 'portioning',
  locationKey: 'central',
  allLots: [jamonLotA, jamonLotB, jamonFinished],
  selectedSourceLots: [jamonLotB],
})
assert.ok(evalSubset?.compatible, 'subconjunto con lote histórico agotado debe permitirse sin consumir ficticiamente el lote A')
assert.equal(evalSubset?.compatibilityKind, 'subset_with_exhausted')
assert.equal(evalSubset?.missingHistoricalOrigins.length, 1)
assert.equal(evalSubset?.missingHistoricalOrigins[0].exhausted, true)

// Continuación previa seguida de una 3ª elaboración usando otro subconjunto compatible (multi-step)
const jamonFinished2 = makeLot({
  ...jamonFinished,
  id: 'jamon-fin-2',
  packagedOn: '2026-11-13',
  processingBatchId: 'batch-jamon-2',
  processingSourceLotIds: ['jamon-b'],
})
const evalThirdRound = evaluateLotContinuation({
  destinationKind: 'finished',
  destinationProductId: jamonFinished.productId,
  destinationUnitType: 'package',
  destinationLotCode: '121126',
  sourceProductId: 'gra-jamon-cerdo',
  processType: 'portioning',
  locationKey: 'central',
  allLots: [jamonLotA, jamonLotB, jamonFinished, jamonFinished2],
  selectedSourceLots: [jamonLotB],
})
assert.ok(evalThirdRound?.compatible, 'tercera continuación no falla por diferencia entre origins de registros previos')

// 4. Origen realmente incompatible (Caso B: lote 041226 de Chorizo Crudo viene de 271126/281126, intentan usar 041226)
const crudo27 = makeLot({ id: 'crudo-27', productId: 'gra-chorizo-parrillero-crudo', lotCode: '271126', manufacturedOn: '2026-11-27', expiresOn: '2026-12-07', quantities: { central: 0 } })
const crudo04 = makeLot({ id: 'crudo-04', productId: 'gra-chorizo-parrillero-crudo', lotCode: '041226', manufacturedOn: '2026-12-04', expiresOn: '2026-12-14', quantities: { central: 7.68 } })
const crudoFin041226 = makeLot({
  id: 'crudo-fin-041226',
  productId: 'vac-chorizo-criollo-1kg',
  unitType: 'package',
  lotCode: '041226',
  manufacturedOn: '2026-11-27',
  packagedOn: '2026-12-04',
  expiresOn: '2027-01-04',
  quantities: { central: 0 },
  processingBatchId: 'batch-crudo-04',
  processingDestinationKind: 'finished',
  processingSourceLotIds: ['crudo-27'],
})
const evalMismatch = evaluateLotContinuation({
  destinationKind: 'finished',
  destinationProductId: 'vac-chorizo-criollo-1kg',
  destinationUnitType: 'package',
  destinationLotCode: '041226',
  sourceProductId: 'gra-chorizo-parrillero-crudo',
  processType: 'bagging',
  locationKey: 'central',
  allLots: [crudo27, crudo04, crudoFin041226],
  selectedSourceLots: [crudo04],
})
assert.equal(evalMismatch?.compatible, false)
assert.equal(evalMismatch?.status, 'origin_mismatch')
assert.match(evalMismatch?.problem || '', /041226.*271126/)

// 5. Compatibilidad de productos terminados: catálogo real y productos futuros
const chorizoCrudoPicanteGranel = makeProduct({
  id: 'sku-chorizo-parrillero-precocido-picante-gra-mwyv7q81', // slug engañoso histórico!
  name: 'Chorizo parrillero  CRUDO PICANTE granel',
  unitType: 'kg',
})
const sachetCrudoPicante1kg = makeProduct({
  id: 'sku-chorizo-parrillero-criollo-picante-1-kg-mupl8ttm',
  name: 'Sachet Chorizo parrillero criollo CRUDO PICANTE 1kg',
  unitType: 'package',
})
const sachetPrecocidoPicante500 = makeProduct({
  id: 'sku-chorizo-parrillero-precocido-ahumado-pic-muomke0s',
  name: 'Sachet Chorizo parrillero PRECOCIDO ahumado PICANTE 500 gr',
  unitType: 'package',
})
const sachetCrudoNormal1kg = makeProduct({
  id: 'vac-chorizo-criollo-1kg',
  name: 'Sachet Chorizo parrillero criollo CRUDO 1kg',
  unitType: 'package',
})
const sachetMortadela = makeProduct({
  id: 'vac-mortadela-primavera-200',
  name: 'Sachet Mortadela PRIMAVERA',
  unitType: 'package',
})
const transporteService = makeProduct({
  id: 'sku-transporte-envios-mwf4d5gv',
  name: 'TRANSPORTE - ENVIOS',
  unitType: 'package',
})
const futuroProductoConfigurado = makeProduct({
  id: 'sku-chorizo-premium-nuevo',
  name: 'Presentación Especial 750g',
  unitType: 'package',
  processingConfig: {
    sourceProductId: chorizoCrudoPicanteGranel.id,
    allowedProcessTypes: ['bagging'],
    thermalState: 'raw',
    flavorProfile: 'spicy',
    smoked: false,
  },
})

assert.equal(extractProductCompatibilityAttributes(chorizoCrudoPicanteGranel).thermalState, 'raw', 'no se confunde con la palabra precocido dentro del id')
assert.equal(evaluateProductCompatibility(chorizoCrudoPicanteGranel, sachetCrudoPicante1kg, 'bagging').compatible, true)
const badPrecocido = evaluateProductCompatibility(chorizoCrudoPicanteGranel, sachetPrecocidoPicante500, 'bagging')
assert.equal(badPrecocido.compatible, false)
assert.match(badPrecocido.reason, /precocido.*crudo.*no está permitida mediante Sacheteado/i)
assert.equal(evaluateProductCompatibility(chorizoCrudoPicanteGranel, sachetCrudoNormal1kg, 'bagging').compatible, false, 'picante no puede embolsarse como regular')
assert.equal(evaluateProductCompatibility(chorizoCrudoPicanteGranel, sachetMortadela, 'bagging').compatible, false, 'otra familia rechazada')
assert.equal(evaluateProductCompatibility(chorizoCrudoPicanteGranel, transporteService, 'bagging').compatible, false, 'servicio transporte rechazado')
assert.equal(evaluateProductCompatibility(chorizoCrudoPicanteGranel, futuroProductoConfigurado, 'bagging').compatible, true, 'producto nuevo configurado en catálogo permitido para bagging')
assert.equal(evaluateProductCompatibility(chorizoCrudoPicanteGranel, futuroProductoConfigurado, 'portioning').compatible, false, 'respetar allowedProcessTypes del catálogo')

const allSampleProducts = [
  chorizoCrudoPicanteGranel,
  sachetCrudoPicante1kg,
  sachetPrecocidoPicante500,
  sachetCrudoNormal1kg,
  sachetMortadela,
  transporteService,
  futuroProductoConfigurado,
]
const compatibleList = getCompatibleDestinationProducts(chorizoCrudoPicanteGranel, allSampleProducts, 'bagging')
assert.deepEqual(compatibleList.map(p => p.id), [sachetCrudoPicante1kg.id, futuroProductoConfigurado.id])
const suggested = suggestSourceProductForFinished(sachetCrudoPicante1kg, [chorizoCrudoPicanteGranel])
assert.equal(suggested[0]?.id, chorizoCrudoPicanteGranel.id)

// 6. Viena Granel 1 restringida a Clásico (no Coctelera ni Para el Agua)
const vienaGranel1 = makeProduct({ id: 'gra-viena', name: 'Salchicha tipo VIENA Granel 1', unitType: 'kg' })
const vienaClasico320 = makeProduct({ id: 'vac-viena-clasico-10u-12cm', name: 'Sachet Salchicha tipo VIENA clásico 320 gr. Aprox', unitType: 'package' })
const vienaClasico420 = makeProduct({ id: 'sku-sachet-salchicha-tipo-viena-clasico-420--mxesldnf', name: 'Sachet Salchicha tipo Viena Clásico 420 gr', unitType: 'package' })
const vienaCoctelera = makeProduct({ id: 'vac-viena-coctelera-500', name: 'Sachet Salchicha tipo Viena COCTELERA 500 gr', unitType: 'package' })
const vienaAgua280 = makeProduct({ id: 'vac-viena-agua-10u-12cm', name: 'Sachet Salchicha tipo Viena para el agua PEQUEÑO (280 gr aprox.)', unitType: 'package' })
const compatibleViena = getCompatibleDestinationProducts(vienaGranel1, [vienaGranel1, vienaClasico320, vienaClasico420, vienaCoctelera, vienaAgua280], 'bagging')
assert.deepEqual(compatibleViena.map(p => p.id), [vienaClasico320.id, vienaClasico420.id], 'Viena Granel 1 solo permite presentaciones clásicas')
assert.equal(evaluateProductCompatibility(vienaGranel1, vienaCoctelera, 'bagging').compatible, false)
assert.equal(evaluateProductCompatibility(vienaGranel1, vienaAgua280, 'bagging').compatible, false)

// 7. Bloqueo de origen ambiguo: mismo código y fechas pero distinta procedencia o costo histórico
const picanteSrcDocDifferentCost = makeLot({
  id: 'intake_different_cost',
  productId: picanteSrcDoc1.productId,
  lotCode: '021226',
  manufacturedOn: '2026-12-02',
  expiresOn: '2026-12-12',
  productionCost: 41.5,
  quantities: { central: 5 },
})
const evalAmbiguousCost = evaluateLotContinuation({
  destinationKind: 'finished',
  destinationProductId: picanteFinished031226.productId,
  destinationUnitType: 'package',
  destinationLotCode: '031226',
  sourceProductId: picanteSrcDoc1.productId,
  processType: 'bagging',
  locationKey: 'central',
  allLots: [picanteSrcDoc1, picanteSrcDocDifferentCost, picanteFinished031226],
  selectedSourceLots: [picanteSrcDocDifferentCost],
})
assert.equal(evalAmbiguousCost?.compatible, false)
assert.equal(evalAmbiguousCost?.status, 'ambiguous_origin')
assert.match(evalAmbiguousCost?.problem || '', /procedencia o costo histórico diferente/i)

const picanteSrcDocQuarantine = makeLot({
  id: 'quarantine_release_021226',
  productId: picanteSrcDoc1.productId,
  lotCode: '021226',
  manufacturedOn: '2026-12-02',
  expiresOn: '2026-12-12',
  productionCost: 36.63,
  quarantineResolution: 'released_new_lot',
  quantities: { central: 3 },
})
const evalAmbiguousProv = evaluateLotContinuation({
  destinationKind: 'finished',
  destinationProductId: picanteFinished031226.productId,
  destinationUnitType: 'package',
  destinationLotCode: '031226',
  sourceProductId: picanteSrcDoc1.productId,
  processType: 'bagging',
  locationKey: 'central',
  allLots: [picanteSrcDoc1, picanteSrcDocQuarantine, picanteFinished031226],
  selectedSourceLots: [picanteSrcDocQuarantine],
})
assert.equal(evalAmbiguousProv?.compatible, false)
assert.equal(evalAmbiguousProv?.status, 'ambiguous_origin')

// 8. Continuación entre Sacheteado (bagging) y Porcionado (portioning) — caso TARATEÑO 14/12/2026
assert.equal(isCompatiblePrimaryProcessType('portioning', 'bagging'), true)
assert.equal(isCompatiblePrimaryProcessType('bagging', 'portioning'), true)
assert.equal(isCompatiblePrimaryProcessType('repackaging', 'bagging'), false)

const tarSource = makeProduct({ id: 'sku-chorizo-de-freir-a-granel-muplsf4q', name: 'Chorizo de FREIR a granel', unitType: 'kg' })
const tarDest500 = makeProduct({ id: 'vac-chorizo-freir-500', name: 'Sachet Chorizo de freír tipo TARATEÑO 500G', unitType: 'package', documentedPackageWeightKg: 0.5 })
const tarSourceLot = makeLot({
  id: 'intake_tar_101226',
  productId: tarSource.id,
  lotCode: '101226',
  manufacturedOn: '2026-12-10',
  expiresOn: '2026-12-20',
  productionCost: 36.59,
  quantities: { central: 7.76 },
})
const tarFinished121226 = makeLot({
  id: 'processing_tar_121226',
  productId: tarDest500.id,
  unitType: 'package',
  lotCode: '121226',
  manufacturedOn: '2026-12-10',
  packagedOn: '2026-12-12',
  expiresOn: '2027-01-12',
  productionCost: 18.660938,
  quantities: { central: 32 },
  processingBatchId: 'batch_tar_portioning',
  processingProcessType: 'portioning',
  processingDestinationKind: 'finished',
  processingSourceLotIds: [tarSourceLot.id],
})
const tarBatchPrev = {
  id: 'batch_tar_portioning',
  processType: 'portioning',
  sourceProductId: tarSource.id,
  sourceProductName: tarSource.name,
  status: 'confirmed',
} as unknown as ProcessingBatch

const tarFrontendEval = evaluateLotContinuation({
  destinationKind: 'finished',
  destinationProductId: tarDest500.id,
  destinationUnitType: 'package',
  destinationLotCode: '121226',
  sourceProductId: tarSource.id,
  sourceProductName: tarSource.name,
  processType: 'bagging',
  locationKey: 'central',
  allLots: [tarSourceLot, tarFinished121226],
  selectedSourceLots: [tarSourceLot],
  previousBatchesById: { [tarBatchPrev.id]: tarBatchPrev },
})
assert.equal(tarFrontendEval?.compatible, true, `TARATEÑO frontend debe permitir continuar portioning->bagging: ${tarFrontendEval?.problem}`)

const repackPrevEval = evaluateLotContinuation({
  destinationKind: 'finished',
  destinationProductId: tarDest500.id,
  destinationUnitType: 'package',
  destinationLotCode: '121226',
  sourceProductId: tarSource.id,
  sourceProductName: tarSource.name,
  processType: 'bagging',
  locationKey: 'central',
  allLots: [tarSourceLot, { ...tarFinished121226, processingBatchId: 'batch_repack_prev', processingProcessType: 'repackaging' }],
  selectedSourceLots: [tarSourceLot],
  previousBatchesById: { batch_repack_prev: { ...tarBatchPrev, id: 'batch_repack_prev', processType: 'repackaging' } },
})
assert.equal(repackPrevEval?.compatible, false)
assert.match(repackPrevEval?.problem || '', /tipo de elaboración.*no es compatible/i)

const foreignOriginBatchEval = evaluateLotContinuation({
  destinationKind: 'finished',
  destinationProductId: tarDest500.id,
  destinationUnitType: 'package',
  destinationLotCode: '121226',
  sourceProductId: chorizoCrudoPicanteGranel.id,
  sourceProductName: chorizoCrudoPicanteGranel.name,
  processType: 'bagging',
  locationKey: 'central',
  allLots: [tarSourceLot, tarFinished121226],
  selectedSourceLots: [tarSourceLot],
  previousBatchesById: { [tarBatchPrev.id]: tarBatchPrev },
})
assert.equal(foreignOriginBatchEval?.compatible, false)
assert.match(foreignOriginBatchEval?.problem || '', /producto de origen no coincide/i)

// 9. Recuperación de borrador antiguo
assert.equal(normalizeProcessingUiType('repackaging'), 'bagging')

console.log('processingIntegrity: identidad física, continuación, subconjuntos, ambigüedad, compatibilidad y bloqueos PASS')
