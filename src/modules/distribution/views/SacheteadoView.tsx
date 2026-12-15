import { ProcessingMassRectification } from './ProcessingMassRectification'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Plus, RefreshCw, Save, ShieldCheck, Trash2 } from 'lucide-react'
import { Field, NumberInput, SelectInput, TextArea, TextInput } from '../../../components/ui/Form'
import { EmptyBlock, LoadingState, Screen } from '../../../components/ui/Screen'
import { ChoiceButton, ChoiceModal } from '../../../components/ui/ChoiceModal'
import { customerHistoryRange, type CustomerHistoryPreset } from '../domain/customerFullHistory'
import { calculateNominalWeightSummary, isSuspiciousProcessingQuantity, processingOverweightMermaG, reconcileProcessingMass } from '../domain/processingDomain'
import { decimalInputToScaledInteger, formatKgFromGrams, gramsInput, isEligibleProcessingLot, kgInputToGrams, lotAvailableQuantity, normalizeProcessingUiType } from '../domain/processingUi'
import { evaluateLotContinuation } from '../domain/processingContinuation'
import { evaluateProductCompatibility, getCompatibleDestinationProducts } from '../domain/processingCompatibility'
import { newOperationId, warehouseBalanceId, loadProcessingBatch, loadProcessingBatchPage, getProcessingOperationState, confirmProcessingBatch, type ProcessingBatchPage } from '../data/distributionRepository'
import { stockAvailability } from '../domain/stockAvailability'
import type { ProcessingBatch, ProcessingDestinationKind, ProcessingWeightBasis, ConfirmProcessingBatchInput, ProcessingPackagingMaterial, ProcessingCostComponent } from '../domain/processing'
import type { DistLot, DistProduct } from '../types'
import type { DistributionViewProps } from './DistributionApp'
import { PrimaryButton, SecondaryButton, SectionCard } from './shared'
import { ProcessingOperationsView } from './ProcessingOperationsView'
import { ProcessingGuide } from './ProcessingGuide'
import { ProcessingContextHelp, ProcessingWalkthrough } from './ProcessingWalkthrough'
import { ProcessingReportsView } from './ProcessingReportsView'
import { ProcessingCommercialRelease } from './ProcessingCommercialRelease'
import { Modal } from '../../../components/ui/Modal'

type SourceRow = { lotId: string; quantityKg: string }
type DestinationDraft = {
  continuePhysicalLot?: boolean
  id: string; kind: ProcessingDestinationKind; productId: string; commercialQuantity: string; netWeightG: string; nominalWeightG: string;
  lotCode: string; manufacturedOn: string; packagedOn: string; expiresOn: string; weightBasis: ProcessingWeightBasis; reason: string;
  qualityConfirmed: boolean; qualityReason: string
}
type MaterialDraft = { id: string; description: string; quantity: string; damaged: string; costBs: string; expenseId: string }
function activeMaterials(rows: MaterialDraft[] = []): MaterialDraft[] {
  return rows.filter(row => Boolean(row.description?.trim() || row.quantity?.trim() || row.costBs?.trim() || row.expenseId?.trim() || (row.damaged?.trim() && Number(row.damaged.replace(',', '.')) !== 0))).map(row => ({ ...row, damaged: row.damaged?.trim() || '0' }))
}

