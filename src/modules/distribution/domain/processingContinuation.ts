import type { DistLot } from '../types'
import type { ProcessingBatch } from './processing'

export type ContinuationStatus =
  | 'compatible'
  | 'needs_sources'
  | 'origin_mismatch'
  | 'ambiguous_origin'
  | 'historical_conflict'
  | 'incompatible_lot'

export type ContinuationCompatibilityKind =
  | 'exact'
  | 'same_physical_new_doc'
  | 'subset_with_exhausted'
  | 'subset_partial'

export interface PhysicalOriginGroup {
  physicalKey: string
  productId: string
  lotCode: string
  manufacturedOn: string
  expiresOn: string
  lotIds: string[]
  availableQuantity: number
  exhausted: boolean
}

export interface LotContinuationEvaluation {
  primaryLot: DistLot
  matchingLots: DistLot[]
  status: ContinuationStatus
  compatible: boolean
  compatibilityKind?: ContinuationCompatibilityKind
  problem: string
  summaryMessage: string
  historicalOrigins: PhysicalOriginGroup[]
  selectedOrigins: PhysicalOriginGroup[]
  missingHistoricalOrigins: PhysicalOriginGroup[]
  unexpectedSelectedOrigins: PhysicalOriginGroup[]
}

const PRIMARY_PROCESSING_TYPES = new Set(['bagging', 'portioning'])

const PROCESS_TYPE_LABELS: Record<string, string> = {
  bagging: 'Sacheteado y embolsado',
  portioning: 'Porcionado',
  repackaging: 'Reenvasado',
}

export function formatProcessTypeLabel(processType?: string | null): string {
  const key = String(processType || '').trim()
  return PROCESS_TYPE_LABELS[key] || key || 'Desconocido'
}

/**
 * Sacheteado/embolsado y porcionado transforman materia prima a granel en presentaciones
 * terminadas compatibles entre sí para continuar un mismo lote físico; solo reenvasado es incompatible.
 */
export function isCompatiblePrimaryProcessType(prevType?: string | null, nextType?: string | null): boolean {
  const prev = String(prevType || '').trim()
  const next = String(nextType || '').trim()
  if (!prev || !next) return false
  if (prev === next) return PRIMARY_PROCESSING_TYPES.has(prev)
  return PRIMARY_PROCESSING_TYPES.has(prev) && PRIMARY_PROCESSING_TYPES.has(next)
}

export function normalizeLotCode(code: string | undefined | null): string {
  return String(code || '').trim().toUpperCase()
}

/**
 * Construye una clave de identidad física para un lote de origen.
 * Distingue dos documentos internos del mismo lote físico cuando comparten
 * producto, código visible normalizado, fecha de elaboración y vencimiento.
 * Si falta algún dato estructural, usa su ID interno para evitar falsas coincidencias.
 */
export function physicalSourceLotKey(lot: {
  id: string
  productId?: string
  lotCode?: string
  manufacturedOn?: string
  expiresOn?: string
}): string {
  const productId = String(lot.productId || '').trim()
  const code = normalizeLotCode(lot.lotCode)
  const manufacturedOn = String(lot.manufacturedOn || '').trim()
  const expiresOn = String(lot.expiresOn || '').trim()
  if (productId && code && manufacturedOn && expiresOn) {
    return `phys:${productId}|${code}|${manufacturedOn}|${expiresOn}`
  }
  return `id:${lot.id}`
}

function lotAvailableAtLocation(lot: DistLot | undefined, locationKey?: string): number {
  if (!lot) return 0
  if (locationKey) {
    const physical = Math.max(0, Number(lot.quantities?.[locationKey]) || 0)
    const held = lot.processingUnavailable?.[locationKey]
    return Math.max(0, physical - Number(held?.courtesy || 0) - Number(held?.repackPending || 0) - Number(held?.reviewHold || 0))
  }
  return Object.values(lot.quantities || {}).reduce((sum, value) => sum + Math.max(0, Number(value) || 0), 0)
}

function formatOriginLabel(origin: Pick<PhysicalOriginGroup, 'lotCode' | 'manufacturedOn' | 'expiresOn'>): string {
  const dates = [origin.manufacturedOn ? `elab. ${origin.manufacturedOn}` : '', origin.expiresOn ? `vence ${origin.expiresOn}` : '']
    .filter(Boolean)
    .join(', ')
  return dates ? `${origin.lotCode} (${dates})` : origin.lotCode
}