type CostDraft = { id: string; kind: ProcessingCostComponent['kind']; amountBs: string; expenseId: string; sourceReference: string }
type Draft = {
  batchId: string; operationId: string; processType: ConfirmProcessingBatchInput['processType']; location: string; sourceProductId: string;
  processingDate: string; sources: SourceRow[]; destinations: DestinationDraft[]; materials: MaterialDraft[]; costs: CostDraft[]; notes: string; weightExceptionReason?: string; operationPending?: boolean; recoveryVersion?: 2
}
type SubmitState = 'idle' | 'sending' | 'unknown' | 'rejected' | 'confirmed'
type Tab = 'new' | 'reservations' | 'review' | 'repack' | 'history'
type HistoryMode = 'batches' | 'reviews' | 'repackings' | 'reports'
type BatchHistoryPreset = 'all' | 'today' | 'week' | 'month' | 'custom'
const BATCH_DATE_PRESETS: Array<{ id: BatchHistoryPreset; label: string }> = [
  { id: 'all', label: 'Todo' },
  { id: 'today', label: 'Hoy' },
  { id: 'week', label: 'Esta semana' },
  { id: 'month', label: 'Este mes' },
  { id: 'custom', label: 'Personalizado' },
]
const DRAFT_PREFIX = 'sanjose_processing_draft_v1'
const CONTINUATION_RESET_RE = /Confirma que esta producción continúa|fecha de elaboración no coincide|vencimiento no coincide|origen diferente|procedencia o costo histórico diferente/i
const sourceLotIdsSignature = (sources: SourceRow[]) => [...new Set(sources.map(row => row.lotId))].sort().join('|')
const randomId = (prefix: string) => newOperationId(prefix).replace(/[^A-Za-z0-9_-]/g, '_')
const todayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const freshDestination = (today: string): DestinationDraft => ({ id: randomId('destination'), kind: 'finished', productId: '', commercialQuantity: '', netWeightG: '', nominalWeightG: '', lotCode: '', manufacturedOn: today, packagedOn: today, expiresOn: '', weightBasis: 'measured_total', reason: '', qualityConfirmed: false, qualityReason: '' })
const freshDraft = (location: string, today: string): Draft => ({ recoveryVersion: 2, batchId: randomId('processing_batch'), operationId: randomId('processing_operation'), processType: 'bagging', location, sourceProductId: '', processingDate: today, sources: [], destinations: [freshDestination(today)], materials: [], costs: [], notes: '' })
const draftKey = (uid: string) => `${DRAFT_PREFIX}:${uid}`
function readDraft(uid: string, location: string, today: string, preserveSavedLocation = false): Draft {
  try {
    const raw = localStorage.getItem(draftKey(uid))
    if (!raw) return freshDraft(location, today)
    const parsed = JSON.parse(raw) as Draft
    if (!parsed.batchId || !parsed.operationId || !Array.isArray(parsed.sources) || !Array.isArray(parsed.destinations)) return freshDraft(location, today)
    return { ...freshDraft(location, today), ...parsed, recoveryVersion: 2, operationPending: parsed.recoveryVersion !== 2 || parsed.operationPending, destinations: parsed.recoveryVersion === 2 ? parsed.destinations : parsed.destinations.map(item => ({ ...item, continuePhysicalLot: false })), materials: activeMaterials(parsed.materials), processType: normalizeProcessingUiType(parsed.processType), location: preserveSavedLocation && typeof parsed.location === 'string' ? parsed.location : location }
  } catch { return freshDraft(location, today) }
}
function persistDraft(uid: string, draft: Draft): boolean {
  try { localStorage.setItem(draftKey(uid), JSON.stringify(draft)); return true }
  catch { return false }
}
const labelKind: Record<ProcessingDestinationKind, string> = { finished: 'Producto terminado', courtesy: 'Reservado para cortesía', repack_pending: 'Pendiente de reenvasado', review_hold: 'Inmovilizado para revisión', discard: 'Descarte físico real', other: 'Otro destino (no disponible)' }
const formatDateTime = (value?: string) => value ? new Intl.DateTimeFormat('es-BO', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/La_Paz' }).format(new Date(value)) : '—'
const ERROR_ANCHORS: Array<[RegExp, string, number]> = [
  [/vencimiento|fecha de embolsado|lote derivado/i, 'expiry-date', 1],
  [/fecha de elaboración|elaboración.*futura/i, 'manufactured-date', 1],
  [/diferencia|no concilia|masa|destinos suman/i, 'summary-metrics', 3],
  [/kg|kilos|stock disponible|lote .*suficientes/i, 'source-quantity', 0],
  [/peso neto|peso.*gramos|peso de salida/i, 'net-weight', 1],
  [/cantidad comercial|presentación/i, 'commercial-quantity', 1],
  [/SKU|producto terminado|producto de destino|precocido|cocido|crudo|picante|ahumado|familia|ECONÓMICA|elaborable|catálogo/i, 'finished-product', 1],
  [/código de lote|lote físico|origen histórico|origen diferente|mismo lote físico/i, 'lot-code', 1],
  [/lote.*elegible|lote.*condiciones|vencido|cuarentena/i, 'source-lots', 0],
  [/producto a granel|producto de origen/i, 'source-product', 0],
  [/tipo de elaboración/i, 'process-type', 0],
]
function getErrorAnchor(message: string): { anchor: string; formStep: number } | null {
  const match = ERROR_ANCHORS.find(([pattern]) => pattern.test(message))
  return match ? { anchor: match[1], formStep: match[2] } : null
}

function commercialUnitLabel(unitType: DistProduct['unitType'], quantity: number) {
  if (unitType === 'package') return quantity === 1 ? 'paquete' : 'paquetes'
  if (unitType === 'unit') return quantity === 1 ? 'unidad' : 'unidades'
  return 'kg'
}

function suspiciousQuantityMessage(product: DistProduct, quantity: number, nominalWeightG: number, netWeightG: number) {
  nominalWeightG = Math.round(Number(product.documentedPackageWeightKg || 0) * 1000) || nominalWeightG
  if (!isSuspiciousProcessingQuantity(product.unitType, quantity, nominalWeightG, netWeightG)) return ''
  const label = commercialUnitLabel(product.unitType, quantity)
  return `Con los datos ingresados, cada sachet pesaría aproximadamente ${(netWeightG / quantity).toLocaleString('es-BO', { maximumFractionDigits: 1 })} g, mientras la presentación registrada es de ${nominalWeightG} g. Verifique cantidad y peso antes de confirmar. Registraste ${quantity} ${label} de ${formatGrams(nominalWeightG)} g, pero el peso neto real total es ${formatGrams(netWeightG)} g. Diferencia total: ${formatGrams(Math.abs(netWeightG - quantity * nominalWeightG))} g. Revisa la cantidad comercial y la unidad del producto antes de confirmar. El sistema no infiere ni corrige la cantidad automáticamente.`
}

export function SacheteadoView({ session, data, reservationTarget = null, onReservationTargetHandled, processingBatchTarget = null, onProcessingBatchTargetHandled }: DistributionViewProps & { reservationTarget?: string | null; onReservationTargetHandled?: () => void; processingBatchTarget?: string | null; onProcessingBatchTargetHandled?: () => void }) {
  const today = todayKey()
  const fixedLocation = session.role === 'warehouse' ? (session.warehouseId || 'central') : 'central'
  const [draft, setDraft] = useState<Draft>(() => readDraft(session.uid, fixedLocation, today, session.role === 'admin'))
  const [tab, setTab] = useState<Tab>(processingBatchTarget ? 'history' : reservationTarget ? 'reservations' : 'new')
  const [historyMode, setHistoryMode] = useState<HistoryMode>('batches')
  const [step, setStep] = useState(0)
  const [submitState, setSubmitState] = useState<SubmitState>(() => draft.operationPending ? 'unknown' : 'idle')
  const [confirmedBatch, setConfirmedBatch] = useState<{ batchId: string; operationId: string } | null>(null)
  const [isSourceProductModalOpen, setIsSourceProductModalOpen] = useState(false)
  const [destinationPickerIndex, setDestinationPickerIndex] = useState<number | null>(null)
  const [historyPreset, setHistoryPreset] = useState<BatchHistoryPreset>('all')
  const [customHistoryRange, setCustomHistoryRange] = useState({ from: '', to: '' })
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [history, setHistory] = useState<ProcessingBatch[]>([])
  const [selectedBatch, setSelectedBatch] = useState<ProcessingBatch | null>(null)
  const [historyWarehouse, setHistoryWarehouse] = useState('all')
  const [historyCursor, setHistoryCursor] = useState<ProcessingBatchPage['cursor']>(null)
  const [historyHasMore, setHistoryHasMore] = useState(false)
  const [walkthroughOpen, setWalkthroughOpen] = useState(false)
  const [showDifferenceAssignment, setShowDifferenceAssignment] = useState(false)
  const [previousBatchesById, setPreviousBatchesById] = useState<Record<string, ProcessingBatch | null | undefined>>({})
  const inFlightBatchIdsRef = useRef<Set<string>>(new Set())
  const submitLock = useRef(false)
  const location = session.role === 'admin' ? draft.location : fixedLocation
  const locationKey = location === 'central' ? 'central' : `warehouse__${location}`
  const canAdmin = session.role === 'admin'
  const selectedProduct = data.products.find(product => product.id === draft.sourceProductId)
  const eligibleLots = useMemo(() => selectedProduct ? data.lots
    .filter(lot => isEligibleProcessingLot(lot, selectedProduct.id, locationKey, today))
    .sort((a, b) => a.expiresOn.localeCompare(b.expiresOn) || a.lotCode.localeCompare(b.lotCode)) : [], [data.lots, selectedProduct, locationKey, today])
  const sourceRows = draft.sources.map(source => ({ ...source, grams: kgInputToGrams(source.quantityKg) }))
  const inputWeightG = sourceRows.reduce((sum, row) => sum + (row.grams || 0), 0)
  const outputWeightG = draft.destinations.reduce((sum, destination) => sum + (gramsInput(destination.netWeightG) || 0), 0)
  const massDifferenceG = inputWeightG - outputWeightG
  const overweightMermaG = processingOverweightMermaG(draft.destinations.map(destination => ({
    kind: destination.kind,
    commercialQuantity: Number(destination.commercialQuantity.replace(',', '.')),
    nominalWeightG: gramsInput(destination.nominalWeightG) || undefined,
    netWeightG: gramsInput(destination.netWeightG) || 0,
  })))
  const physicalDiscardG = draft.destinations.reduce((sum, destination) => sum + (destination.kind === 'discard' ? gramsInput(destination.netWeightG) || 0 : 0), 0)
  const quantityWarnings = draft.destinations.flatMap(destination => {
    if (destination.kind === 'discard') return []
    const target = data.products.find(product => product.id === destination.productId && product.active && !product.deleted)
    if (!target) return []
    const quantity = Number(destination.commercialQuantity.replace(',', '.'))
    const warning = suspiciousQuantityMessage(target, quantity, gramsInput(destination.nominalWeightG) || 0, gramsInput(destination.netWeightG) || 0)
    return warning ? [warning] : []
  })
  const massError = useMemo(() => {
    if (!inputWeightG || !draft.destinations.length) return 'Ingresa el peso medido de origen y asigna todos los destinos.'
    try { reconcileProcessingMass(inputWeightG, draft.destinations.map(destination => ({ id: destination.id, netWeightG: gramsInput(destination.netWeightG) || 0 }))); return '' }
    catch {
      const difference = inputWeightG - outputWeightG
      if (difference > 0) return `Quedan ${difference} g del producto de origen sin destino físico. Si fueron descartados, añade «Descarte físico real». Si quedaron separados, en revisión o para otro destino, registra lo que realmente ocurrió. No modifiques los pesos únicamente para hacerlos coincidir.`
      return `La entrada es ${inputWeightG} g y los destinos suman ${outputWeightG} g. Los destinos exceden la entrada por ${Math.abs(difference)} g; revisa los pesos medidos.`
    }
  }, [inputWeightG, outputWeightG, draft.destinations])
  const selectedLotIds = new Set(draft.sources.map(source => source.lotId))
  const currentBalance = data.balances.find(balance => balance.id === warehouseBalanceId(location, draft.sourceProductId))
  const stock = selectedProduct ? stockAvailability(currentBalance, data.lots, locationKey, today) : null
  const hasAdminOnlyDestinations = draft.destinations.some(destination => ['courtesy', 'discard'].includes(destination.kind))
  const warehouseNeedsAdmin = session.role === 'warehouse' && hasAdminOnlyDestinations

  const historyDateRange = useMemo(() => {
    if (historyPreset === 'all') return null
    if (historyPreset === 'custom') {
      if (!customHistoryRange.from || !customHistoryRange.to) return null
      return { from: customHistoryRange.from, to: customHistoryRange.to }
    }
    const computed = customerHistoryRange(historyPreset as CustomerHistoryPreset, new Date())
    return computed.from && computed.to ? { from: computed.from, to: computed.to } : null
  }, [historyPreset, customHistoryRange])

  const referencedBatchIds = useMemo(() => {
    const ids = new Set<string>()
    for (const destination of draft.destinations) {
      if (destination.kind !== 'finished' || !destination.productId) continue
      const normalizedCode = destination.lotCode.trim().toUpperCase()
      if (!normalizedCode) continue
      for (const lot of data.lots) {
        if (lot.productId === destination.productId && lot.lotCode.trim().toUpperCase() === normalizedCode && lot.processingBatchId) {
          ids.add(lot.processingBatchId)
        }
      }
    }
    return [...ids]
  }, [draft.destinations, data.lots])

  useEffect(() => {
    const missing = referencedBatchIds.filter(id => !(id in previousBatchesById) && !inFlightBatchIdsRef.current.has(id))
    if (missing.length === 0) return
    let active = true
    for (const id of missing) inFlightBatchIdsRef.current.add(id)
    void Promise.all(
      missing.map(async id => {
        try {
          const batch = await loadProcessingBatch(id)
          return [id, batch ?? null] as const
        } catch {
          return null
        } finally {
          inFlightBatchIdsRef.current.delete(id)
        }
      }),
    ).then(results => {
      if (!active) return
      const valid = results.filter((entry): entry is readonly [string, ProcessingBatch | null] => entry !== null)
      if (valid.length === 0) return
      setPreviousBatchesById(current => {
        const next = { ...current }
        for (const [id, batch] of valid) next[id] = batch
        return next
      })
    })
    return () => { active = false }
  }, [referencedBatchIds, previousBatchesById])

  useEffect(() => {
    persistDraft(session.uid, draft)
  }, [draft, session.uid])
  useEffect(() => {
    if (tab !== 'history' || historyMode !== 'batches') return
    let active = true
    queueMicrotask(() => { if (active) { setLoadingHistory(true); setHistoryError(''); setHistory([]); setHistoryCursor(null); setHistoryHasMore(false) } })
    const sourceLocation = session.role === 'warehouse' ? locationKey : historyWarehouse === 'all' ? undefined : historyWarehouse === 'central' ? 'central' : `warehouse__${historyWarehouse}`
    void loadProcessingBatchPage(sourceLocation, null, 20, historyDateRange).then(page => {
      if (!active) return
      setHistory(page.rows); setHistoryCursor(page.cursor); setHistoryHasMore(page.hasMore)
    }).catch(reason => { if (active) setHistoryError((reason as Error).message || 'No se pudo consultar el historial.') })
      .finally(() => { if (active) setLoadingHistory(false) })
    return () => { active = false }
  }, [tab, historyMode, session.role, locationKey, historyWarehouse, historyDateRange])

  useEffect(() => {
    if (!processingBatchTarget) return
    let active = true
    queueMicrotask(() => {
      if (!active) return
      setSelectedBatch(null)
      setLoadingHistory(true)
      setHistoryError('')
    })
    void loadProcessingBatch(processingBatchTarget).then(batch => {
      if (!active) return
      if (!batch) setHistoryError('No se encontró la elaboración solicitada o ya no está disponible para esta cuenta.')
      else setSelectedBatch(batch)
    }).catch(reason => {
      if (active) setHistoryError((reason as Error).message || 'No se pudo abrir la elaboración solicitada.')
    }).finally(() => {
      if (!active) return
      setLoadingHistory(false)
      onProcessingBatchTargetHandled?.()
    })
    return () => { active = false }
  }, [processingBatchTarget, onProcessingBatchTargetHandled])


  const editDraft = (update: (current: Draft) => Draft, notice?: string) => {
    if (submitLock.current || submitState === 'unknown' || submitState === 'sending') return
    setError(''); setMessage(notice || '')
    setDraft(current => {
      const next = update(current)
      if (sourceLotIdsSignature(next.sources) !== sourceLotIdsSignature(current.sources)) {
        next.destinations = next.destinations.map(item => ({ ...item, continuePhysicalLot: false }))
      }
      return next
    })
    if (submitState === 'rejected' || submitState === 'confirmed') setSubmitState('idle')
  }
  const setSourceProduct = (productId: string) => {
    editDraft(current => ({ ...current, sourceProductId: productId, sources: [], destinations: [freshDestination(today)], materials: [], costs: [], weightExceptionReason: '' }))
    setIsSourceProductModalOpen(false)
  }
  const startNewElaboration = () => {
    setDraft(freshDraft(fixedLocation, today))
    setSubmitState('idle')
    setConfirmedBatch(null)
    setMessage('')
    setError('')
    setStep(0)
  }
  const addSource = (lot: DistLot) => {
    const alreadyAdded = draft.sources.some(source => source.lotId === lot.id)
    if (alreadyAdded) return
    const hadConfirmed = draft.destinations.some(item => Boolean(item.continuePhysicalLot))
    editDraft(
      current => current.sources.some(source => source.lotId === lot.id) ? current : ({ ...current, sources: [...current.sources, { lotId: lot.id, quantityKg: '' }] }),
      hadConfirmed ? 'Se agregó un lote de origen. Revisa y confirma nuevamente la continuación del lote físico en el Paso 2.' : undefined,
    )
  }
  const removeSource = (lotId: string) => {
    const hadConfirmed = draft.sources.some(source => source.lotId === lotId) && draft.destinations.some(item => Boolean(item.continuePhysicalLot))
    editDraft(
      current => ({ ...current, sources: current.sources.filter(source => source.lotId !== lotId) }),
      hadConfirmed ? 'Se retiró un lote de origen. Revisa y confirma nuevamente la continuación del lote físico en el Paso 2.' : undefined,
    )
  }
  const IDENTITY_PATCH_KEYS: Array<keyof DestinationDraft> = ['productId', 'lotCode', 'kind', 'manufacturedOn', 'expiresOn']
  const updateDestination = (destinationId: string, patch: Partial<DestinationDraft>) => {
    const touchesIdentity = IDENTITY_PATCH_KEYS.some(key => key in patch) && patch.continuePhysicalLot !== true
    const targetItem = draft.destinations.find(item => item.id === destinationId)
    const clearedNotice = touchesIdentity && !('continuePhysicalLot' in patch) && targetItem?.continuePhysicalLot
      ? 'Se modificó el producto, código o fecha del destino; vuelve a confirmar la continuación del lote físico si corresponde.'
      : undefined
    editDraft(
      current => ({
        ...current,
        destinations: current.destinations.map(item =>
          item.id === destinationId
            ? { ...item, continuePhysicalLot: touchesIdentity ? false : item.continuePhysicalLot, ...patch }
            : item,
        ),
      }),
      clearedNotice,
    )
  }
  const handleProcessTypeChange = (nextProcessType: Draft['processType']) => {
    const lostCompatibility = selectedProduct
      ? draft.destinations.some(item => {
          if (item.kind === 'discard' || !item.continuePhysicalLot || !item.productId) return false
          const target = data.products.find(product => product.id === item.productId && product.active && !product.deleted)
          return Boolean(target && !evaluateProductCompatibility(selectedProduct, target, nextProcessType).compatible)
        })
      : false
    editDraft(current => ({
      ...current,
      processType: nextProcessType,
      destinations: current.destinations.map(item => {
        if (!item.continuePhysicalLot || item.kind === 'discard' || !item.productId || !selectedProduct) return item
        const target = data.products.find(product => product.id === item.productId && product.active && !product.deleted)
        if (target && !evaluateProductCompatibility(selectedProduct, target, nextProcessType).compatible) {
          return { ...item, continuePhysicalLot: false }
        }
        return item
      }),
    }), lostCompatibility ? 'El nuevo tipo de elaboración requiere volver a revisar la compatibilidad y confirmación del destino.' : undefined)
  }
  const assignMassDifference = (kind: ProcessingDestinationKind) => {
    if (!(massDifferenceG > 0)) return
    const destination = { ...freshDestination(today), kind, netWeightG: String(massDifferenceG), productId: '', commercialQuantity: '', reason: '' }
    editDraft(current => ({ ...current, destinations: [...current.destinations, destination] }))
    setShowDifferenceAssignment(false)
  }

  const selectedSourceLots = useMemo(() => {
    const lotById = new Map(data.lots.map(lot => [lot.id, lot]))
    return draft.sources.map(source => lotById.get(source.lotId)).filter((lot): lot is DistLot => Boolean(lot))
  }, [data.lots, draft.sources])

  const continuation = (destination: DestinationDraft) => {
    const targetProduct = data.products.find(product => product.id === destination.productId)
    return evaluateLotContinuation({
      destinationKind: destination.kind,
      destinationProductId: destination.productId,
      destinationUnitType: targetProduct?.unitType,
      destinationLotCode: destination.lotCode,
      currentBatchId: draft.batchId,
      sourceProductId: draft.sourceProductId,
      sourceProductName: selectedProduct?.name,
      processType: draft.processType,
      locationKey,
      allLots: data.lots,
      selectedSourceLots,
      previousBatchesById,
    })
  }

  const revealProcessingField = (id: string, formStep = 1) => {
    setStep(formStep)
    requestAnimationFrame(() => {
      const element = document.getElementById(id)
      element?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      element?.classList.add('ring-4', 'ring-amber-400', 'ring-offset-2')
      window.setTimeout(() => element?.classList.remove('ring-4', 'ring-amber-400', 'ring-offset-2'), 2400)
    })
  }

  const validateStepBeforeAdvance = (currentStep: number): boolean => {
    if (currentStep === 1) {
      for (const destination of draft.destinations) {
        if (destination.kind === 'discard') continue
        const target = data.products.find(product => product.id === destination.productId && product.active && !product.deleted)
        if (selectedProduct && target) {
          const compatibility = evaluateProductCompatibility(selectedProduct, target, draft.processType)
          if (!compatibility.compatible) {
            setError(compatibility.reason)
            return false
          }
        }
        const existing = continuation(destination)
        if (existing) {
          if (!existing.compatible || existing.problem) {
            revealProcessingField(`continuation-${destination.id}`, 1)
            setError(`${existing.problem} [CONTINUE_LOT:${destination.id}]`)
            return false
          }
          if (!destination.continuePhysicalLot
            || destination.manufacturedOn !== existing.primaryLot.manufacturedOn
            || destination.expiresOn !== existing.primaryLot.expiresOn) {
            revealProcessingField(`continuation-${destination.id}`, 1)
            setError(`El lote ${existing.primaryLot.lotCode} ya existe. Confirma que esta producción continúa el mismo lote físico y verifica las fechas de etiqueta. [CONTINUE_LOT:${destination.id}]`)
            return false
          }
        }
      }
    }
    setError('')
    return true
  }

  const validateAndBuildPayload = (): ConfirmProcessingBatchInput => {
    if (!draft.sourceProductId || !selectedProduct) throw new Error('Selecciona el producto a granel de origen.')
    if (selectedProduct.unitType !== 'kg') throw new Error('El origen debe medirse en kg. Los productos por paquete o unidad todavía no se pueden procesar como origen.')
    if (!draft.processingDate || draft.processingDate > today) throw new Error('La fecha de elaboración no puede estar vacía ni ser futura.')
    if (!draft.sources.length || draft.sources.length > 30 || draft.sources.some(row => !kgInputToGrams(row.quantityKg))) throw new Error('Selecciona entre 1 y 30 lotes y registra sus kilos reales utilizados con hasta tres decimales.')
    const sourceLotRows = draft.sources.map(row => eligibleLots.find(lot => lot.id === row.lotId))
    if (sourceLotRows.some(lot => !lot)) throw new Error('Un lote ya no cumple las condiciones; actualiza la pantalla y revisa el origen.')
    const allocationTotalG = draft.sources.reduce((sum, row) => sum + (kgInputToGrams(row.quantityKg) || 0), 0)
    if (currentBalance && stock && allocationTotalG > Math.round(stock.available * 1000)) throw new Error(`El stock disponible del servidor puede ser menor. Disponible ahora: ${stock.available.toFixed(3)} kg.`)
    for (const row of draft.sources) {
      const lot = eligibleLots.find(item => item.id === row.lotId)!
      if ((kgInputToGrams(row.quantityKg) || 0) > Math.round(lotAvailableQuantity(lot, locationKey) * 1000)) throw new Error(`El lote ${lot.lotCode} no tiene suficientes kg disponibles.`)
    }
    if (!draft.destinations.length || draft.destinations.length > 30) throw new Error('Agrega de 1 a 30 destinos físicos.')
    for (const destination of draft.destinations) {
      if (!gramsInput(destination.netWeightG)) throw new Error(`Registra el peso neto medido en gramos para «${labelKind[destination.kind]}».`)
      if (destination.kind === 'discard') {
        if (!canAdmin) throw new Error('El descarte real requiere que Administración confirme la elaboración.')
        if (destination.reason.trim().length < 3) throw new Error('El descarte requiere un motivo específico.')
        continue
      }
      const target = data.products.find(product => product.id === destination.productId && product.active && !product.deleted)
      if (!target) throw new Error('Selecciona un SKU de destino existente y activo; no se crean productos automáticamente.')
      if (target.id === selectedProduct.id) throw new Error('El SKU de destino debe ser distinto al producto a granel de origen.')
      const compatibility = evaluateProductCompatibility(selectedProduct, target, draft.processType)
      if (!compatibility.compatible) throw new Error(compatibility.reason)
      const quantity = Number(destination.commercialQuantity.replace(',', '.'))
      if (!Number.isFinite(quantity) || quantity <= 0 || (target.unitType !== 'kg' && !Number.isSafeInteger(quantity))) throw new Error(`La cantidad comercial de ${target.name} no es válida para su presentación.`)
      if (target.unitType === 'kg' && Math.abs(quantity * 1000 - Number(destination.netWeightG)) > 0.000001) throw new Error(`Para ${target.name}, los kg comerciales deben coincidir con el peso neto medido.`)
      if (destination.nominalWeightG.trim() && !gramsInput(destination.nominalWeightG)) throw new Error(`El peso nominal informativo de ${target.name} debe ser un entero positivo en gramos.`)
      const existing = continuation(destination)
      if (existing) {
        if (existing.problem) {
          revealProcessingField(`continuation-${destination.id}`, 1)
          throw new Error(`${existing.problem} [CONTINUE_LOT:${destination.id}]`)
        }
        if (destination.manufacturedOn !== existing.primaryLot.manufacturedOn || destination.expiresOn !== existing.primaryLot.expiresOn) {
          revealProcessingField(`continuation-${destination.id}`, 1)
          throw new Error(`La etiqueta del lote físico ${existing.primaryLot.lotCode} (${target.name}) tiene fechas diferentes a las registradas (${existing.primaryLot.manufacturedOn} / vence ${existing.primaryLot.expiresOn}). Verifica o confirma la etiqueta en el Paso 2. [CONTINUE_LOT:${destination.id}]`)
        }
        if (!destination.continuePhysicalLot) {
          revealProcessingField(`continuation-${destination.id}`, 1)
          throw new Error(`Falta confirmar la continuación del lote físico ${existing.primaryLot.lotCode} (${target.name}). Marca la casilla de confirmación en el Paso 2. [CONTINUE_LOT:${destination.id}]`)
        }
      }
      if (!destination.lotCode.trim() || !destination.manufacturedOn || !destination.packagedOn || !destination.expiresOn) throw new Error(`Completa código de lote, elaboración, embolsado y vencimiento de ${target.name}.`)
      if (destination.manufacturedOn > today || destination.packagedOn > today || destination.manufacturedOn > destination.packagedOn || destination.expiresOn < destination.packagedOn) throw new Error(`Revisa las fechas del lote derivado de ${target.name}.`)
      if (destination.kind === 'courtesy' && (!canAdmin || !destination.qualityConfirmed || destination.qualityReason.trim().length < 3)) throw new Error('La cortesía exige confirmación de aptitud y motivo de Administración; Almacén puede conservar el borrador.')
      if ((destination.kind === 'repack_pending' || destination.kind === 'review_hold') && destination.reason.trim().length < 3) throw new Error(`Indica por qué ${target.name} queda inmovilizado.`)
    }
    if (draft.materials.length > 100 || draft.costs.length > 50) throw new Error('Reduce la cantidad de materiales o componentes de costo del proceso.')
    for (const material of activeMaterials(draft.materials)) {
      const quantityMilli = decimalInputToScaledInteger(material.quantity, 1000)
      const damagedMilli = material.damaged.trim() ? decimalInputToScaledInteger(material.damaged, 1000) : 0
      const costCents = material.costBs.trim() ? decimalInputToScaledInteger(material.costBs, 100) : null
      if (!material.description.trim() || !quantityMilli || damagedMilli === null || damagedMilli < 0 || damagedMilli > quantityMilli) { setStep(2); throw new Error(`Material adicional: completa descripción y cantidad válida; dañados es opcional (0) y no puede superar la cantidad usada. Fila: ${material.description || 'sin descripción'}.`) }
      if (costCents === null && material.costBs.trim()) throw new Error('El costo del material debe tener máximo dos decimales; si es desconocido deja el campo vacío.')
    }
    for (const cost of draft.costs) {
      if (cost.amountBs.trim() && decimalInputToScaledInteger(cost.amountBs, 100) === null) throw new Error('Los costos informativos deben tener máximo dos decimales.')
      if (cost.expenseId.trim() && !cost.sourceReference.trim()) throw new Error('Una referencia a Egresos requiere anotar su propósito para evitar doble contabilización.')
    }
    reconcileProcessingMass(allocationTotalG, draft.destinations.map(destination => ({ id: destination.id, netWeightG: gramsInput(destination.netWeightG) || 0 })))
    const payload: ConfirmProcessingBatchInput = {
      weightExceptionReason: draft.weightExceptionReason || undefined,
      batchId: draft.batchId,
      processType: draft.processType,
      sourceProductId: selectedProduct.id,
      location: locationKey,
      inputWeightG: allocationTotalG,
      processingDate: draft.processingDate,
      note: draft.notes.trim().slice(0, 500),
      sourceAllocations: draft.sources.map(row => {
        const grams = kgInputToGrams(row.quantityKg)!
        return { lotId: row.lotId, quantity: grams / 1000, measuredNetWeightG: grams }
      }),
      destinations: draft.destinations.map(destination => {
        const netWeightG = gramsInput(destination.netWeightG)!
        if (destination.kind === 'discard') return { id: destination.id, kind: 'discard', commercialQuantity: 0, netWeightG, reason: destination.reason.trim() }
        const target = data.products.find(product => product.id === destination.productId)!
        return {
          id: destination.id, kind: destination.kind, productId: target.id, commercialUnit: target.unitType,
          commercialQuantity: Number(destination.commercialQuantity.replace(',', '.')), netWeightG,
          ...(destination.nominalWeightG && gramsInput(destination.nominalWeightG) ? { nominalWeightG: gramsInput(destination.nominalWeightG)! } : {}),
          lotCode: destination.lotCode.trim(), ...(destination.continuePhysicalLot ? { continuePhysicalLot: true } : {}), manufacturedOn: destination.manufacturedOn, packagedOn: destination.packagedOn, expiresOn: destination.expiresOn,
          weightBasis: target.unitType === 'kg' ? 'measured_total' : destination.weightBasis,
          ...(destination.reason.trim() ? { reason: destination.reason.trim() } : {}),
          ...(destination.kind === 'courtesy' ? { qualityConfirmed: destination.qualityConfirmed, qualityReason: destination.qualityReason.trim() } : {}),
        }
      }),
      packagingMaterials: activeMaterials(draft.materials).map(material => ({
        id: material.id, description: material.description.trim(), quantityMilli: decimalInputToScaledInteger(material.quantity, 1000)!,
        damagedQuantityMilli: material.damaged.trim() ? decimalInputToScaledInteger(material.damaged, 1000)! : 0,
        costCents: material.costBs.trim() ? decimalInputToScaledInteger(material.costBs, 100)! : null,
        ...(material.expenseId.trim() ? { expenseId: material.expenseId.trim() } : {}),
      })) as ProcessingPackagingMaterial[],
      costComponents: draft.costs.map(cost => ({
        id: cost.id, kind: cost.kind, amountCents: cost.amountBs.trim() ? decimalInputToScaledInteger(cost.amountBs, 100)! : null,
        ...(cost.expenseId.trim() ? { expenseId: cost.expenseId.trim() } : {}), alreadyRecognizedAsOperatingExpense: Boolean(cost.expenseId.trim()),
        capitalizable: false, sourceReference: cost.sourceReference.trim(),
      })) as ProcessingCostComponent[],
    }
    return payload
  }

  const finishConfirmed = () => {
    localStorage.removeItem(draftKey(session.uid))
    setConfirmedBatch({ batchId: draft.batchId, operationId: draft.operationId })
    setSubmitState('confirmed')
    setMessage(`Elaboración ${draft.batchId} confirmada por el servidor. El producto terminado continúa bloqueado para venta y despacho hasta su liberación comercial.`)
    setError('')
    void loadProcessingBatchPage(session.role === 'warehouse' ? locationKey : undefined, null, 20, historyDateRange).then(page => setHistory(page.rows)).catch(() => undefined)
  }
  const recoverRejected = (errorMessage?: string) => {
    const resetTargetId = errorMessage && CONTINUATION_RESET_RE.test(errorMessage)
      ? (errorMessage.match(/\[CONTINUE_LOT:([^\]]+)\]/)?.[1] || null)
      : null
    setDraft(current => ({
      ...current, operationPending: false, operationId: randomId('processing_operation'),
      batchId: randomId('processing_batch'),
      destinations: resetTargetId
        ? current.destinations.map(item => item.id === resetTargetId ? { ...item, continuePhysicalLot: false } : item)
        : current.destinations,
    }))
    setSubmitState('rejected')
  }
  const checkOperation = async () => {
    if (submitLock.current) return
    submitLock.current = true
    setError(''); setMessage('Consultando el estado definitivo en el servidor…')
    try {
      const state = await getProcessingOperationState(draft.operationId)
      if (state.status === 'confirmed') {
        setConfirmedBatch({ batchId: state.batchId || draft.batchId, operationId: draft.operationId })
        setSubmitState('confirmed')
        setMessage('El servidor ya confirmó la operación vinculada a este identificador. Revisa la elaboración en Historial antes de iniciar otra. El borrador permanece en este dispositivo.')
        return
      }
      if (state.status === 'rejected') {
        recoverRejected(state.error)
        if (state.error) setError(state.error)
        if (state.error?.includes('[CONTINUE_LOT:')) revealProcessingField('continuation-' + state.error.split('[CONTINUE_LOT:')[1].split(']')[0])
        setMessage('El intento anterior fue rechazado. Conservamos el borrador y los datos confirmados para que revises e intentes nuevamente.')
        return
      }
      if (state.status === 'queued') { setSubmitState('unknown'); setMessage('La operación sigue en cola. No generes otra operación ni cambies el borrador; vuelve a comprobar más tarde.') ; return }
      setSubmitState('idle'); setDraft(current => ({ ...current, operationPending: false })); setMessage('El servidor no encuentra la operación. Puedes reenviar el mismo borrador con el mismo identificador.')
    } catch (reason) { setSubmitState('unknown'); setError(`No se pudo consultar el estado: ${(reason as Error).message}`); setMessage('Respuesta desconocida. Se conserva el mismo identificador para comprobar de nuevo.') } finally { submitLock.current = false }
  }
  const submit = async () => {
    if (submitLock.current || submitState === 'sending' || submitState === 'unknown') return
    setError(''); setMessage('')
    let payload: ConfirmProcessingBatchInput
    try { payload = validateAndBuildPayload() } catch (reason) { setError((reason as Error).message); return }
    if (quantityWarnings.length && !(session.role === 'admin' && (draft.weightExceptionReason || '').trim().length >= 12)) { setStep(1); setError(quantityWarnings[0]); return }
    if (warehouseNeedsAdmin) { setError('Este borrador incluye cortesía o descarte, que requieren confirmación de Administración. Se guardó solo en este dispositivo; no se envió al servidor ni reservó stock.'); return }
    const pendingDraft = { ...draft, operationPending: true }
    if (!persistDraft(session.uid, pendingDraft)) { setError('No se pudo guardar el identificador seguro en este dispositivo. No se envió la elaboración; libera espacio o habilita almacenamiento e inténtalo nuevamente.'); return }
    setDraft(pendingDraft)
    submitLock.current = true; setSubmitState('sending'); setMessage('Enviando para validación transaccional del servidor…')
    try {
      await confirmProcessingBatch(payload, draft.operationId)
      finishConfirmed()
    } catch (reason) {
      const errorMessage = (reason as Error).message || 'No se pudo confirmar la elaboración.'
      try {
        const status = await getProcessingOperationState(draft.operationId)
        if (status.status === 'confirmed') { finishConfirmed(); return }
        if (status.status === 'queued') { setSubmitState('unknown'); setMessage('Pendiente de comprobación. No vuelvas a registrarla; consulta el estado con el mismo identificador.'); setError(errorMessage); return }
        if (status.status === 'rejected') { recoverRejected(status.error); setError(status.error); if (status.error.includes('[CONTINUE_LOT:')) revealProcessingField('continuation-' + status.error.split('[CONTINUE_LOT:')[1].split(']')[0]); setMessage('El servidor rechazó la operación sin confirmarla. Conservamos tus datos ingresados para que corrijas e intentes nuevamente.') ; return }
        setSubmitState('rejected'); setDraft(current => ({ ...current, operationPending: false })); setError(errorMessage); setMessage('No hay una operación guardada. El borrador y su identificador se conservan.')
      } catch {
        setSubmitState('unknown'); setError(errorMessage); setMessage('No se conoce el resultado. Conservamos el identificador; primero comprueba el estado antes de reintentar.')
      }
    } finally { submitLock.current = false }
  }
  const refreshHistory = async (more = false) => {
    setLoadingHistory(true); setHistoryError('')
    try {
      const sourceLocation = session.role === 'warehouse' ? locationKey : historyWarehouse === 'all' ? undefined : historyWarehouse === 'central' ? 'central' : `warehouse__${historyWarehouse}`
      const page = await loadProcessingBatchPage(sourceLocation, more ? historyCursor : null, 20, historyDateRange)
      setHistory(rows => more ? [...rows, ...page.rows] : page.rows); setHistoryCursor(page.cursor); setHistoryHasMore(page.hasMore)
    } catch (reason) { setHistoryError((reason as Error).message || 'No se pudo consultar el historial.') }
    finally { setLoadingHistory(false) }
  }
  const locationOptions = [{ id: 'central', name: 'Almacén central', active: true }, ...data.warehouses.filter(warehouse => warehouse.active)]
  const sourceProducts = data.products.filter(product => product.active && !product.deleted && product.unitType === 'kg' && data.lots.some(lot => isEligibleProcessingLot(lot, product.id, locationKey, today)))
  const destinationsProducts = data.products.filter(product => product.active && !product.deleted)

  const sourceProductOptions = useMemo(() => {
    return sourceProducts.map(product => {
      const availableLots = data.lots.filter(lot => isEligibleProcessingLot(lot, product.id, locationKey, today))
      const totalAvailableKg = availableLots.reduce((sum, lot) => sum + lotAvailableQuantity(lot, locationKey), 0)
      return {
        value: product.id,
        label: product.name,
        description: `Categoría: ${product.category || 'General'} · ${availableLots.length} ${availableLots.length === 1 ? 'lote elegible' : 'lotes elegibles'}`,
        trailing: `${totalAvailableKg.toFixed(3)} kg`,
      }
    })
  }, [sourceProducts, data.lots, locationKey, today])

  const destinationProductOptions = useMemo(() => {
    const compatibleTargets = selectedProduct
      ? getCompatibleDestinationProducts(selectedProduct, destinationsProducts, draft.processType)
      : destinationsProducts
    return compatibleTargets.map(product => ({
      value: product.id,
      label: product.name,
      description: `Categoría: ${product.category || 'General'} · Unidad: ${product.unitType}`,
      trailing: commercialUnitLabel(product.unitType, 1),
      disabled: selectedProduct ? product.id === selectedProduct.id : false,
    }))
  }, [destinationsProducts, selectedProduct, draft.processType])

  return <Screen title="Sacheteado y Embolsado" subtitle="Registra el consumo real, los destinos físicos y el lote derivado. La confirmación y los cambios de stock ocurren únicamente en el servidor.">
    <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
      {([['new','Nueva elaboración'],['reservations','Mercadería reservada'],['review','Revisión de producto'],['repack','Reenvasado'],['history','Historial']] as const).map(([key,label]) => <button key={key} type="button" onClick={() => { setTab(key); setSelectedBatch(null); if (key === 'new' && submitState === 'confirmed') startNewElaboration() }} aria-current={tab === key ? 'page' : undefined} className={`min-h-11 rounded-xl px-2 text-xs font-extrabold sm:text-sm ${tab === key ? 'bg-[var(--primary)] text-white' : 'border border-slate-200 bg-white text-slate-700'}`}>{label}</button>)}
    </div>

    {tab === 'new' && <ProcessingGuide topic="new" onStart={() => setWalkthroughOpen(true)} />}
    {tab === 'history' && <ProcessingGuide topic="history" />}

    {['reservations','review','repack'].includes(tab) && <ProcessingOperationsView mode={tab as 'reservations' | 'review' | 'repack'} session={session} products={data.products} lots={data.lots} locationOptions={[{id:'central',name:'Almacén central'}, ...data.warehouses.filter(item => item.active)]} initialReservationId={reservationTarget || undefined} onInitialReservationHandled={onReservationTargetHandled} onNavigateMode={next => setTab(next)} />}

    {tab === 'history' && <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4"><button type="button" onClick={() => { setHistoryMode('batches'); setSelectedBatch(null) }} className={`min-h-10 rounded-xl px-2 text-xs font-extrabold ${historyMode === 'batches' ? 'bg-slate-800 text-white' : 'border border-slate-200 bg-white'}`}>Elaboraciones</button><button type="button" onClick={() => { setHistoryMode('reviews'); setSelectedBatch(null) }} className={`min-h-10 rounded-xl px-2 text-xs font-extrabold ${historyMode === 'reviews' ? 'bg-slate-800 text-white' : 'border border-slate-200 bg-white'}`}>Revisiones</button><button type="button" onClick={() => { setHistoryMode('repackings'); setSelectedBatch(null) }} className={`min-h-10 rounded-xl px-2 text-xs font-extrabold ${historyMode === 'repackings' ? 'bg-slate-800 text-white' : 'border border-slate-200 bg-white'}`}>Reenvasados</button><button type="button" onClick={() => { setHistoryMode('reports'); setSelectedBatch(null) }} className={`min-h-10 rounded-xl px-2 text-xs font-extrabold ${historyMode === 'reports' ? 'bg-slate-800 text-white' : 'border border-slate-200 bg-white'}`}>Reportes</button></div>
      {historyMode === 'reports' && <ProcessingReportsView session={session} products={data.products} lots={data.lots} locationOptions={locationOptions} />}
      {session.role === 'admin' && <Field label="Filtrar por almacén"><SelectInput value={historyWarehouse} onChange={event => setHistoryWarehouse(event.target.value)}><option value="all">Todos los almacenes</option>{locationOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</SelectInput></Field>}
      {historyMode === 'batches' && (
        <div className="space-y-2 rounded-2xl border border-slate-200 bg-slate-50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase text-slate-500">Filtrar por fecha</span>
            {historyDateRange && (
              <span className="text-xs font-extrabold text-slate-700">
                {historyDateRange.from} al {historyDateRange.to}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {BATCH_DATE_PRESETS.map(p => (
              <button
                key={p.id}
                type="button"
                onClick={() => { setHistoryPreset(p.id); setHistoryCursor(null) }}
                className={`min-h-9 rounded-xl px-3 text-xs font-extrabold transition ${
                  historyPreset === p.id
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          {historyPreset === 'custom' && (
            <div className="grid grid-cols-2 gap-2 pt-1 sm:max-w-md">
              <Field label="Desde">
                <TextInput
                  type="date"
                  value={customHistoryRange.from}
                  onChange={e => { setCustomHistoryRange(cur => ({ ...cur, from: e.target.value })); setHistoryCursor(null) }}
                />
              </Field>
              <Field label="Hasta">
                <TextInput
                  type="date"
                  value={customHistoryRange.to}
                  onChange={e => { setCustomHistoryRange(cur => ({ ...cur, to: e.target.value })); setHistoryCursor(null) }}
                />
              </Field>
            </div>
          )}
        </div>
      )}
      {historyMode === 'reviews' && <ProcessingOperationsView mode="history-reviews" session={session} products={data.products} lots={data.lots} locationOptions={locationOptions} />}
      {historyMode === 'repackings' && <ProcessingOperationsView mode="history-repackings" session={session} products={data.products} lots={data.lots} locationOptions={locationOptions} />}
      {historyMode === 'batches' && selectedBatch ? <SectionCard title="Detalle de elaboración" action={<SecondaryButton onClick={() => setSelectedBatch(null)}>Volver al historial</SecondaryButton>}>
        <BatchDetail batch={selectedBatch} products={data.products} locations={locationOptions} />
        {session.role === "admin" && selectedBatch.status === "confirmed" && selectedBatch.processType === "bagging" && <ProcessingMassRectification key={selectedBatch.id} batch={selectedBatch} />}
        {session.role === 'admin' && data.lots.filter(lot => lot.processingBatchId === selectedBatch.id && lot.processingDestinationKind === 'finished').map(lot => <ProcessingCommercialRelease key={lot.id} lot={lot} />)}
      </SectionCard> : historyMode === 'batches' ? <>
        {loadingHistory && history.length === 0 ? <LoadingState label="Consultando últimas elaboraciones…" /> : historyError ? <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{historyError}<button type="button" className="ml-2 font-bold underline" onClick={() => void refreshHistory()}>Reintentar</button></div> : history.length === 0 ? <EmptyBlock title="Todavía no hay elaboraciones" description="Las elaboraciones confirmadas aparecerán aquí. Los borradores locales no se mezclan con el historial del servidor." /> : <div className="space-y-2">
          {history.map(batch => <button key={batch.id} type="button" onClick={() => setSelectedBatch(batch)} className="w-full min-w-0 rounded-2xl border border-slate-200 bg-white p-3 text-left hover:border-slate-300">
            <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-extrabold text-slate-900">{batch.sourceProductName || data.products.find(product => product.id === batch.sourceProductId)?.name || batch.sourceProductId}</span><span className="rounded-full bg-emerald-50 px-2 py-1 text-[10px] font-black text-emerald-800">CONFIRMADA · consultar estado del lote</span></div>
            <p className="mt-1 text-xs text-slate-600">{formatDateTime(batch.confirmedAt || batch.createdAt)} · {formatKgFromGrams(batch.inputWeightG)} · {batch.responsibleName}</p>
            <p className="mt-1 break-all text-[10px] text-slate-400">Elaboración {batch.id}</p>
          </button>)}
          {historyHasMore && <SecondaryButton full disabled={loadingHistory} onClick={() => void refreshHistory(true)}>{loadingHistory ? 'Cargando…' : 'Cargar más'}</SecondaryButton>}
          <SecondaryButton full disabled={loadingHistory} onClick={() => void refreshHistory()}><RefreshCw size={15} />Actualizar</SecondaryButton>
        </div>}
      </> : null}
    </div>}

    {tab === 'new' && (
      submitState === 'confirmed' ? (
        <SectionCard title="Elaboración confirmada exitosamente">
          <div className="space-y-4 py-4 text-center sm:py-8">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
              <CheckCircle2 size={36} />
            </div>
            <div className="space-y-1">
              <h3 className="text-lg font-black text-slate-900">¡Elaboración confirmada en el servidor!</h3>
              <p className="text-sm font-semibold text-slate-600">
                Identificador: <span className="font-mono font-bold text-slate-900">{confirmedBatch?.batchId || draft.batchId}</span>
              </p>
              <p className="mx-auto max-w-md text-xs text-slate-500">
                {message}
              </p>
            </div>
            <div className="mx-auto flex max-w-sm flex-col gap-2 pt-2 sm:flex-row">
              <PrimaryButton full onClick={startNewElaboration}>
                <Plus size={16} /> Iniciar otra elaboración
              </PrimaryButton>
              <SecondaryButton full onClick={() => { setTab('history'); setHistoryMode('batches'); setSelectedBatch(null) }}>
                Ver historial
              </SecondaryButton>
            </div>
          </div>
        </SectionCard>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-1 rounded-2xl bg-slate-100 p-1 sm:grid-cols-4">
            {['Origen', 'Producción', 'Materiales', 'Confirmación'].map((label, index) => <button key={label} type="button" onClick={() => setStep(index)} aria-current={step === index ? 'step' : undefined} className={`min-h-10 rounded-xl px-1 text-[11px] font-extrabold ${step === index ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>{index + 1}. {label}</button>)}
          </div>

          {message && <div role="status" className="rounded-2xl border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">{message}</div>}
          {error && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-900"><AlertTriangle className="mt-0.5 shrink-0" size={17} /><span className="min-w-0 flex-1">{error.replace(/\s*\[CONTINUE_LOT:[^\]]+\]/, '')}</span>{error.includes('[CONTINUE_LOT:') ? <button type="button" className="min-h-10 rounded-lg border border-rose-300 bg-white px-3 text-xs font-extrabold" onClick={() => revealProcessingField('continuation-' + error.split('[CONTINUE_LOT:')[1].split(']')[0], 1)}>Ver campo</button> : getErrorAnchor(error) && <button type="button" className="min-h-10 rounded-lg border border-rose-300 bg-white px-3 text-xs font-extrabold" onClick={() => { const target = getErrorAnchor(error)!; setStep(target.formStep); requestAnimationFrame(() => { const element = document.querySelector<HTMLElement>(`[data-processing-anchor="${target.anchor}"]`); element?.scrollIntoView({ behavior: 'smooth', block: 'center' }); element?.classList.add('ring-4', 'ring-amber-400', 'ring-offset-2'); window.setTimeout(() => element?.classList.remove('ring-4', 'ring-amber-400', 'ring-offset-2'), 2400) }) }}>Ver campo</button>}</div>}
          {submitState === 'rejected' && <SecondaryButton onClick={() => { if (window.confirm('¿Reemplazar este borrador rechazado por una elaboración vacía?')) startNewElaboration() }}>Iniciar otra elaboración</SecondaryButton>}
          {submitState === 'unknown' && <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><b>Resultado pendiente de comprobación.</b> El borrador no se puede editar ni enviar con un ID distinto.<div className="mt-2"><PrimaryButton onClick={() => void checkOperation()}><RefreshCw size={16} />Comprobar estado</PrimaryButton></div></div>}

      {step === 0 && <SectionCard title="Paso 1 · Producto de origen y lotes">
        <div className="space-y-3">
          {canAdmin ? <Field label="Almacén de origen" required><SelectInput value={draft.location} onChange={event => editDraft(current => ({ ...current, location: event.target.value, sourceProductId: '', sources: [], destinations: [freshDestination(today)], materials: [], costs: [], weightExceptionReason: '' }))}>{locationOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</SelectInput></Field> : <div className="rounded-xl bg-slate-50 p-3 text-sm"><b>Almacén asignado:</b> {data.warehouses.find(item => item.id === fixedLocation)?.name || (fixedLocation === 'central' ? 'Almacén central' : fixedLocation)}</div>}
          <Field label="Tipo de elaboración"><SelectInput data-processing-anchor="process-type" value={draft.processType} onChange={event => handleProcessTypeChange(event.target.value as Draft['processType'])}><option value="bagging">Sacheteado y embolsado</option><option value="portioning">Porcionado</option></SelectInput><p className="mt-1 text-xs text-slate-500">Este flujo transforma producto a granel. El reemplazo de bolsas de producto terminado y la liberación de pendientes requieren procedimientos separados.</p></Field>
          <Field label="Producto a granel · unidad kg" required hint="Solo aparecen SKU con lotes elegibles. El servidor vuelve a comprobar stock, lote y vencimiento al confirmar.">
            <ChoiceButton
              dataProcessingAnchor="source-product"
              label={selectedProduct?.name}
              description={selectedProduct ? `Categoría: ${selectedProduct.category || 'General'} · Unidad: kg` : undefined}
              placeholder="Seleccionar producto a granel…"
              onClick={() => setIsSourceProductModalOpen(true)}
            />
          </Field>
          {selectedProduct && <div className="grid grid-cols-2 gap-2"><div className="rounded-xl border border-slate-200 p-3"><p className="text-[10px] font-black uppercase text-slate-500">Existencia física</p><p className="mt-1 font-black tabular-nums">{(stock?.physical || 0).toFixed(3)} kg</p></div><div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3"><p className="text-[10px] font-black uppercase text-emerald-800">Disponible para procesar</p><p className="mt-1 font-black tabular-nums text-emerald-900">{(stock?.available || 0).toFixed(3)} kg</p></div></div>}
          {selectedProduct && <div data-processing-anchor="source-lots" className="space-y-2"><p className="text-xs font-black uppercase tracking-wide text-slate-500">Lotes elegibles (vence primero)</p>{eligibleLots.length === 0 ? <EmptyBlock title="Sin lotes elegibles" description="Se excluyen lotes vencidos, sintéticos, en cuarentena, bloqueados o con origen físico pendiente." /> : eligibleLots.map(lot => {
            const selected = selectedLotIds.has(lot.id); const row = draft.sources.find(source => source.lotId === lot.id)
            return <div key={lot.id} className={`grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-3 rounded-2xl border p-3.5 sm:grid-cols-[auto_minmax(0,1fr)_minmax(160px,210px)] transition ${selected ? 'border-emerald-300 bg-emerald-50/40 shadow-sm' : 'border-slate-200 bg-white'}`}>
              <input type="checkbox" aria-label={`Seleccionar lote ${lot.lotCode}`} checked={selected} onChange={event => event.target.checked ? addSource(lot) : removeSource(lot.id)} className="mt-1 h-5 w-5 rounded accent-[var(--primary)]" />
              <div className="min-w-0">
                <p className="break-words text-sm sm:text-base font-extrabold text-slate-900 leading-snug">{lot.lotCode}</p>
                <p className="mt-0.5 text-xs font-medium text-slate-600">Elab. {lot.manufacturedOn} · Vence {lot.expiresOn} · {lot.productionCost == null ? 'Costo no disponible' : `Costo histórico Bs ${lot.productionCost.toFixed(2)}`}</p>
                <p className="mt-1.5 text-xs sm:text-sm font-black text-emerald-800">Físico {lotAvailableQuantity(lot, locationKey).toFixed(3)} kg disponible</p>
              </div>
              {selected && <div data-processing-anchor="source-quantity"><Field label="Kg reales utilizados" required hint="Máximo 3 decimales"><NumberInput min="0.001" max={lotAvailableQuantity(lot, locationKey)} step="0.001" inputMode="decimal" value={row?.quantityKg || ''} onChange={event => editDraft(current => ({ ...current, sources: current.sources.map(source => source.lotId === lot.id ? { ...source, quantityKg: event.target.value } : source) }))} placeholder="0,000" /></Field><ProcessingContextHelp topic="sourceQuantity" /></div>}
            </div>
          })}</div>}
          <Field label="Fecha del proceso" required><TextInput data-processing-anchor="processing-date" type="date" max={today} value={draft.processingDate} onChange={event => editDraft(current => ({ ...current, processingDate: event.target.value }))} /></Field>
          <p className="rounded-xl bg-amber-50 p-3 text-xs font-semibold text-amber-900">No se permite usar paquetes o unidades como materia prima en esta fase. La suma de las asignaciones de lote debe coincidir con los gramos medidos de entrada.</p>
        </div>
      </SectionCard>}

      {step === 1 && <SectionCard title="Paso 2 · Producción y destinos físicos" action={<SecondaryButton onClick={() => editDraft(current => ({ ...current, destinations: [...current.destinations, freshDestination(today)] }))}><Plus size={15} />Añadir salida</SecondaryButton>}>
        <div className="mb-3 rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs text-sky-950"><b>Peso nominal:</b> peso comercial declarado de un paquete. El sistema calcula el total nominal multiplicándolo por la cantidad. <b>Peso neto real:</b> total medido del alimento terminado, sin plástico. El sobrepeso sobre el nominal se informa como merma no cobrada, pero queda dentro del producto y de su costo; no se agrega otra vez como destino físico.</div>
        <div className="space-y-3">{draft.destinations.map((destination, index) => {
          const target = destinationsProducts.find(product => product.id === destination.productId)
          const existing = continuation(destination)
          return <article key={destination.id} className="min-w-0 rounded-2xl border border-slate-200 p-3">
            <div className="mb-2 flex items-center justify-between gap-2"><h3 className="text-sm font-extrabold">Destino {index + 1}</h3>{draft.destinations.length > 1 && <button type="button" aria-label="Quitar destino" onClick={() => editDraft(current => ({ ...current, destinations: current.destinations.filter(row => row.id !== destination.id) }))} className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-rose-700"><Trash2 size={16} /></button>}</div>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <Field label="Destino físico" required><SelectInput data-processing-anchor="destination-kind" value={destination.kind} onChange={event => updateDestination(destination.id, { kind: event.target.value as ProcessingDestinationKind, productId: event.target.value === 'discard' ? '' : destination.productId })}>{Object.entries(labelKind).filter(([key]) => key !== 'other').map(([key, label]) => <option key={key} value={key}>{label}</option>)}</SelectInput></Field>
              {destination.kind !== 'discard' && (
                <div>
                  <Field label="SKU terminado existente" required hint="La categoría y la unidad son campos distintos. Revise la unidad del SKU; esa unidad es la que se registrará en Inventario.">
                    <ChoiceButton
                      dataProcessingAnchor="finished-product"
                      label={target ? `${target.name} (${commercialUnitLabel(target.unitType, 1)})` : undefined}
                      description={target ? `Categoría: ${target.category || 'General'} · Unidad: ${target.unitType}` : undefined}
                      placeholder="Seleccionar SKU de destino…"
                      onClick={() => setDestinationPickerIndex(index)}
                    />
                  </Field>
                  {selectedProduct && target && (() => {
                    const compatibility = evaluateProductCompatibility(selectedProduct, target, draft.processType)
                    return !compatibility.compatible ? (
                      <p role="alert" className="mt-2 flex gap-2 rounded-xl border-2 border-rose-400 bg-rose-50 p-3 text-xs font-extrabold text-rose-950">
                        <AlertTriangle className="shrink-0" size={17} />
                        <span>{compatibility.reason}</span>
                      </p>
                    ) : null
                  })()}
                </div>
              )}
              {destination.kind !== 'discard' && <div data-processing-anchor="commercial-quantity">
                <Field label={`Cantidad comercial ${target ? `(${target.unitType})` : ''}`} required hint={target?.unitType === 'kg' ? 'Debe coincidir exactamente con los gramos netos.' : 'Número de paquetes/unidades que quedarán registrados en Inventario. Ejemplo: si obtiene 99 bolsas de 1 kg, escriba 99. El peso no infiere esta cantidad.'}><NumberInput min="0" step={target?.unitType === 'kg' ? '0.001' : '1'} value={destination.commercialQuantity} onChange={event => updateDestination(destination.id, { commercialQuantity: event.target.value })} placeholder={target?.unitType === 'kg' ? '0,000' : '0'} /></Field>
                {target && target.unitType !== 'kg' && Number.isSafeInteger(Number(destination.commercialQuantity.replace(',', '.'))) && Number(destination.commercialQuantity.replace(',', '.')) > 0 && <p className="mt-1 rounded-lg border border-sky-200 bg-sky-50 p-2 text-xs font-extrabold text-sky-950" aria-live="polite">Inventario que se creará: {Number(destination.commercialQuantity.replace(',', '.'))} {commercialUnitLabel(target.unitType, Number(destination.commercialQuantity.replace(',', '.')))}</p>}
                {target && (() => { const warning = suspiciousQuantityMessage(target, Number(destination.commercialQuantity.replace(',', '.')), gramsInput(destination.nominalWeightG) || 0, gramsInput(destination.netWeightG) || 0); return warning ? <p role="alert" className="mt-2 flex gap-2 rounded-xl border-2 border-rose-400 bg-rose-50 p-3 text-xs font-extrabold text-rose-950"><AlertTriangle className="shrink-0" size={17} />{warning}</p> : null })()}
              </div>}
              <div data-processing-anchor={destination.kind === 'discard' ? 'discard' : 'net-weight'}><Field label="Peso neto real medido (g)" required><NumberInput min="1" step="1" value={destination.netWeightG} onChange={event => updateDestination(destination.id, { netWeightG: event.target.value })} placeholder="Ej. 9000" /></Field><ProcessingContextHelp topic={destination.kind === 'discard' ? 'discard' : 'netWeight'} /></div>
              {destination.kind !== 'discard' && <div data-processing-anchor="nominal-weight"><Field label="Peso nominal (g, informativo)"><NumberInput min="1" step="1" value={destination.nominalWeightG} onChange={event => updateDestination(destination.id, { nominalWeightG: event.target.value })} placeholder="Ej. 250" /></Field><ProcessingContextHelp topic="nominalWeight" /></div>}
              {destination.kind !== 'discard' && <Field label="Código de lote físico" required><TextInput id={`continuation-${destination.id}`} data-processing-anchor="lot-code" maxLength={80} value={destination.lotCode} onChange={event => updateDestination(destination.id, { lotCode: event.target.value, ...(destination.continuePhysicalLot ? { manufacturedOn: today, expiresOn: '' } : {}) })} placeholder="Código de lote" /></Field>}
              {existing && <div id={`continuation-${destination.id}-panel`} className={`sm:col-span-2 rounded-xl border p-3 text-xs space-y-1.5 ${existing.compatible ? 'border-sky-300 bg-sky-50 text-sky-950' : 'border-rose-300 bg-rose-50 text-rose-950'}`}>
                <p className="font-extrabold">
                  Lote terminado existente: {target?.name || existing.primaryLot.productName} · Código {existing.primaryLot.lotCode}
                </p>
                {existing.matchingLots.map(lot => (
                  <p key={lot.id}>
                    Registrado: elaboración <b>{lot.manufacturedOn}</b> · vencimiento <b>{lot.expiresOn}</b>{lot.packagedOn ? ` · embolsado anterior ${lot.packagedOn}` : ''}
                  </p>
                ))}
                {existing.historicalOrigins.length > 0 && (
                  <div>
                    <span className="font-bold">Orígenes históricos del lote físico: </span>
                    <span>
                      {existing.historicalOrigins.map(origin =>
                        `${origin.lotCode} (elab. ${origin.manufacturedOn || '—'}, vence ${origin.expiresOn || '—'} · ${origin.exhausted ? 'agotado' : `${origin.availableQuantity.toFixed(3)} kg disp.`})`,
                      ).join(' · ')}
                    </span>
                  </div>
                )}
                <div>
                  <span className="font-bold">Lotes fuente seleccionados actualmente: </span>
                  <span>
                    {existing.selectedOrigins.length > 0
                      ? existing.selectedOrigins.map(origin => `${origin.lotCode} (${origin.availableQuantity.toFixed(3)} kg disp.)`).join(' · ')
                      : 'Ninguno'}
                  </span>
                </div>
                {existing.problem ? (
                  <p role="alert" className="font-extrabold text-rose-900">{existing.problem}</p>
                ) : (
                  <p className="font-bold text-emerald-900">{existing.summaryMessage}</p>
                )}
                {existing.compatible && <label className="mt-2 flex items-start gap-2 font-semibold">
                  <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--primary)]" checked={Boolean(destination.continuePhysicalLot)} onChange={event => updateDestination(destination.id,
                    event.target.checked ? { continuePhysicalLot: true, manufacturedOn: existing.primaryLot.manufacturedOn, expiresOn: existing.primaryLot.expiresOn }
                      : { continuePhysicalLot: false, manufacturedOn: today, expiresOn: '' })} />
                  <span>Confirmo que es el mismo lote físico y que la etiqueta coincide con las fechas registradas.</span>
                </label>}
              </div>}
              {!existing && error.includes(`[CONTINUE_LOT:${destination.id}]`) && <p role="alert" className="sm:col-span-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs font-bold text-rose-900">El servidor encontró este lote. Recarga los datos y revisa su etiqueta antes de continuar.</p>}
              {destination.kind !== 'discard' && <Field label="Fecha de elaboración" required><TextInput data-processing-anchor="manufactured-date" type="date" max={today} readOnly={Boolean(destination.continuePhysicalLot && existing)} value={destination.manufacturedOn} onChange={event => updateDestination(destination.id, { manufacturedOn: event.target.value })} />{existing && destination.manufacturedOn && destination.manufacturedOn !== existing.primaryLot.manufacturedOn && <span className="block text-xs text-amber-900">Elaboración registrada: {existing.primaryLot.manufacturedOn}. Ingresada: {destination.manufacturedOn}. Coteja la etiqueta antes de confirmar.</span>}</Field>}
              {destination.kind !== 'discard' && <Field label="Fecha de embolsado" required><TextInput data-processing-anchor="packaged-date" type="date" max={today} value={destination.packagedOn} onChange={event => updateDestination(destination.id, { packagedOn: event.target.value })} /></Field>}
              {destination.kind !== 'discard' && <div data-processing-anchor="expiry-date"><Field label="Vencimiento" required hint="San José define el vencimiento de la presentación terminada; puede ser posterior al lote de granel, pero no anterior al embolsado."><TextInput type="date" readOnly={Boolean(destination.continuePhysicalLot && existing)} value={destination.expiresOn} onChange={event => updateDestination(destination.id, { expiresOn: event.target.value })} />{existing && destination.expiresOn && destination.expiresOn !== existing.primaryLot.expiresOn && <span className="block text-xs text-amber-900">Vencimiento registrado: {existing.primaryLot.expiresOn}. Ingresado: {destination.expiresOn}. Coteja la etiqueta antes de confirmar.</span>}</Field><ProcessingContextHelp topic="expiry" /></div>}
              {target && target.unitType !== 'kg' && <div data-processing-anchor="weight-basis"><Field label="Base del peso real" required><SelectInput value={destination.weightBasis} onChange={event => updateDestination(destination.id, { weightBasis: event.target.value as ProcessingWeightBasis })}><option value="measured_total">Peso total medido</option><option value="documented_average">Promedio documentado</option></SelectInput></Field><ProcessingContextHelp topic="weightBasis" /></div>}
              {destination.kind === 'finished' && (() => {
                const summary = calculateNominalWeightSummary(Number(destination.commercialQuantity.replace(',', '.')), gramsInput(destination.nominalWeightG) || 0, gramsInput(destination.netWeightG) || 0)
                if (!summary) return null
                return <div className="sm:col-span-2 rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-xs text-indigo-950" aria-label="Resumen de peso nominal, real y merma por sobrepeso">
                  <p className="font-extrabold">{summary.commercialQuantity} paquetes × {formatGrams(summary.nominalWeightGPerPackage)} g nominales = {formatGrams(summary.nominalTotalWeightG)} g de peso nominal total</p>
                  <p className="mt-1">Peso neto real: <b>{formatGrams(summary.netWeightG)} g</b> · promedio físico informativo: <b>{formatGrams(summary.averageNetWeightG)} g por paquete</b> (no significa que cada paquete pese lo mismo).</p>
                  {summary.nominalVarianceG > 0 ? <p className="mt-1 font-bold text-amber-900">Sobrepeso no cobrado / merma incluida en sachets: {formatGrams(summary.overweightMermaG)} g. Permanece dentro del producto terminado y de su costo; no es descarte físico ni se suma otra vez a la conciliación.</p> : summary.nominalVarianceG < 0 ? <p className="mt-1 font-bold text-amber-900">El peso real total está {formatGrams(Math.abs(summary.nominalVarianceG))} g por debajo del nominal. Revise la medición; no se asume automáticamente pérdida.</p> : <p className="mt-1">Peso real igual al nominal total.</p>}
                </div>
              })()}
              {['courtesy', 'repack_pending', 'review_hold', 'discard'].includes(destination.kind) && <Field label="Motivo / condición" required><TextArea value={destination.reason} onChange={event => updateDestination(destination.id, { reason: event.target.value })} placeholder={destination.kind === 'discard' ? 'Motivo del descarte real' : 'Por qué se separa este producto'} /></Field>}
              {destination.kind === 'courtesy' && <div className="sm:col-span-2 rounded-xl border border-amber-200 bg-amber-50 p-3"><p className="text-xs font-bold text-amber-950">Reservado para cortesía; no se puede vender ni liberar desde esta pantalla.</p>{canAdmin ? <><label className="mt-2 flex min-h-11 items-center gap-2 text-xs font-bold"><input type="checkbox" checked={destination.qualityConfirmed} onChange={event => updateDestination(destination.id, { qualityConfirmed: event.target.checked })} />Confirmo aptitud para cortesía</label><Field label="Motivo de aptitud" required><TextArea value={destination.qualityReason} onChange={event => updateDestination(destination.id, { qualityReason: event.target.value })} /></Field></> : <p className="mt-2 text-xs">Solo Administración puede confirmar la aptitud. Guarda el borrador para que lo revise; todavía no se envía.</p>}</div>}
              {destination.kind === 'discard' && !canAdmin && <div className="sm:col-span-2 rounded-xl bg-amber-50 p-3 text-xs font-bold text-amber-900">El descarte requiere confirmación directa de Administración. Este formulario queda como borrador local sin cambios de stock.</div>}
            </div>
          </article>
        })}</div>
        {massDifferenceG > 0 && <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><p className="font-extrabold">Peso del proceso todavía sin destino: {formatGrams(massDifferenceG)} g</p><p className="mt-1 text-xs">Quedan {formatGrams(massDifferenceG)} g del producto de origen sin destino físico. Si fueron descartados, añade «Descarte físico real». Si quedaron separados, en revisión o para otro destino, registra lo que realmente ocurrió. No modifiques los pesos únicamente para hacerlos coincidir.</p><div className="mt-2"><SecondaryButton onClick={() => setShowDifferenceAssignment(true)}>Asignar diferencia</SecondaryButton></div></div>}
      </SectionCard>}

      {step === 2 && <div className="space-y-3">
        <SectionCard title="Paso 3 · Bolsas y materiales">
          <ProcessingGuide topic="materials" />
          <details className="rounded-xl border border-slate-200 p-3">
           <summary data-processing-anchor="materials" className="min-h-10 cursor-pointer text-sm font-extrabold text-slate-800">Materiales adicionales (opcional)</summary>
          <div className="mb-3 mt-2 flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-slate-600">No necesitas completar esta sección si no deseas registrar bolsas, etiquetas u otros materiales. Bolsas dañadas y descarte de alimento son registros distintos.</p><SecondaryButton onClick={() => editDraft(current => ({ ...current, materials: [...current.materials, { id: randomId('material'), description: '', quantity: '', damaged: '0', costBs: '', expenseId: '' }] }))}><Plus size={15} />Añadir material</SecondaryButton></div>
          {draft.materials.length === 0 ? <p className="rounded-xl bg-slate-50 p-3 text-xs text-slate-600">No se agregaron materiales. La elaboración puede continuar sin llenar esta sección.</p> : <div className="space-y-3">{draft.materials.map(material => <article key={material.id} className="grid min-w-0 gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-2">
            <Field label="Material"><TextInput value={material.description} onChange={event => editDraft(current => ({ ...current, materials: current.materials.map(row => row.id === material.id ? { ...row, description: event.target.value } : row) }))} placeholder="Bolsa, etiqueta…" /></Field>
            <div className="grid grid-cols-2 gap-2"><Field label="Usado"><NumberInput step="0.001" min="0.001" value={material.quantity} onChange={event => editDraft(current => ({ ...current, materials: current.materials.map(row => row.id === material.id ? { ...row, quantity: event.target.value } : row) }))} /></Field><Field label="Dañado"><NumberInput step="0.001" min="0" value={material.damaged} onChange={event => editDraft(current => ({ ...current, materials: current.materials.map(row => row.id === material.id ? { ...row, damaged: event.target.value } : row) }))} /></Field></div>
            <Field label="Costo conocido (Bs, opcional)"><NumberInput step="0.01" min="0" value={material.costBs} onChange={event => editDraft(current => ({ ...current, materials: current.materials.map(row => row.id === material.id ? { ...row, costBs: event.target.value } : row) }))} placeholder="Costo no disponible" /></Field>
            <Field label="Vincular egreso existente (opcional)"><SelectInput value={material.expenseId} onChange={event => editDraft(current => ({ ...current, materials: current.materials.map(row => row.id === material.id ? { ...row, expenseId: event.target.value } : row) }))}><option value="">Sin egreso vinculado</option>{data.expenses.filter(expense => !expense.voided).map(expense => <option key={expense.id} value={expense.id}>{expense.concept} · Bs {expense.amount.toFixed(2)} · {new Date(expense.createdAt).toLocaleDateString('es-BO')}</option>)}</SelectInput><span className="mt-1 block text-[11px] text-slate-500">Solo referencia; no vuelve a registrar ni modificar el gasto.</span></Field>
            <button type="button" onClick={() => editDraft(current => ({ ...current, materials: current.materials.filter(row => row.id !== material.id) }))} className="min-h-10 justify-self-start text-xs font-bold text-rose-700">Quitar material</button>
          </article>)}</div>}
          </details>
          <details className="rounded-xl border border-slate-200 p-3">
          <summary className="min-h-10 cursor-pointer text-sm font-extrabold text-slate-800">Costos auxiliares (opcional · solo informativos)</summary>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-slate-600">No se capitalizan ni alteran Egresos o Resultado.</p><SecondaryButton onClick={() => editDraft(current => ({ ...current, costs: [...current.costs, { id: randomId('cost'), kind: 'labor', amountBs: '', expenseId: '', sourceReference: '' }] }))}><Plus size={15} />Añadir costo</SecondaryButton></div>
          {draft.costs.map(cost => <div key={cost.id} className="mt-2 grid min-w-0 gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-2">
            <Field label="Tipo"><SelectInput value={cost.kind} onChange={event => editDraft(current => ({ ...current, costs: current.costs.map(row => row.id === cost.id ? { ...row, kind: event.target.value as CostDraft['kind'] } : row) }))}><option value="labor">Mano de obra</option><option value="packaging">Empaque</option><option value="other">Otro</option><option value="source_inventory">Inventario de origen (informativo)</option></SelectInput></Field>
            <Field label="Costo Bs (opcional)"><NumberInput min="0" step="0.01" value={cost.amountBs} onChange={event => editDraft(current => ({ ...current, costs: current.costs.map(row => row.id === cost.id ? { ...row, amountBs: event.target.value } : row) }))} placeholder="No disponible" /></Field>
            <Field label="Egreso existente (opcional)"><SelectInput value={cost.expenseId} onChange={event => editDraft(current => ({ ...current, costs: current.costs.map(row => row.id === cost.id ? { ...row, expenseId: event.target.value } : row) }))}><option value="">Sin egreso vinculado</option>{data.expenses.filter(expense => !expense.voided).map(expense => <option key={expense.id} value={expense.id}>{expense.concept} · Bs {expense.amount.toFixed(2)} · {new Date(expense.createdAt).toLocaleDateString('es-BO')}</option>)}</SelectInput></Field>
            <Field label="Referencia"><TextInput value={cost.sourceReference} onChange={event => editDraft(current => ({ ...current, costs: current.costs.map(row => row.id === cost.id ? { ...row, sourceReference: event.target.value } : row) }))} /></Field>
            <button type="button" onClick={() => editDraft(current => ({ ...current, costs: current.costs.filter(row => row.id !== cost.id) }))} className="min-h-10 justify-self-start text-xs font-bold text-rose-700">Quitar costo</button>
          </div>)}
          </details>
        </SectionCard>
         <SectionCard title="Observaciones"><TextArea data-processing-anchor="notes" maxLength={500} value={draft.notes} onChange={event => editDraft(current => ({ ...current, notes: event.target.value }))} placeholder="Observaciones del proceso (no sustituyen pesajes ni aprobaciones)" /></SectionCard>
      </div>}

      {step === 3 && <div className="space-y-3">
        <SectionCard title="Paso 4 · Revisar y confirmar">
          <div data-processing-anchor="inventory-result" className="mb-3 rounded-2xl border-2 border-indigo-300 bg-indigo-50 p-4 text-indigo-950">
            <p className="text-xs font-black uppercase tracking-wide">Inventario resultante</p>
            {draft.destinations.filter(destination => destination.kind === 'finished').map(destination => {
              const product = data.products.find(item => item.id === destination.productId)
              const quantity = Number(destination.commercialQuantity.replace(',', '.'))
              const unit = product?.unitType || 'unit'
              const nominalWeightG = gramsInput(destination.nominalWeightG) || 0
              const warning = product ? suspiciousQuantityMessage(product, quantity, nominalWeightG, gramsInput(destination.netWeightG) || 0) : ''
              return <div key={destination.id} className="mt-2 rounded-xl border border-indigo-200 bg-white p-3">
                <p className="font-extrabold">{product?.name || 'Producto terminado'}</p>
                <p className="mt-1 text-lg font-black">{Number.isFinite(quantity) ? quantity : 0} {commercialUnitLabel(unit, quantity)}</p>
                <p className="text-xs">Peso físico total: {formatKgFromGrams(gramsInput(destination.netWeightG) || 0)}</p>
                {nominalWeightG > 0 && <p className="text-xs">Peso nominal: {formatGrams(nominalWeightG)} g por {unit === 'package' ? 'paquete' : unit === 'unit' ? 'unidad' : 'kg'}</p>}
                {warning && <p role="alert" className="mt-2 rounded-lg border border-rose-300 bg-rose-50 p-2 text-xs font-extrabold text-rose-900">{warning}</p>}
              </div>
            })}
          </div>
           <div data-processing-anchor="summary-metrics" className="grid grid-cols-2 gap-2 sm:grid-cols-4"><Metric label="Entrada real" value={formatKgFromGrams(inputWeightG)} /><Metric label="Destinos físicos" value={formatKgFromGrams(outputWeightG)} /><Metric label="Peso del proceso pendiente de asignar" value={`${massDifferenceG > 0 ? formatGrams(massDifferenceG) : 0} g`} tone={massDifferenceG === 0 ? 'ok' : 'bad'} /><Metric label="Almacén" value={locationOptions.find(item => item.id === location)?.name || location} /></div>
          <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-950">Merma por sobrepeso no cobrado, incluida en sachets: {formatGrams(overweightMermaG)} g. Está incluida en el peso físico y costo del producto terminado; no crea otro movimiento ni otro destino. Descarte físico real: {formatGrams(physicalDiscardG)} g. Merma total informativa: {formatGrams(overweightMermaG + physicalDiscardG)} g; esta suma no genera descuentos ni costos adicionales.</p>
          <div className="mt-3 space-y-2">{draft.sources.map(source => { const lot = data.lots.find(item => item.id === source.lotId); return <div key={source.lotId} className="flex min-w-0 justify-between gap-2 rounded-xl bg-slate-50 p-3 text-xs"><span className="min-w-0 break-words"><b>{lot?.productName || selectedProduct?.name}</b> · lote <b>{lot?.lotCode || source.lotId}</b><br /><span className="text-slate-500">Asignación contable del proceso; no es identificación física individual verificada.</span></span><b className="shrink-0 tabular-nums">{source.quantityKg || '0'} kg</b></div>})}</div>
          <div className="mt-3 space-y-2">{draft.destinations.map(destination => { const product = data.products.find(item => item.id === destination.productId); return <div key={destination.id} className="flex min-w-0 justify-between gap-2 rounded-xl border border-slate-200 p-3 text-xs"><span className="min-w-0 break-words"><b>{product?.name || labelKind[destination.kind]}</b> · {labelKind[destination.kind]}<br />{destination.kind !== 'discard' ? `Lote ${destination.lotCode || 'sin completar'} · ${destination.commercialQuantity || '0'} ${product?.unitType || ''}` : `Motivo: ${destination.reason || 'pendiente'}`}</span><b className="shrink-0 tabular-nums">{destination.netWeightG || '0'} g</b></div>})}</div>
           {massError ? <div role="alert" className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold text-rose-900">{massError}{Math.abs(massDifferenceG) === 1 ? ' La diferencia de 1 g bloquea la confirmación; no se redondea.' : ''}<ProcessingContextHelp topic="difference" /></div> : <p className="mt-3 flex items-center gap-2 rounded-xl bg-emerald-50 p-3 text-sm font-bold text-emerald-900"><CheckCircle2 size={17} />Masa conciliada exactamente: 0 g de diferencia.</p>}
          <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-950">Los lotes derivados permanecen pendientes de liberación comercial; Administración los revisa y usa «Liberar para despacho y venta» desde el historial. Materiales y costos auxiliares son informativos; no se capitalizan ni alteran Egresos o Resultado.</p>
          <Field label="Notas del proceso"><TextArea value={draft.notes} onChange={event => editDraft(current => ({ ...current, notes: event.target.value }))} /></Field>
        </SectionCard>
        {quantityWarnings.length > 0 && session.role === 'admin' && <Field label="Excepción administrativa de peso: motivo documentado (mínimo 12 caracteres)"><TextArea value={draft.weightExceptionReason || ''} onChange={event => editDraft(current => ({ ...current, weightExceptionReason: event.target.value }))} /></Field>}
        <SectionCard title="Identificadores y borrador local">
          <p className="break-all text-[11px] text-slate-500">Elaboración: {draft.batchId}<br />Operación: {draft.operationId}</p>
           <div data-processing-anchor="save-draft" className="mt-2 flex flex-wrap gap-2"><SecondaryButton onClick={() => { if (persistDraft(session.uid, draft)) setMessage('Borrador guardado solo en este dispositivo. No reservó ni consumió stock.'); else setError('No se pudo guardar el borrador en este dispositivo.') }}><Save size={15} />Guardar borrador</SecondaryButton><span className="self-center text-[11px] font-semibold text-slate-500">El borrador no cambia inventario. Se vuelve a validar contra los lotes actuales al confirmar.</span></div>
        </SectionCard>
        {warehouseNeedsAdmin && <div role="status" className="rounded-2xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">Esta elaboración contiene una cortesía o descarte que debe confirmar Administración. El borrador permanece local; no hay solicitud de aprobación enviada.</div>}
        {draft.destinations.map((destination, index) => {
          if (destination.kind === 'discard') return null
          const existing = continuation(destination)
          if (!existing) return null
          const issueText = existing.problem
            || (destination.manufacturedOn !== existing.primaryLot.manufacturedOn || destination.expiresOn !== existing.primaryLot.expiresOn
              ? `Las fechas del lote físico ${existing.primaryLot.lotCode} (Destino ${index + 1}) no coinciden con las registradas.`
              : !destination.continuePhysicalLot
                ? `Falta confirmar la continuación del lote físico ${existing.primaryLot.lotCode} (Destino ${index + 1}) en el Paso 2.`
                : '')
          if (!issueText) return null
          return <div key={`step4-cont-${destination.id}`} role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-300 bg-amber-50 p-3 text-xs font-bold text-amber-950"><span>{issueText}</span><SecondaryButton onClick={() => revealProcessingField(`continuation-${destination.id}`, 1)}>Revisar en Paso 2</SecondaryButton></div>
        })}
         <div className="grid gap-2 sm:grid-cols-2"><SecondaryButton full onClick={() => setStep(2)}><ChevronLeft size={16} />Volver</SecondaryButton><div data-processing-anchor="confirm"><PrimaryButton full disabled={Boolean(massError) || (quantityWarnings.length > 0 && !(session.role === 'admin' && (draft.weightExceptionReason || '').trim().length >= 12)) || warehouseNeedsAdmin || submitState === 'sending' || submitState === 'unknown'} onClick={() => void submit()}>{submitState === 'sending' ? 'Esperando servidor…' : <><ShieldCheck size={16} />Confirmar elaboración</>}</PrimaryButton>{quantityWarnings.length > 0 && <p className="mt-2 text-xs font-extrabold text-rose-800">Corrige la cantidad comercial antes de confirmar.</p>}</div></div>
      </div>}

      {step < 3 && <div className="grid grid-cols-2 gap-2"><SecondaryButton full disabled={step === 0} onClick={() => setStep(value => Math.max(0, value - 1))}><ChevronLeft size={16} />Anterior</SecondaryButton><PrimaryButton full onClick={() => { if (validateStepBeforeAdvance(step)) setStep(value => Math.min(3, value + 1)) }}>Continuar<ChevronRight size={16} /></PrimaryButton></div>}
      <Modal isOpen={showDifferenceAssignment} onClose={() => setShowDifferenceAssignment(false)} title="Asignar diferencia física" subtitle={`Quedan ${formatGrams(massDifferenceG)} g por asignar. Elige solo lo que ocurrió realmente.`}>
        <div className="grid gap-2">
          {([['discard', 'Descarte físico real'], ['review_hold', 'Inmovilizado para revisión'], ['repack_pending', 'Pendiente de reenvasado'], ['courtesy', 'Reservado para cortesía']] as Array<[ProcessingDestinationKind, string]>).map(([kind, label]) => <button key={kind} type="button" onClick={() => assignMassDifference(kind)} className="min-h-12 rounded-xl border border-slate-200 px-3 text-left text-sm font-extrabold text-slate-800 hover:border-sky-400 hover:bg-sky-50">{label} · {formatGrams(massDifferenceG)} g</button>)}
        </div>
      </Modal>
      <p className="text-center text-[10px] font-semibold text-slate-400">Borrador local · ID estable {draft.batchId}</p>
    </div>
      )
    )}
    {tab === 'new' && walkthroughOpen && <ProcessingWalkthrough open onClose={() => setWalkthroughOpen(false)} onFormStepChange={setStep} />}

    <ChoiceModal
      isOpen={isSourceProductModalOpen}
      onClose={() => setIsSourceProductModalOpen(false)}
      title="Seleccionar producto a granel"
      subtitle="Materia prima a transformar en sachets o porcionado"
      options={sourceProductOptions}
      selectedValue={draft.sourceProductId}
      onSelect={value => setSourceProduct(value)}
      searchable
      emptyLabel="No hay productos a granel con lotes elegibles en este almacén"
    />

    <ChoiceModal
      isOpen={destinationPickerIndex !== null}
      onClose={() => setDestinationPickerIndex(null)}
      title="Seleccionar SKU de destino"
      subtitle="Producto terminado a registrar en inventario"
      options={destinationProductOptions}
      selectedValue={destinationPickerIndex !== null ? draft.destinations[destinationPickerIndex]?.productId : undefined}
      onSelect={value => {
        if (destinationPickerIndex !== null && draft.destinations[destinationPickerIndex]) {
          updateDestination(draft.destinations[destinationPickerIndex].id, { productId: value, commercialQuantity: '', lotCode: '', manufacturedOn: today, expiresOn: '' })
        }
      }}
      searchable
      emptyLabel={selectedProduct ? `No hay SKU compatibles configurados para ${selectedProduct.name}` : 'No hay SKU activos disponibles'}
    />
  </Screen>
}

function Metric({ label, value, tone = 'normal' }: { label: string; value: string; tone?: 'normal' | 'ok' | 'bad' }) {
  return <div className={`min-w-0 rounded-xl border p-3 ${tone === 'ok' ? 'border-emerald-200 bg-emerald-50' : tone === 'bad' ? 'border-rose-200 bg-rose-50' : 'border-slate-200 bg-white'}`}><p className="text-[10px] font-black uppercase text-slate-500">{label}</p><p className="mt-1 break-words text-sm font-black tabular-nums">{value}</p></div>
}

function formatGrams(value: number) {
  return new Intl.NumberFormat('es-BO', { maximumFractionDigits: 1 }).format(value)
}

function BatchDetail({ batch, products, locations }: { batch: ProcessingBatch; products: DistProduct[]; locations: Array<{ id: string; name: string }> }) {
  const sourceProduct = products.find(product => product.id === batch.sourceProductId)
  const locationName = locations.find(location => (location.id === 'central' ? 'central' : `warehouse__${location.id}`) === batch.sourceLocation)?.name || batch.sourceLocation
  return <div className="space-y-3">
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4"><Metric label="Estado" value="Confirmada" tone="ok" /><Metric label="Fecha" value={formatDateTime(batch.confirmedAt || batch.createdAt)} /><Metric label="Origen" value={`${batch.inputWeightG} g`} /><Metric label="Costo origen" value={batch.sourceCostCents == null ? 'Costo no disponible' : `Bs ${(batch.sourceCostCents / 100).toFixed(2)}`} /></div>
    <p className="text-xs text-slate-600"><b>{sourceProduct?.name || batch.sourceProductName}</b> · {locationName} · responsable {batch.responsibleName} · tipo {batch.processType}</p>
    <SectionCard title="Lotes de origen">{batch.sourceAllocations.map((allocation, index) => <div key={`${allocation.lotId}-${index}`} className="border-b border-slate-100 py-2 text-xs"><b>{allocation.lotCode || allocation.lotId}</b> · {formatKgFromGrams(allocation.measuredNetWeightG)} · {allocation.historicalCostCents == null ? 'Costo no disponible' : `Costo Bs ${(allocation.historicalCostCents / 100).toFixed(2)}`}<p className="mt-1 text-[10px] text-slate-500">La distribución de lotes es una referencia contable de la elaboración; no identifica físicamente cada paquete producido.</p></div>)}</SectionCard>
    <SectionCard title="Destinos">{batch.destinations.map(destination => <div key={destination.id} className="border-b border-slate-100 py-2 text-xs"><b>{products.find(product => product.id === destination.productId)?.name || labelKind[destination.kind]}</b> · {labelKind[destination.kind]}<br />Lote {destination.lotCode || '—'} · {destination.commercialQuantity || 0} {destination.commercialUnit || ''} · {destination.netWeightG} g · costo {destination.costCents == null ? 'no disponible' : `Bs ${(destination.costCents / 100).toFixed(2)}`}{destination.kind === 'courtesy' ? <p>Reservado para cortesía; aptitud: {destination.qualityReason || 'confirmada por Administración'}</p> : null}{destination.kind === 'discard' ? <p>Descarte real: {destination.reason} · efecto económico según costo histórico disponible.</p> : null}</div>)}</SectionCard>
    <SectionCard title="Materiales y notas">{batch.packagingMaterials.length ? batch.packagingMaterials.map(material => <p key={material.id} className="py-1 text-xs">{material.description || 'Material'} · {(material.quantityMilli / 1000).toFixed(3)} usados · {(material.damagedQuantityMilli / 1000).toFixed(3)} dañados · {material.costCents == null ? 'Costo no disponible' : `Bs ${(material.costCents / 100).toFixed(2)} informativo`}</p>) : <p className="text-xs text-slate-500">Sin materiales registrados.</p>}<p className="mt-2 text-xs"><b>Observación:</b> {batch.note || 'Sin observaciones.'}</p><p className="mt-2 break-all text-[10px] text-slate-500">ID de elaboración: {batch.id} · operación: {batch.operationId}</p></SectionCard>
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-950">Consulta el estado de liberación de cada lote. No uses este historial como un movimiento adicional al Kardex.</div>
  </div>
}