function lotProvenanceSignature(lot: DistLot): string {
  if (lot.quarantined) return `quarantined:${lot.id}`
  if (lot.legacy) return `legacy:${lot.id}`
  if ((lot as DistLot & { derivedReturn?: unknown }).derivedReturn) return `derived_return:${lot.id}`
  if (lot.processingRepackId) return `repack:${lot.processingRepackId}`
  if (lot.quarantineResolution) return `quarantine_resolved:${lot.quarantineResolution}`
  if (lot.processingBatchId) return `processing:${lot.processingBatchId}`
  return 'intake'
}

function lotHistoricalCostKey(lot: DistLot): string {
  if (lot.productionCost === null || lot.productionCost === undefined || !Number.isFinite(Number(lot.productionCost))) {
    return 'cost:null'
  }
  return `cost:${Math.round(Number(lot.productionCost) * 10000)}`
}

function hasAmbiguousProvenanceOrCost(lots: DistLot[]): boolean {
  if (lots.length <= 1) return false
  const signatures = new Set(lots.map(lot => `${lotProvenanceSignature(lot)}|${lotHistoricalCostKey(lot)}`))
  return signatures.size > 1
}

function buildOriginGroups(
  lotRefs: Array<{ lotId: string; lot?: DistLot; fallbackCode?: string; fallbackProductId?: string }>,
  locationKey?: string,
): PhysicalOriginGroup[] {
  const grouped = new Map<string, PhysicalOriginGroup>()
  for (const ref of lotRefs) {
    const lot = ref.lot
    const productId = lot?.productId || ref.fallbackProductId || ''
    const lotCode = (lot?.lotCode || ref.fallbackCode || ref.lotId).trim()
    const manufacturedOn = String(lot?.manufacturedOn || '').trim()
    const expiresOn = String(lot?.expiresOn || '').trim()
    const key = lot
      ? physicalSourceLotKey(lot)
      : `id:${ref.lotId}`
    const available = lotAvailableAtLocation(lot, locationKey)
    const existing = grouped.get(key)
    if (existing) {
      if (!existing.lotIds.includes(ref.lotId)) {
        existing.lotIds.push(ref.lotId)
        existing.availableQuantity = Math.round((existing.availableQuantity + available) * 1000) / 1000
      }
      existing.exhausted = existing.availableQuantity <= 0
    } else {
      grouped.set(key, {
        physicalKey: key,
        productId,
        lotCode,
        manufacturedOn,
        expiresOn,
        lotIds: [ref.lotId],
        availableQuantity: Math.round(available * 1000) / 1000,
        exhausted: available <= 0,
      })
    }
  }
  return [...grouped.values()]
}

export function evaluateLotContinuation(params: {
  destinationKind: string
  destinationProductId: string
  destinationUnitType?: string
  destinationLotCode: string
  currentBatchId?: string
  sourceProductId?: string
  sourceProductName?: string
  processType?: string
  locationKey?: string
  allLots: DistLot[]
  selectedSourceLots: DistLot[]
  previousBatchesById?: Record<string, ProcessingBatch | null | undefined>
}): LotContinuationEvaluation | null {
  const normalizedCode = normalizeLotCode(params.destinationLotCode)
  if (params.destinationKind !== 'finished' || !params.destinationProductId || !normalizedCode) return null

  const matchingLots = params.allLots
    .filter(lot => lot.productId === params.destinationProductId && normalizeLotCode(lot.lotCode) === normalizedCode)
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || a.id.localeCompare(b.id))

  const primaryLot = matchingLots[0]
  if (!primaryLot) return null

  const lotById = new Map(params.allLots.map(lot => [lot.id, lot]))

  const rawHistoricalRefs: Array<{ lotId: string; lot?: DistLot; fallbackCode?: string; fallbackProductId?: string }> = []
  const rawHistoricalIdSet = new Set<string>()
  for (const item of matchingLots) {
    const ids = (item.processingSourceLotIds && item.processingSourceLotIds.length > 0)
      ? item.processingSourceLotIds
      : (item.processingSourceAllocations || []).map(a => a.sourceLotId).filter(Boolean)
    for (const id of ids) {
      rawHistoricalIdSet.add(id)
      const alloc = (item.processingSourceAllocations || []).find(a => a.sourceLotId === id)
      rawHistoricalRefs.push({
        lotId: id,
        lot: lotById.get(id),
        fallbackCode: alloc?.sourceLotCode,
        fallbackProductId: alloc?.sourceProductId,
      })
    }
  }

  // Para cada origen físico histórico, incluir también otros documentos del mismo producto/lote físico
  // al calcular la disponibilidad actual (para saber si realmente está agotado).
  const historicalOriginsBase = buildOriginGroups(rawHistoricalRefs, params.locationKey)
  const historicalOrigins: PhysicalOriginGroup[] = historicalOriginsBase.map(group => {
    if (!group.physicalKey.startsWith('phys:')) return group
    const siblingDocs = params.allLots.filter(candidate => physicalSourceLotKey(candidate) === group.physicalKey)
    if (siblingDocs.length === 0) return group
    const totalAvailable = siblingDocs.reduce((sum, doc) => sum + lotAvailableAtLocation(doc, params.locationKey), 0)
    return {
      ...group,
      availableQuantity: Math.round(totalAvailable * 1000) / 1000,
      exhausted: totalAvailable <= 0,
    }
  })

  const selectedOrigins = buildOriginGroups(
    params.selectedSourceLots.map(lot => ({ lotId: lot.id, lot })),
    params.locationKey,
  )

  const incompatible = matchingLots.some(item =>
    !item.processingBatchId
    || item.processingBatchId === params.currentBatchId
    || item.processingDestinationKind !== 'finished'
    || Boolean((item as DistLot & { derivedReturn?: unknown }).derivedReturn)
    || Boolean(item.processingRepackId)
    || Boolean(item.legacy)
    || Boolean(item.quarantined)
    || !item.manufacturedOn
    || !item.expiresOn
    || (params.destinationUnitType ? item.unitType !== params.destinationUnitType : false),
  )

  if (incompatible) {
    const msg = 'El código pertenece a un registro histórico que no admite continuación (ingreso directo, cuarentena, reenvasado o legado). Utiliza un código de lote terminado diferente.'
    return {
      primaryLot,
      matchingLots,
      status: 'incompatible_lot',
      compatible: false,
      problem: msg,
      summaryMessage: msg,
      historicalOrigins,
      selectedOrigins,
      missingHistoricalOrigins: [],
      unexpectedSelectedOrigins: selectedOrigins,
    }
  }

  for (const item of matchingLots) {
    const hasBatchLookup = Boolean(params.previousBatchesById && item.processingBatchId && Object.prototype.hasOwnProperty.call(params.previousBatchesById, item.processingBatchId))
    const batch = item.processingBatchId ? params.previousBatchesById?.[item.processingBatchId] : undefined
    if (hasBatchLookup && batch === null) {
      const msg = `No se encontró la elaboración original del lote físico existente ${primaryLot.lotCode}. Se requiere revisión de Administración.`
      return {
        primaryLot,
        matchingLots,
        status: 'historical_conflict',
        compatible: false,
        problem: msg,
        summaryMessage: msg,
        historicalOrigins,
        selectedOrigins,
        missingHistoricalOrigins: [],
        unexpectedSelectedOrigins: selectedOrigins,
      }
    }
    if (batch && params.sourceProductId && batch.sourceProductId !== params.sourceProductId) {
      const expectedName = batch.sourceProductName || batch.sourceProductId
      const currentName = params.sourceProductName || params.sourceProductId
      const msg = `El producto de origen no coincide con el lote físico existente ${primaryLot.lotCode} (registrado: ${expectedName}; seleccionado: ${currentName}).`
      return {
        primaryLot,
        matchingLots,
        status: 'incompatible_lot',
        compatible: false,
        problem: msg,
        summaryMessage: msg,
        historicalOrigins,
        selectedOrigins,
        missingHistoricalOrigins: [],
        unexpectedSelectedOrigins: selectedOrigins,
      }
    }
    const prevType = batch?.processType || item.processingProcessType
    if (prevType && params.processType && !isCompatiblePrimaryProcessType(prevType, params.processType)) {
      const msg = `El tipo de elaboración (${formatProcessTypeLabel(params.processType)}) no es compatible con el lote físico existente ${primaryLot.lotCode}, registrado como ${formatProcessTypeLabel(prevType)}.`
      return {
        primaryLot,
        matchingLots,
        status: 'incompatible_lot',
        compatible: false,
        problem: msg,
        summaryMessage: msg,
        historicalOrigins,
        selectedOrigins,
        missingHistoricalOrigins: [],
        unexpectedSelectedOrigins: selectedOrigins,
      }
    }
  }

  if (params.sourceProductId) {
    const knownForeignOrigin = historicalOrigins.some(origin => origin.productId && origin.productId !== params.sourceProductId)
    if (knownForeignOrigin) {
      const expectedProducts = [...new Set(historicalOrigins.map(o => o.productId).filter(Boolean))].join(', ')
      const currentName = params.sourceProductName || params.sourceProductId
      const msg = `El producto de origen no coincide con el lote físico existente ${primaryLot.lotCode} (registrado: ${expectedProducts}; seleccionado: ${currentName}).`
      return {
        primaryLot,
        matchingLots,
        status: 'incompatible_lot',
        compatible: false,
        problem: msg,
        summaryMessage: msg,
        historicalOrigins,
        selectedOrigins,
        missingHistoricalOrigins: [],
        unexpectedSelectedOrigins: selectedOrigins,
      }
    }
  }

  const missingOriginsInAnyRecord = matchingLots.some(item => {
    const ids = item.processingSourceLotIds?.length
      ? item.processingSourceLotIds
      : (item.processingSourceAllocations || []).map(a => a.sourceLotId).filter(Boolean)
    return ids.length === 0
  })

  const dateOrCodeConflict = matchingLots.some(item =>
    item.manufacturedOn !== primaryLot.manufacturedOn
    || item.expiresOn !== primaryLot.expiresOn
    || item.lotCode !== primaryLot.lotCode,
  )

  if (dateOrCodeConflict || missingOriginsInAnyRecord || historicalOrigins.length === 0) {
    const msg = 'Los registros históricos de este lote tienen información contradictoria o incompleta en fechas u orígenes. Se requiere revisión de Administración.'
    return {
      primaryLot,
      matchingLots,
      status: 'historical_conflict',
      compatible: false,
      problem: msg,
      summaryMessage: msg,
      historicalOrigins,
      selectedOrigins,
      missingHistoricalOrigins: historicalOrigins,
      unexpectedSelectedOrigins: [],
    }
  }

  if (selectedOrigins.length === 0) {
    const expectedLabels = historicalOrigins.map(formatOriginLabel).join(', ')
    const msg = `Selecciona un lote fuente compatible con el origen registrado del lote ${primaryLot.lotCode} (${expectedLabels}).`
    return {
      primaryLot,
      matchingLots,
      status: 'needs_sources',
      compatible: false,
      problem: msg,
      summaryMessage: msg,
      historicalOrigins,
      selectedOrigins,
      missingHistoricalOrigins: historicalOrigins,
      unexpectedSelectedOrigins: [],
    }
  }

  const historicalKeys = new Set(historicalOrigins.map(origin => origin.physicalKey))
  const selectedKeys = new Set(selectedOrigins.map(origin => origin.physicalKey))
  const unexpectedSelectedOrigins = selectedOrigins.filter(origin => !historicalKeys.has(origin.physicalKey))
  const missingHistoricalOrigins = historicalOrigins.filter(origin => !selectedKeys.has(origin.physicalKey))

  if (unexpectedSelectedOrigins.length > 0) {
    const expectedText = historicalOrigins.map(formatOriginLabel).join(', ')
    const selectedText = unexpectedSelectedOrigins.map(formatOriginLabel).join(', ')
    const msg = `El lote fuente seleccionado (${selectedText}) pertenece a un origen diferente al registrado en ${primaryLot.lotCode} (origen histórico: ${expectedText}). Revisa la etiqueta o utiliza un nuevo código de lote terminado.`
    return {
      primaryLot,
      matchingLots,
      status: 'origin_mismatch',
      compatible: false,
      problem: msg,
      summaryMessage: msg,
      historicalOrigins,
      selectedOrigins,
      missingHistoricalOrigins,
      unexpectedSelectedOrigins,
    }
  }

  const ambiguousOrigins = new Set<string>()
  for (const origin of historicalOrigins) {
    if (!origin.physicalKey.startsWith('phys:')) continue
    const histDocs = rawHistoricalRefs
      .map(ref => ref.lot)
      .filter((lot): lot is DistLot => Boolean(lot && physicalSourceLotKey(lot) === origin.physicalKey))
    if (hasAmbiguousProvenanceOrCost(histDocs)) {
      ambiguousOrigins.add(formatOriginLabel(origin))
    }
  }
  for (const selLot of params.selectedSourceLots) {
    const selKey = physicalSourceLotKey(selLot)
    if (!selKey.startsWith('phys:')) continue
    const histDocs = rawHistoricalRefs
      .map(ref => ref.lot)
      .filter((lot): lot is DistLot => Boolean(lot && physicalSourceLotKey(lot) === selKey))
    const selectedSameKey = params.selectedSourceLots.filter(lot => physicalSourceLotKey(lot) === selKey)
    const candidateDocs = !rawHistoricalIdSet.has(selLot.id)
      ? params.allLots.filter(lot => physicalSourceLotKey(lot) === selKey)
      : [...histDocs, ...selectedSameKey]
    if (hasAmbiguousProvenanceOrCost(candidateDocs)) {
      ambiguousOrigins.add(`${selLot.lotCode} (elab. ${selLot.manufacturedOn}, vence ${selLot.expiresOn})`)
    }
  }
  if (ambiguousOrigins.size > 0) {
    const msg = `Los registros del origen ${[...ambiguousOrigins].join(', ')} comparten código y fechas pero tienen procedencia o costo histórico diferente. Se requiere revisión de Administración antes de continuar el lote ${primaryLot.lotCode}.`
    return {
      primaryLot,
      matchingLots,
      status: 'ambiguous_origin',
      compatible: false,
      problem: msg,
      summaryMessage: msg,
      historicalOrigins,
      selectedOrigins,
      missingHistoricalOrigins,
      unexpectedSelectedOrigins,
    }
  }

  const selectedCodesText = selectedOrigins.map(origin => origin.lotCode).join(', ')
  const historicalCodesText = historicalOrigins.map(origin => origin.lotCode).join(', ')
  const exhaustedOmitted = missingHistoricalOrigins.filter(origin => origin.exhausted)
  const usesNewInternalDoc = params.selectedSourceLots.some(lot => !rawHistoricalIdSet.has(lot.id))

  let compatibilityKind: ContinuationCompatibilityKind = 'exact'
  let summaryMessage = `El lote fuente ${selectedCodesText} es compatible con el origen registrado de ${primaryLot.lotCode}. Puede continuar.`

  if (usesNewInternalDoc) {
    compatibilityKind = 'same_physical_new_doc'
    summaryMessage = `El lote fuente ${selectedCodesText} corresponde al mismo origen físico registrado de ${primaryLot.lotCode} (nuevo documento de ingreso/existencia). Puede continuar.`
  } else if (exhaustedOmitted.length > 0) {
    compatibilityKind = 'subset_with_exhausted'
    const exhaustedCodesText = exhaustedOmitted.map(origin => origin.lotCode).join(', ')
    summaryMessage = `El lote ${exhaustedCodesText} utilizado anteriormente está agotado. No es necesario volver a consumirlo; la continuación con ${selectedCodesText} es compatible.`
  } else if (missingHistoricalOrigins.length > 0) {
    compatibilityKind = 'subset_partial'
    summaryMessage = `Los lotes fuente seleccionados (${selectedCodesText}) son un subconjunto compatible del origen registrado (${historicalCodesText}). Puede continuar.`
  }

  return {
    primaryLot,
    matchingLots,
    status: 'compatible',
    compatible: true,
    compatibilityKind,
    problem: '',
    summaryMessage,
    historicalOrigins,
    selectedOrigins,
    missingHistoricalOrigins,
    unexpectedSelectedOrigins,
  }
}
