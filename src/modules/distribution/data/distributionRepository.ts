import { normalizeProcessingReportBatch } from '../domain/processingReports'
import { MOVEMENT_TYPES_BY_FILTER, type ProductMovementFilter } from '../domain/productMovementHistory'
import { buildLotTraceability, isMovementRelatedToLot, type LotTraceabilityData } from '../domain/lotTraceability'
import { normalizeMovementDayKeyGroups } from '../state/distributionSubscriptionPolicy'
import type { PendingOperation } from './operationQueue'
import { submitOperation } from './operationQueue'
import { createLiveEvidenceCache } from './liveEvidenceCache'
import { normalizeCI } from '../domain/customerIdentity'
import { boliviaDayKey } from '../domain/closureQueue'
import type { ProvisionalCollectionSnapshot } from '../domain/provisionalCollection'
import {
  collection,
  runTransaction,
  getDocs,
  getDocsFromServer,
  getDoc,
  getDocFromServer,
  doc,
  deleteField,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  documentId,
  writeBatch,
  type DocumentData,
  type Firestore,
  type Query,
  type QueryConstraint,
  type QueryDocumentSnapshot,
  type Unsubscribe,
  type WriteBatch,
} from 'firebase/firestore'
import type { ProcessingBatch, ProcessingReservation, ConfirmProcessingBatchInput, RecordProcessingReviewInput, RepackOperationInput, ProcessingReviewRecord, ProcessingRepackRecord, ProcessingEvidenceRecord, ProcessingQualityAuthorization, RectifyProcessingCommercialUnitInput } from '../domain/processing'
import { validateRepackOperationContract } from '../domain/processing'
import { assertFirebaseWritesAllowed, getFirebaseContext } from '../../../lib/firebase'
import { getFirebaseEmulatorHost, isFirebaseEmulatorEnabled } from '../../../lib/firebaseEmulator'
import { centralBalanceId, resolveVoidedSaleReceiptSnapshot, round2, toDayKey } from '../domain/engine'
import type {
  DistBalance,
  DistWarehouse,
  DistQrVerification,
  DistClosure,
  DistCollection,
  DistCustomer,
  DistDispatch,
  DistDispatchProductOrder,
  DistInventoryProductOrder,
  DistDispatchLine,
  DistExpense,
  DistExpenseCategory,
  DistExpenseGroup,
  DistSupplier,
  DistPayable,
  DistSupplierPayment,
  ExpenseGroupId,
  ExpenseEconomicType,
  PurchaseUnit,
  DistProduct,
  DistReceivable,
  DistReceivableAdjustment,
  DistSaleCorrection,
  DistRoute,
  DistSale,
  DistSaleLine,
  DistQuote,
  DistStockMovement,
  DistLot, DistTransfer, DistClaim, DistCreditStatus, DistCreditOverride, DistAdjustmentRequest,
  PaymentKind,
  SourceLocation,
  UnitType,
  SupplierPurchaseLine,
} from '../types'
import { DEFAULT_SUPPORT_SETTINGS, type SupportSettings } from './supportMaintenance'
import { recordQrVerification, type QrSourceType } from './qrVerification'
import { connectStorageEmulator, getStorage, ref as storageRef, uploadBytes, getMetadata as getStorageMetadata } from 'firebase/storage'
import type { FirebaseApp } from 'firebase/app'

/**
 * Repositorio de distribucion movil.
 *
 * Offline: se apoya en la persistencia local ya configurada de Firestore
 * (persistentLocalCache + multi-tab) de la aplicación. No hay
 * un segundo motor offline. Las escrituras se envian en lote y NO se esperan:
 * Firestore las aplica al cache local de inmediato (los onSnapshot disparan al
 * instante) y las reenvia sola al recuperar conexion.
 *
 * Idempotencia: cada operacion lleva un operationId estable que se usa como id
 * de documento. Ademas se guarda un registro local de operaciones ya aplicadas
 * para que un reintento nunca vuelva a sumar/restar saldos.
 */

export const DIST_COLLECTIONS = {
  warehouses: 'distWarehouses',
  qrVerifications: 'distQrVerifications',
  products: 'distProducts',
  routes: 'distRoutes',
  customers: 'distCustomers',
  balances: 'distBalances',
  movements: 'distStockMovements',
  dispatches: 'distDispatches',
  sales: 'distSales',
  receivables: 'distReceivables',
  receivableAdjustments: 'distReceivableAdjustments',
  collections: 'distCollections',
  expenses: 'distExpenses',
  expenseCategories: 'distExpenseCategories',
  expenseGroups: 'distExpenseGroups',
  suppliers: 'distSuppliers',
  payables: 'distPayables',
  supplierPayments: 'distSupplierPayments',
  closures: 'distClosures',
  processingReviews: 'distProcessingReviews',
  processingRepackings: 'distProcessingRepackings',
  processingEvidence: 'distProcessingEvidence',
  processingQualityAuthorizations: 'distProcessingQualityAuthorizations',
  adjustmentRequests: 'distAdjustmentRequests',
  quotes: 'distQuotes',
  saleCorrections: 'distSaleCorrections',
} as const

const SCHEMA_VERSION = 1
let processingStorageEmulatorConnected = false

export function warehouseBalanceId(warehouseId: string, productId: string): string {
  return warehouseId === 'central' ? centralBalanceId(productId) : `warehouse__${warehouseId}__${productId}`
}

export interface ProcessingBatchPage {
  rows: ProcessingBatch[]
  cursor: QueryDocumentSnapshot<DocumentData> | null
  hasMore: boolean
}

/** Reads one known batch to open its detail directly from an Inventory report card. */
export async function loadProcessingBatch(batchId: string): Promise<ProcessingBatch | null> {
  const context = await getContext()
  const snapshot = await getDocFromServer(docRef(context, 'distProcessingBatches', batchId))
  return snapshot.exists() ? normalizeProcessingReportBatch({ ...snapshot.data(), id: snapshot.id } as ProcessingBatch) : null
}

/** Historial bajo demanda: acotado y filtrado por ubicación para cumplir Rules de almacén. */
export async function loadProcessingBatchPage(
  location: string | undefined,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = 20,
  dateRange?: { from: string; to: string } | null,
): Promise<ProcessingBatchPage> {
  const context = await getContext()
  const ref = collectionRef(context, 'distProcessingBatches')
  const constraints: QueryConstraint[] = []
  if (location) constraints.push(where('sourceLocation', '==', location))
  if (dateRange?.from && dateRange?.to) {
    const from = dateRange.from <= dateRange.to ? dateRange.from : dateRange.to
    const to = dateRange.from <= dateRange.to ? dateRange.to : dateRange.from
    constraints.push(
      where('processingDate', '>=', from),
      where('processingDate', '<=', to),
      orderBy('processingDate', 'desc'),
    )
  } else {
    constraints.push(orderBy('createdAt', 'desc'))
  }
  if (cursor) constraints.push(startAfter(cursor))
  constraints.push(limit(Math.min(50, Math.max(1, pageSize + 1))))
  const snapshot = await getDocsFromServer(query(ref, ...constraints))
  const hasMore = snapshot.docs.length > pageSize
  const docs = snapshot.docs.slice(0, pageSize)
  return {
    rows: docs.map(row => normalizeProcessingReportBatch({ ...row.data(), id: row.id } as ProcessingBatch)),
    cursor: docs.at(-1) || null,
    hasMore,
  }
}

export async function loadProcessingReservationPage(
  location: string | undefined,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = 20,
): Promise<{ rows: ProcessingReservation[]; cursor: QueryDocumentSnapshot<DocumentData> | null; hasMore: boolean }> {
  const context = await getContext()
  const ref = collectionRef(context, 'distStockReservations')
  const constraints: QueryConstraint[] = []
  if (location) constraints.push(where('location', '==', location))
  constraints.push(orderBy('createdAt', 'desc'), limit(Math.min(50, Math.max(1, pageSize + 1))))
  if (cursor) constraints.splice(constraints.length - 1, 0, startAfter(cursor))
  const snapshot = await getDocsFromServer(query(ref, ...constraints))
  const hasMore = snapshot.docs.length > pageSize
  const docs = snapshot.docs.slice(0, pageSize)
  return { rows: docs.map(row => ({ id: row.id, ...row.data() }) as ProcessingReservation), cursor: docs.at(-1) || null, hasMore }
}

/** Consulta puntual para abrir desde un lote la reserva que lo mantiene inmovilizado. */
export async function loadProcessingReservationsForLot(lotId: string): Promise<ProcessingReservation[]> {
  const context = await getContext()
  const snapshot = await getDocsFromServer(query(collectionRef(context, 'distStockReservations'), where('lotId', '==', lotId)))
  return snapshot.docs.map(row => ({ id: row.id, ...row.data() }) as ProcessingReservation)
}

export async function loadProcessingReservation(reservationId: string): Promise<ProcessingReservation | null> {
  const context = await getContext()
  const snapshot = await getDocFromServer(doc(collectionRef(context, 'distStockReservations'), reservationId))
  return snapshot.exists() ? ({ id: snapshot.id, ...snapshot.data() } as ProcessingReservation) : null
}

async function loadProcessingPage<T>(name: string, location: string | undefined, dateField: string, cursor: QueryDocumentSnapshot<DocumentData> | null, pageSize: number): Promise<{ rows: T[]; cursor: QueryDocumentSnapshot<DocumentData> | null; hasMore: boolean }> {
  const context = await getContext()
  const constraints: QueryConstraint[] = []
  if (location) constraints.push(where('location', '==', location))
  constraints.push(orderBy(dateField, 'desc'), limit(Math.min(50, Math.max(1, pageSize + 1))))
  if (cursor) constraints.splice(constraints.length - 1, 0, startAfter(cursor))
  const snapshot = await getDocsFromServer(query(collectionRef(context, name), ...constraints))
  const hasMore = snapshot.docs.length > pageSize
  const docs = snapshot.docs.slice(0, pageSize)
  return { rows: docs.map(row => ({ id: row.id, ...row.data() }) as T), cursor: docs.at(-1) || null, hasMore }
}

export function loadProcessingReviewPage(location: string | undefined, cursor: QueryDocumentSnapshot<DocumentData> | null = null, pageSize = 20) {
  return loadProcessingPage<ProcessingReviewRecord>('distProcessingReviews', location, 'reviewedAt', cursor, pageSize)
}

export function loadProcessingRepackPage(location: string | undefined, cursor: QueryDocumentSnapshot<DocumentData> | null = null, pageSize = 20) {
  return loadProcessingPage<ProcessingRepackRecord>('distProcessingRepackings', location, 'confirmedAt', cursor, pageSize)
}

export interface ProcessingReportCursor {
  phase: 'main' | 'repack'
  snapshot: QueryDocumentSnapshot<DocumentData> | null
}

/** Date-bounded pages include historical repack batches without processingDate. */
export async function loadProcessingReportPage(mode: 'batches' | 'trace' | 'reviews' | 'repackings', location: string | undefined, from: string, to: string, cursor: ProcessingReportCursor | null = null) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw new Error('Selecciona un periodo valido.')
  const batch = mode === 'batches' || mode === 'trace'
  const name = batch ? 'distProcessingBatches' : mode === 'reviews' ? 'distProcessingReviews' : 'distProcessingRepackings'
  const context = await getContext()
  const fetchPage = async (phase: ProcessingReportCursor['phase'], snapshotCursor: QueryDocumentSnapshot<DocumentData> | null) => {
    const field = phase === 'repack' ? 'dayKey' : batch ? 'processingDate' : mode === 'reviews' ? 'reviewedAt' : 'confirmedAt'
    const constraints: QueryConstraint[] = []
    if (location) constraints.push(where(batch ? 'sourceLocation' : 'location', '==', location))
    if (phase === 'repack') constraints.push(where('processType', '==', 'repackaging'))
    const start = batch ? from : new Date(`${from}T00:00:00-04:00`).toISOString()
    const end = batch ? to : new Date(`${to}T23:59:59.999-04:00`).toISOString()
    constraints.push(where(field, '>=', start), where(field, '<=', end), orderBy(field, 'desc'))
    if (snapshotCursor) constraints.push(startAfter(snapshotCursor))
    constraints.push(limit(51))
    const snapshot = await getDocsFromServer(query(collectionRef(context, name), ...constraints))
    const docs = snapshot.docs.slice(0, 50)
    return { rows: docs.map(row => { const value = { ...row.data(), id: row.id }; return batch ? normalizeProcessingReportBatch(value as unknown as ProcessingBatch) : value }), cursor: { phase, snapshot: docs.at(-1) || null } as ProcessingReportCursor, hasMore: snapshot.docs.length > 50 }
  }
  if (batch && cursor?.phase === 'repack') return fetchPage('repack', cursor.snapshot)
  const main = await fetchPage('main', cursor?.snapshot || null)
  if (!batch || main.hasMore) return main
  const repack = await fetchPage('repack', null)
  return { rows: [...main.rows, ...repack.rows], cursor: repack.cursor, hasMore: repack.hasMore }
}

/** Evidence is queried by both location and reservation so warehouse Rules can prove scope. */
export async function loadProcessingEvidenceForReservation(location: string, reservationId: string): Promise<ProcessingEvidenceRecord[]> {
  const context = await getContext()
  const snapshot = await getDocsFromServer(query(collectionRef(context, 'distProcessingEvidence'), where('location', '==', location), where('reservationId', '==', reservationId), where('status', '==', 'verified'), limit(30)))
  return snapshot.docs.map(row => ({ id: row.id, ...row.data() }) as ProcessingEvidenceRecord)
}

export async function loadMyProcessingQualityAuthorization(): Promise<ProcessingQualityAuthorization | null> {
  const context = await getContext()
  return loadProcessingQualityAuthorizationFor(context.uid)
}

export async function loadProcessingQualityAuthorizationFor(beneficiaryUid: string): Promise<ProcessingQualityAuthorization | null> {
  const context = await getContext()
  const snapshot = await getDocFromServer(docRef(context, 'distProcessingQualityAuthorizations', beneficiaryUid))
  return snapshot.exists() ? ({ id: snapshot.data().authorizationId || snapshot.id, ...snapshot.data() }) as ProcessingQualityAuthorization : null
}

export type ProcessingOperationState =
  | { status: 'missing' }
  | { status: 'queued'; createdAt?: string }
  | { status: 'confirmed'; result: unknown; batchId?: string }
  | { status: 'rejected'; error: string }

/** Lee estado desde servidor, no del cache local, antes de reintentar una respuesta desconocida. */
export async function getProcessingOperationState(operationId: string, expectedType: 'confirmProcessingBatch' | 'recordProcessingReview' | 'confirmProcessingRepack' | 'paySupplierPayable' = 'confirmProcessingBatch'): Promise<ProcessingOperationState> {
  const context = await getContext()
  const snapshot = await getDocFromServer(docRef(context, 'distOperations', operationId))
  if (snapshot.metadata.hasPendingWrites) return { status: 'queued' }
  if (!snapshot.exists()) return { status: 'missing' }
  const data = snapshot.data()
  if (data.type !== expectedType) throw new Error('El identificador corresponde a otra operación.')
  if (data.status === 'confirmed') return { status: 'confirmed', result: data.result, batchId: data.payload?.batchId }
  if (data.status === 'rejected') return { status: 'rejected', error: String(data.error || 'El servidor rechazó la operación.') }
  return { status: 'queued', ...(typeof data.createdAt === 'string' ? { createdAt: data.createdAt } : {}) }
}

/** Consulta desde el servidor antes de reintentar una confirmación de despacho con resultado incierto. */
export async function getDispatchOperationState(operationId: string): Promise<ProcessingOperationState> {
  const context = await getContext()
  const snapshot = await getDocFromServer(docRef(context, 'distOperations', operationId))
  if (snapshot.metadata.hasPendingWrites) return { status: 'queued' }
  if (!snapshot.exists()) return { status: 'missing' }
  const data = snapshot.data()
  if (data.type !== 'dispatch') throw new Error('El identificador del borrador corresponde a otra operación.')
  if (data.status === 'confirmed') return { status: 'confirmed', result: data.result }
  if (data.status === 'rejected') return { status: 'rejected', error: String(data.error || 'El servidor rechazó la operación.') }
  return { status: 'queued', ...(typeof data.createdAt === 'string' ? { createdAt: data.createdAt } : {}) }
}

/** Entrada oficial al backend; nunca modifica lotes ni balances desde el cliente. */
export async function confirmProcessingBatch(input: ConfirmProcessingBatchInput, operationId: string): Promise<unknown> {
  return submitOperation('confirmProcessingBatch', input, operationId)
}

/** Corrección administrativa transaccional que conserva el peso y costo del batch original. */
export async function rectifyProcessingCommercialUnit(input: RectifyProcessingCommercialUnitInput, operationId: string): Promise<unknown> {
  return submitOperation('rectifyProcessingCommercialUnit', input, operationId)
}

export async function releaseProcessingLot(input: { lotId: string; reason: string; authorizationReference?: string }, operationId: string): Promise<unknown> {
  return submitOperation('releaseProcessingLot', input, operationId)
}

/** Libera únicamente la cantidad restante de una reserva de cortesía; el servidor valida rol, agregado y condición comercial. */
export async function releaseProcessingReservation(input: { reservationId: string; expectedRemainingQuantity: number; reason: string; commercialQualityConfirmed: true }, operationId: string, derived = false): Promise<unknown> {
  return submitOperation(derived ? 'reclassifyProcessingCourtesyToFinished' : 'releaseProcessingReservation', input, operationId)
}

/** Registra una inspección de producto inmovilizado sin tocar inventario ni liberar la reserva. */
export async function recordProcessingReview(input: RecordProcessingReviewInput, operationId: string): Promise<unknown> {
  return submitOperation('recordProcessingReview', input, operationId)
}

/** Sube evidencia con metadatos acotados y registra su verificación por el servidor. */
export async function uploadProcessingEvidence(input: { lotId: string; reservationId: string; location: string; reviewCaseId: string; reviewRevision: number; evidenceType: 'photo' | 'measurement_record' | 'signed_quality_record'; file: File; evidenceId: string; operationId: string }): Promise<unknown> {
  const context = await getContext(true)
  const { file } = input
  if (!['image/jpeg','image/png','application/pdf'].includes(file.type) || file.size <= 0 || file.size > 15 * 1024 * 1024) throw new Error('Adjunta una foto JPG/PNG o PDF de hasta 15 MB.')
  if (!/^[A-Za-z0-9_-]{8,120}$/.test(input.evidenceId) || !/^[A-Za-z0-9_-]{8,120}$/.test(input.operationId)) throw new Error('Los identificadores de la carga no son válidos.')
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  const objectPath = `processing-evidence/sanjose/${input.location}/${input.reservationId}/${input.reviewCaseId}/${input.reviewRevision}/${context.uid}/${input.evidenceId}`
  const storage = getStorage(context.app)
  if (isFirebaseEmulatorEnabled() && !processingStorageEmulatorConnected) {
    connectStorageEmulator(storage, getFirebaseEmulatorHost(), 9199)
    processingStorageEmulatorConnected = true
  }
  const object = storageRef(storage, objectPath)
  const customMetadata = { restaurantId: 'sanjose', lotId: input.lotId, reservationId: input.reservationId,
    reviewCaseId: input.reviewCaseId, reviewRevision: String(input.reviewRevision), location: input.location,
    uploadedBy: context.uid, evidenceType: input.evidenceType, sha256, evidenceId: input.evidenceId }
  let alreadyUploaded = false
  try {
    const existing = await getStorageMetadata(object)
    alreadyUploaded = existing.customMetadata?.sha256 === sha256 && existing.customMetadata?.lotId === input.lotId
      && existing.customMetadata?.reviewCaseId === input.reviewCaseId && existing.customMetadata?.reviewRevision === String(input.reviewRevision)
  } catch { /* The object is not present yet; upload below. */ }
  if (!alreadyUploaded) await uploadBytes(object, file, { contentType: file.type, customMetadata })
  return submitOperation('recordProcessingEvidence', { lotId: input.lotId, reservationId: input.reservationId, location: input.location,
    reviewCaseId: input.reviewCaseId, reviewRevision: input.reviewRevision, evidenceType: input.evidenceType, evidenceId: input.evidenceId }, input.operationId)
}

/** Reenvasa una reserva aprobada mediante la única transacción del servidor. */
export async function confirmProcessingRepack(input: RepackOperationInput): Promise<unknown> {
  if (!input.operationId.trim()) throw new Error('El reenvasado requiere un identificador de operación estable.')
  validateRepackOperationContract(input)
  return submitOperation('confirmProcessingRepack', input, input.operationId)
}

/** Lee un informe de inspección desde servidor; el alcance por ubicación lo aplican Firestore Rules. */
export async function loadProcessingReview(reviewId: string): Promise<ProcessingReviewRecord | null> {
  const context = await getContext()
  const snapshot = await getDocFromServer(docRef(context, DIST_COLLECTIONS.processingReviews, reviewId))
  return snapshot.exists() ? ({ id: snapshot.id, ...snapshot.data() } as ProcessingReviewRecord) : null
}

/** Contrato de la fase siguiente; solo valida en cliente y no envía ni modifica existencias. */
export function validateRepackRequest(input: RepackOperationInput): void {
  validateRepackOperationContract(input)
}

export function subscribeWarehouses(onData: (rows: DistWarehouse[]) => void, onError?: (error: Error) => void) {
  return subscribeQuery<DistWarehouse>(ctx => collectionRef(ctx, DIST_COLLECTIONS.warehouses), onData, onError)
}

export function subscribeQrVerifications(routeId: string | null, onData: (rows: DistQrVerification[]) => void, onError?: (error: Error) => void) {
  return subscribeQuery<DistQrVerification>(ctx => {
    const ref = collectionRef(ctx, DIST_COLLECTIONS.qrVerifications)
    return routeId ? query(ref, where('routeId', '==', routeId)) : ref
  }, onData, onError)
}

export async function createWarehouse(name: string) {
  if (!name.trim()) throw new Error('Ingresa el nombre del almacen.')
  const ctx = await getContext(true)
  const id = newOperationId('wh')
  const batch = writeBatch(ctx.db)
  batch.set(docRef(ctx, DIST_COLLECTIONS.warehouses, id), { id, name: name.trim(), active: true, restaurantId: ctx.restaurantId })
  await batch.commit()
}

/** Transferencias administrativas conectadas: lectura y descuento atomicos. */
export async function transferWarehouseStock(from: string, to: string, line: DistDispatchLine, note: string, operationId: string) {
  await submitOperation('transfer', { from, to, line, note }, operationId)
}

export async function verifyQr(sourceType: QrSourceType, sourceId: string, reference: string, expectedRevision?: number) {
  const ctx = await getContext(true)
  return recordQrVerification(ctx.db, ctx.restaurantId, ctx.uid, sourceType, sourceId, reference, expectedRevision)
}

import { normalizeClosure } from '../domain/closurePeriod'
export { normalizeClosure }

/** La declaración no modifica stock; almacén confirma después las cantidades físicas. */
export async function declareRouteReturn(
  dispatch: DistDispatch,
  quantities: Record<string, number>,
  physicalCashDeclared?: number,
) {
  if (Object.values(quantities).some(q => !Number.isFinite(q) || q < 0)) {
    throw new Error('Las cantidades deben ser positivas o cero.')
  }
  if (physicalCashDeclared !== undefined && (!Number.isFinite(physicalCashDeclared) || physicalCashDeclared < 0)) {
    throw new Error('El efectivo físico declarado debe ser mayor o igual a cero.')
  }
  await submitOperation('closure', {
    mode: 'declaration',
    dispatchId: dispatch.id,
    declaredReturns: quantities,
    // Las declaraciones nuevas solo registran cantidades normales. El almacén
    // es el único que crea el desglose de merma recuperable en la recepción.
    declaredReturnMermas: {},
    ...(physicalCashDeclared !== undefined ? { physicalCashDeclared } : {}),
  }, `closure-declaration_${dispatch.id}`)
}
const APPLIED_OPERATIONS_KEY = 'pachax_dist_applied_operations'

export function newOperationId(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}_${random}`
}

function loadAppliedOperations(): Set<string> {
  try {
    const raw = localStorage.getItem(APPLIED_OPERATIONS_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw) as string[]
    return new Set(Array.isArray(parsed) ? parsed.slice(-500) : [])
  } catch {
    return new Set()
  }
}

const appliedOperations = loadAppliedOperations()

function markOperationApplied(operationId: string) {
  appliedOperations.add(operationId)
  try {
    localStorage.setItem(APPLIED_OPERATIONS_KEY, JSON.stringify(Array.from(appliedOperations).slice(-500)))
  } catch {
    // Sin almacenamiento local seguimos igual: el id de documento ya evita duplicar el registro.
  }
}

export function isOperationApplied(operationId: string): boolean {
  return appliedOperations.has(operationId)
}

interface RepoContext {
  app: FirebaseApp
  db: Firestore
  restaurantId: string
  uid: string
}

async function getContext(forWrite = false): Promise<RepoContext> {
  const context = await getFirebaseContext()
  if (!context) throw new Error('Firebase no esta configurado.')
  if (forWrite) assertFirebaseWritesAllowed(context.app.options.projectId)
  if (!context.auth.currentUser) throw new Error('Inicia sesion para registrar operaciones.')
  return {
    app: context.app,
    db: context.db,
    restaurantId: context.restaurantId,
    uid: context.auth.currentUser?.uid ?? '',
  }
}

function collectionRef(context: RepoContext, name: string) {
  return collection(context.db, 'restaurants', context.restaurantId, name)
}

function docRef(context: RepoContext, name: string, id: string) {
  return doc(context.db, 'restaurants', context.restaurantId, name, id)
}

// ---------------------------------------------------------------------------
// Estado de sincronizacion visible para el usuario
// ---------------------------------------------------------------------------

export interface DistSyncState {
  isOnline: boolean
  /** Operaciones de esta sesion que aun no confirmo el servidor */
  pending: number
  /**
   * Firestore reporta escrituras locales sin confirmar. Sobrevive al cierre y
   * reapertura de la app, cosa que el contador en memoria no puede hacer.
   */
  hasUnsyncedWrites: boolean
  lastError?: string | null
  lastErrorDetails?: { operationType?: string; operationId?: string; occurredAt?: string; errorCode?: string; legacy?: boolean } | null
  lastSyncedAt: string | null
}

const SYNC_ERROR_KEY = 'pachax_dist_sync_error'
function readStoredSyncError(): Pick<DistSyncState, 'lastError' | 'lastErrorDetails'> {
  try {
    const stored = localStorage.getItem(SYNC_ERROR_KEY)
    if (!stored) return { lastError: null, lastErrorDetails: null }
    try {
      const parsed = JSON.parse(stored) as { message?: unknown; operationType?: unknown; operationId?: unknown; occurredAt?: unknown; errorCode?: unknown }
      if (typeof parsed?.message === 'string') return {
        lastError: parsed.message,
        lastErrorDetails: {
          ...(typeof parsed.operationType === 'string' ? { operationType: parsed.operationType } : {}),
          ...(typeof parsed.operationId === 'string' ? { operationId: parsed.operationId } : {}),
          ...(typeof parsed.occurredAt === 'string' ? { occurredAt: parsed.occurredAt } : {}),
          ...(typeof parsed.errorCode === 'string' ? { errorCode: parsed.errorCode } : {}),
        },
      }
    } catch { /* pre-metadata errors were stored as plain text */ }
    return { lastError: stored, lastErrorDetails: { legacy: true } }
  } catch {
    return { lastError: null, lastErrorDetails: null }
  }
}

let syncState: DistSyncState = {
  isOnline: typeof navigator === 'undefined' ? true : navigator.onLine,
  pending: 0,
  hasUnsyncedWrites: false,
  ...readStoredSyncError(),
  lastSyncedAt: null,
}

/** Consultas que reportan escrituras locales pendientes de confirmar */
const queriesWithPendingWrites = new Set<string>()

function reportPendingWrites(queryKey: string, hasPendingWrites: boolean) {
  const had = queriesWithPendingWrites.size > 0
  if (hasPendingWrites) queriesWithPendingWrites.add(queryKey)
  else queriesWithPendingWrites.delete(queryKey)

  const has = queriesWithPendingWrites.size > 0
  if (had !== has) {
    syncState = { ...syncState, hasUnsyncedWrites: has }
    emitSyncState()
  }
}

const syncListeners = new Set<() => void>()

function emitSyncState() {
  syncListeners.forEach((listener) => listener())
}

export function getSyncState(): DistSyncState {
  return syncState
}

export function subscribeSyncState(listener: () => void): () => void {
  syncListeners.add(listener)
  return () => syncListeners.delete(listener)
}

if (typeof window !== 'undefined') {
  const update = (event: Event) => {
    syncState = { ...syncState, isOnline: event.type === 'online' }
    emitSyncState()
  }
  window.addEventListener('distribution-operation-error', () => { syncState = { ...syncState, ...readStoredSyncError() }; emitSyncState() })
  window.addEventListener('online', update)
  window.addEventListener('offline', update)
}

/**
 * Envia el lote sin bloquear la interfaz. Offline la promesa no se resuelve
 * hasta reconectar, pero el cache local ya refleja el cambio.
 */
function commitInBackground(batch: WriteBatch, operationId: string, label: string) {
  markOperationApplied(operationId)
  syncState = { ...syncState, pending: syncState.pending + 1 }
  emitSyncState()

  void batch
    .commit()
    .then(() => {
      syncState = {
        ...syncState,
        pending: Math.max(0, syncState.pending - 1),
        lastSyncedAt: new Date().toISOString(),
      }
      emitSyncState()
    })
    .catch((error: unknown) => {
      syncState = { ...syncState, pending: Math.max(0, syncState.pending - 1) }
      emitSyncState()
      appliedOperations.delete(operationId)
      localStorage.setItem(APPLIED_OPERATIONS_KEY, JSON.stringify([...appliedOperations]))
      const failure = error as Error & { code?: string }
      const message = `No se confirmó ${label}. Verifica el estado antes de intentar registrarla nuevamente. ${failure.message}`
      const details = { operationId, operationType: label, occurredAt: new Date().toISOString(), ...(failure.code ? { errorCode: failure.code } : {}) }
      localStorage.setItem(SYNC_ERROR_KEY, JSON.stringify({ message, ...details }))
      syncState = { ...syncState, lastError: message, lastErrorDetails: details }
      emitSyncState()
      console.error(`[distribution] fallo al sincronizar ${label} (${operationId})`, error)
    })
}

/**
 * Firestore rechaza los campos con valor undefined. Un cierre en curso tiene
 * varios datos que todavia no ocurrieron, asi que se limpian antes de escribir.
 */
function baseDocFields(context: RepoContext, createdAt: string) {
  return {
    restaurantId: context.restaurantId,
    branchId: 'main',
    createdAt,
    createdBy: context.uid,
    dayKey: toDayKey(createdAt),
    schemaVersion: SCHEMA_VERSION,
  }
}

// ---------------------------------------------------------------------------
// Suscripciones
// ---------------------------------------------------------------------------

let querySequence = 0

function subscribeQuery<T>(
  build: (context: RepoContext) => Query<DocumentData>,
  onData: (rows: T[]) => void,
  onError?: (error: Error) => void,
): () => void {
  let unsubscribe: Unsubscribe | null = null
  let cancelled = false
  let emission = 0
  let stopEvidence = () => {}
  const queryKey = `q${querySequence++}`

  void (async () => {
    try {
      const context = await getContext()
      if (cancelled) return
      let refreshEvidence = () => {}
      const evidenceCache = createLiveEvidenceCache<DistSaleCorrection>((id, next, error) =>
        onSnapshot(docRef(context, DIST_COLLECTIONS.saleCorrections, id), { includeMetadataChanges: true }, snapshot => {
          if (!snapshot.metadata.fromCache) next(snapshot.data() as DistSaleCorrection | undefined)
        }, error),
      () => refreshEvidence())
      stopEvidence = () => evidenceCache.dispose()
      unsubscribe = onSnapshot(
        build(context),
        { includeMetadataChanges: true },
        (snapshot) => {
          reportPendingWrites(queryKey, snapshot.metadata.hasPendingWrites)
          evidenceCache.retain(new Set(snapshot.docs.flatMap(entry => {
            const sale = entry.data() as DistSale
            return entry.ref.parent.id === DIST_COLLECTIONS.sales && sale.voidedAt && sale.derivedVoid
              && !sale.derivedVoid.cashReceiptSnapshot && sale.derivedVoid.correctionId ? [sale.derivedVoid.correctionId] : []
          })))
          refreshEvidence = () => {
            const version = ++emission
            void Promise.all(snapshot.docs.map(async entry => {
              const row = { id: entry.id, ...entry.data() }
              if (entry.ref.parent.id !== DIST_COLLECTIONS.sales) return row as T
              const sale = row as unknown as DistSale
              if (!sale.voidedAt || !sale.derivedVoid) return row as T
              const correctionId = sale.derivedVoid.correctionId
              const evidence = correctionId && !sale.derivedVoid.cashReceiptSnapshot
                ? await evidenceCache.get(correctionId)
                : undefined
              const receipt = resolveVoidedSaleReceiptSnapshot(sale, evidence)
              return { ...row, derivedVoid: { ...sale.derivedVoid, cashReceiptSnapshot: receipt } } as T
            })).then(rows => { if (!cancelled && version === emission) onData(rows) })
              .catch(error => { if (!cancelled && version === emission) onError?.(error as Error) })
          }
          refreshEvidence()
        },
        (error) => {
          console.error('[distribution] error de suscripcion', error)
          onError?.(error)
        },
      )
    } catch (error) {
      onError?.(error as Error)
    }
  })()

  return () => {
    cancelled = true
    stopEvidence()
    reportPendingWrites(queryKey, false)
    if (unsubscribe) unsubscribe()
  }
}

export function subscribeProducts(onData: (rows: DistProduct[]) => void, onError?: (error: Error) => void) {
  return subscribeQuery<DistProduct>((context) => collectionRef(context, DIST_COLLECTIONS.products), rows => onData(rows.filter(product => !product.deleted)), onError)
}

/** Shared dispatch-only ordering; employees can read it, writes go through the server operation. */
export function subscribeDispatchProductOrder(
  onData: (order: DistDispatchProductOrder | null) => void,
  onError?: (error: Error) => void,
  onServerSnapshot?: () => void,
) {
  let cancelled = false
  let unsubscribe: Unsubscribe | undefined
  void getContext().then(context => {
    if (cancelled) return
    unsubscribe = onSnapshot(
      docRef(context, 'distSettings', 'dispatchProductOrder'),
      { includeMetadataChanges: true },
      snapshot => {
        onData(snapshot.exists() ? snapshot.data() as DistDispatchProductOrder : null)
        if (!snapshot.metadata.fromCache) onServerSnapshot?.()
      },
      error => onError?.(error),
    )
  }).catch(error => { if (!cancelled) onError?.(error as Error) })
  return () => {
    cancelled = true
    unsubscribe?.()
  }
}

export function saveDispatchProductOrder(productIds: string[], expectedRevision: number) {
  return submitOperation<{ revision: number; enabled: boolean }>(
    'saveDispatchProductOrder',
    { productIds, expectedRevision },
    newOperationId('dispatch-product-order'),
  )
}

export function resetDispatchProductOrder(expectedRevision: number) {
  return submitOperation<{ revision: number; enabled: boolean }>(
    'saveDispatchProductOrder',
    { reset: true, expectedRevision },
    newOperationId('dispatch-product-order'),
  )
}

/** Shared inventory-only ordering; employees can read it, writes go through the server operation. */
export function subscribeInventoryProductOrder(
  onData: (order: DistInventoryProductOrder | null) => void,
  onError?: (error: Error) => void,
  onServerSnapshot?: () => void,
) {
  let cancelled = false
  let unsubscribe: Unsubscribe | undefined
  void getContext().then(context => {
    if (cancelled) return
    unsubscribe = onSnapshot(
      docRef(context, 'distSettings', 'inventoryProductOrder'),
      { includeMetadataChanges: true },
      snapshot => {
        onData(snapshot.exists() ? snapshot.data() as DistInventoryProductOrder : null)
        if (!snapshot.metadata.fromCache) onServerSnapshot?.()
      },
      error => onError?.(error),
    )
  }).catch(error => { if (!cancelled) onError?.(error as Error) })
  return () => {
    cancelled = true
    unsubscribe?.()
  }
}

export function saveInventoryProductOrder(productIds: string[], expectedRevision: number) {
  return submitOperation<{ revision: number; enabled: boolean }>(
    'saveInventoryProductOrder',
    { productIds, expectedRevision },
    newOperationId('inventory-product-order'),
  )
}

export function resetInventoryProductOrder(expectedRevision: number) {
  return submitOperation<{ revision: number; enabled: boolean }>(
    'saveInventoryProductOrder',
    { reset: true, expectedRevision },
    newOperationId('inventory-product-order'),
  )
}

export function subscribeRoutes(onData: (rows: DistRoute[]) => void, onError?: (error: Error) => void) {
  return subscribeQuery<DistRoute>((context) => collectionRef(context, DIST_COLLECTIONS.routes), onData, onError)
}

export function subscribeCustomers(onData: (rows: DistCustomer[]) => void, onError?: (error: Error) => void) {
  return subscribeQuery<DistCustomer>((context) => collectionRef(context, DIST_COLLECTIONS.customers), onData, onError)
}

export function subscribeBalances(onData: (rows: DistBalance[]) => void, onError?: (error: Error) => void) {
  return subscribeQuery<DistBalance>((context) => collectionRef(context, DIST_COLLECTIONS.balances), onData, onError)
}

/** Despachos abiertos. Con routeId se limita a la ruta del distribuidor. */
export function subscribeOpenDispatches(
  routeId: string | null,
  onData: (rows: DistDispatch[]) => void,
  onError?: (error: Error) => void,
  distributorUid?: string,
) {
  return subscribeQuery<DistDispatch>(
    (context) => {
      const base = collectionRef(context, DIST_COLLECTIONS.dispatches)
      if (distributorUid) {
        return query(base, where('distributorUid', '==', distributorUid), where('status', '==', 'open'))
      }
      return routeId
        ? query(base, where('status', '==', 'open'), where('routeId', '==', routeId))
        : query(base, where('status', '==', 'open'))
    },
    rows => onData(rows.filter(row => row.status === 'open')),
    onError,
  )
}

/** Despachos cerrados. Con routeId se limita a la ruta del distribuidor. */
export function subscribeClosedDispatches(
  routeId: string | null,
  onData: (rows: DistDispatch[]) => void,
  onError?: (error: Error) => void,
  distributorUid?: string,
) {
  return subscribeQuery<DistDispatch>(
    (context) => {
      const base = collectionRef(context, DIST_COLLECTIONS.dispatches)
      if (distributorUid) return query(base, where('distributorUid', '==', distributorUid))
      return routeId
        ? query(base, where('status', '==', 'closed'), where('routeId', '==', routeId))
        : query(base, where('status', '==', 'closed'))
    },
    rows => onData(
      rows
        .filter(row => row.status === 'closed')
        .sort((a, b) => (b.closedAt || b.createdAt).localeCompare(a.closedAt || a.createdAt))
    ),
    onError,
  )
}

/** Closed dispatches are needed to resolve legacy sales consistently with the server during reconciliation. */
export function subscribeClosedDispatchesForRoute(
  routeId: string,
  onData: (rows: DistDispatch[]) => void,
  onError?: (error: Error) => void,
  distributorUid?: string,
) {
  return subscribeQuery<DistDispatch>(
    context => {
      const base = collectionRef(context, DIST_COLLECTIONS.dispatches)
      return distributorUid
        ? query(base, where('distributorUid', '==', distributorUid))
        : query(base, where('routeId', '==', routeId), where('status', '==', 'closed'))
    },
    rows => onData(rows.filter(row => row.status === 'closed' && row.routeId === routeId)),
    onError,
  )
}

function subscribeDayScoped<T>(
  collectionName: string,
  dayKeys: string[],
  routeId: string | null,
  onData: (rows: T[]) => void,
  onError?: (error: Error) => void,
  owner?: { field: string; uid: string },
) {
  return subscribeQuery<T>(
    (context) => {
      const base = collectionRef(context, collectionName)
      const filters = []
      if (dayKeys.length === 1) filters.push(where('dayKey', '==', dayKeys[0]))
      else {
        const sorted = [...dayKeys].sort()
        filters.push(where('dayKey', '>=', sorted[0]), where('dayKey', '<=', sorted[sorted.length - 1]))
      }
      if (owner) filters.push(where(owner.field, '==', owner.uid))
      else if (routeId) filters.push(where('routeId', '==', routeId))
      return query(base, ...filters)
    },
    onData,
    onError,
  )
}

export function subscribeSales(
  dayKeys: string[],
  routeId: string | null,
  onData: (rows: DistSale[]) => void,
  onError?: (error: Error) => void,
  distributorUid?: string,
) {
  return subscribeDayScoped<DistSale>(
    DIST_COLLECTIONS.sales,
    dayKeys,
    routeId,
    rows =>
      onData(
        rows.map(row => {
          if (row.effectiveSnapshot) {
            return {
              ...row,
              ...row.effectiveSnapshot,
              originalSnapshot: {
                lines: row.lines,
                total: row.total,
                paymentKind: row.paymentKind,
                cashAmount: row.cashAmount,
                qrAmount: row.qrAmount,
                creditAmount: row.creditAmount,
              },
            }
          }
          return row
        }),
      ),
    onError,
    distributorUid ? { field: 'sellerUid', uid: distributorUid } : undefined,
  )
}

/**
 * Cierre consulta el mismo alcance histórico que el servidor: ventas por ruta
 * más ventas enlazadas directamente al despacho. No filtra por dayKey, porque
 * documentos antiguos pueden carecer de ese campo o conservar uno incorrecto;
 * su atribución temporal se valida después con createdAt e intervalos del
 * despacho. Para distribuidores se usa su índice de seguridad por sellerUid.
 */
export function subscribeDispatchSettlementSales(
  routeId: string,
  dispatchId: string,
  onData: (rows: DistSale[]) => void,
  onError?: (error: Error) => void,
  distributorUid?: string,
) {
  if (distributorUid) return subscribeQuery<DistSale>(
    context => query(collectionRef(context, DIST_COLLECTIONS.sales), where('sellerUid', '==', distributorUid)),
    onData,
    onError,
  )

  let routeRows: DistSale[] | null = null
  let dispatchRows: DistSale[] | null = null
  const emit = () => {
    if (!routeRows || !dispatchRows) return
    onData([...new Map([...routeRows, ...dispatchRows].map(row => [row.id, row])).values()])
  }
  const stopRoute = subscribeQuery<DistSale>(
    context => query(collectionRef(context, DIST_COLLECTIONS.sales), where('routeId', '==', routeId)),
    rows => { routeRows = rows; emit() }, onError,
  )
  const stopDispatch = subscribeQuery<DistSale>(
    context => query(collectionRef(context, DIST_COLLECTIONS.sales), where('dispatchId', '==', dispatchId)),
    rows => { dispatchRows = rows; emit() }, onError,
  )
  return () => { stopRoute(); stopDispatch() }
}

export function subscribeQuotes(isAdmin: boolean, onData: (rows: DistQuote[]) => void, onError?: (error: Error) => void) {
  return subscribeQuery<DistQuote>(context => {
    const ref = collectionRef(context, DIST_COLLECTIONS.quotes)
    return isAdmin ? ref : query(ref, where('sellerUid', '==', context.uid))
  }, onData, onError)
}

export async function createQuote(payload: Record<string, unknown>) {
  const id = newOperationId('quote')
  return submitOperation<DistQuote>('quoteCreate', payload, id)
}

export async function updateQuote(quoteId: string, payload: Record<string, unknown>) {
  return submitOperation<DistQuote>('quoteUpdate', { quoteId, ...payload }, newOperationId('quote-edit'))
}

export async function deleteQuote(quoteId: string) {
  return submitOperation<DistQuote>('quoteDelete', { quoteId }, newOperationId('quote-delete'))
}

export async function correctSale(input: { undeliveredRemoval?: boolean; expectedRevision?: number; physicalCustodyConfirmed?: boolean; saleId: string; reason: string; lines: DistSaleLine[]; paymentKind: PaymentKind; cashAmount: number; qrAmount: number; creditAmount: number }): Promise<void> {
  await submitOperation('editSale', input, newOperationId('sale-correction'))
}

export async function voidSale(input: { saleId: string; reason: string; voidScenario?: 'recorded_in_error_never_delivered' | 'delivered_then_returned'; physicalCustodyConfirmed?: boolean; custodyLocation?: string; physicalCustodyNote?: string; cashAction?: NonNullable<DistSale['derivedVoid']>['cashAction']; confirmedCashAmount?: number; cashRefundAmount?: number; qrRefundAmount?: number; qrRefundConfirmed?: boolean; qrRefundReference?: string }): Promise<void> {
  await submitOperation('voidSale', input, newOperationId('sale-void'))
}

export function subscribeCollections(
  dayKeys: string[],
  routeId: string | null,
  onData: (rows: DistCollection[]) => void,
  onError?: (error: Error) => void,
  distributorUid?: string,
) {
  return subscribeDayScoped<DistCollection>(DIST_COLLECTIONS.collections, dayKeys, routeId, onData, onError, distributorUid ? { field: 'collectedByUid', uid: distributorUid } : undefined)
}

export function subscribeExpenses(
  dayKeys: string[],
  routeId: string | null,
  onData: (rows: DistExpense[]) => void,
  onError?: (error: Error) => void,
  distributorUid?: string,
) {
  return subscribeDayScoped<DistExpense>(DIST_COLLECTIONS.expenses, dayKeys, routeId, onData, onError, distributorUid ? { field: 'registeredByUid', uid: distributorUid } : undefined)
}

export function subscribeExpenseCategories(onData: (rows: DistExpenseCategory[]) => void, onError?: (error: Error) => void) {
  return subscribeQuery<DistExpenseCategory>(ctx => collectionRef(ctx, DIST_COLLECTIONS.expenseCategories), onData, onError)
}

export function subscribeExpenseGroups(onData: (rows: DistExpenseGroup[]) => void, onError?: (error: Error) => void) {
  return subscribeQuery<DistExpenseGroup>(ctx => collectionRef(ctx, DIST_COLLECTIONS.expenseGroups), onData, onError)
}

export function subscribeExpenseSuppliers(onData: (rows: DistSupplier[]) => void, onError?: (error: Error) => void) {
  return subscribeQuery<DistSupplier>(ctx => collectionRef(ctx, DIST_COLLECTIONS.suppliers), onData, onError)
}

export function subscribeExpensePayables(onData: (rows: DistPayable[]) => void, onError?: (error: Error) => void) {
  return subscribeQuery<DistPayable>(ctx => collectionRef(ctx, DIST_COLLECTIONS.payables), onData, onError)
}

export function subscribeSupplierPayments(onData: (rows: DistSupplierPayment[]) => void, onError?: (error: Error) => void) {
  return subscribeQuery<DistSupplierPayment>(ctx => collectionRef(ctx, DIST_COLLECTIONS.supplierPayments), onData, onError)
}

async function loadAllDayKeyPages<T>(collectionName: string, fromDay?: string, toDay?: string): Promise<T[]> {
  const context = await getContext()
  const pageSize = 200
  const rows: T[] = []
  let cursor: QueryDocumentSnapshot<DocumentData> | undefined
  while (true) {
    const constraints: QueryConstraint[] = []
    if (fromDay) constraints.push(where('dayKey', '>=', fromDay))
    if (toDay) constraints.push(where('dayKey', '<=', toDay))
    constraints.push(orderBy('dayKey', 'desc'), limit(pageSize))
    if (cursor) constraints.push(startAfter(cursor))
    const snapshot = await getDocsFromServer(query(collectionRef(context, collectionName), ...constraints))
    rows.push(...snapshot.docs.map((row) => ({ ...row.data(), id: row.id }) as T))
    if (snapshot.size < pageSize) break
    cursor = snapshot.docs[snapshot.docs.length - 1]
  }
  return rows
}

async function loadAllCreatedAtPages<T>(collectionName: string, fromDay?: string, toDay?: string): Promise<T[]> {
  const context = await getContext()
  const pageSize = 200
  const rows: T[] = []
  let cursor: QueryDocumentSnapshot<DocumentData> | undefined
  const localMidnightUtc = (day: string) => new Date(`${day}T00:00:00-04:00`).toISOString()
  const nextDay = (day: string) => {
    const value = new Date(`${day}T12:00:00.000Z`)
    value.setUTCDate(value.getUTCDate() + 1)
    return value.toISOString().slice(0, 10)
  }
  while (true) {
    const constraints: QueryConstraint[] = []
    if (fromDay) constraints.push(where('createdAt', '>=', localMidnightUtc(fromDay)))
    if (toDay) constraints.push(where('createdAt', '<', localMidnightUtc(nextDay(toDay))))
    constraints.push(orderBy('createdAt', 'asc'), orderBy(documentId(), 'asc'), limit(pageSize))
    if (cursor) constraints.push(startAfter(cursor))
    const snapshot = await getDocsFromServer(query(collectionRef(context, collectionName), ...constraints))
    rows.push(...snapshot.docs.map((row) => ({ ...row.data(), id: row.id }) as T))
    if (snapshot.size < pageSize) break
    cursor = snapshot.docs[snapshot.docs.length - 1]
  }
  return rows
}

async function loadAllDocumentIdPages<T>(collectionName: string): Promise<T[]> {
  const context = await getContext()
  const pageSize = 200
  const rows: T[] = []
  let cursor: QueryDocumentSnapshot<DocumentData> | undefined
  while (true) {
    const constraints: QueryConstraint[] = [orderBy(documentId(), 'asc'), limit(pageSize)]
    if (cursor) constraints.push(startAfter(cursor))
    const snapshot = await getDocsFromServer(query(collectionRef(context, collectionName), ...constraints))
    rows.push(...snapshot.docs.map((row) => ({ ...row.data(), id: row.id }) as T))
    if (snapshot.size < pageSize) break
    cursor = snapshot.docs[snapshot.docs.length - 1]
  }
  return rows
}

export async function loadAllExpenseReportRows(fromDay?: string, toDay?: string): Promise<DistExpense[]> {
  const boliviaDayKeyFromCreatedAt = (createdAt: unknown) => {
    const date = createdAt instanceof Date ? createdAt : new Date(createdAt as string | number)
    if (Number.isNaN(date.getTime())) return 'Fecha no disponible'
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date)
    const part = (type: string) => parts.find(item => item.type === type)?.value || ''
    return `${part('year')}-${part('month')}-${part('day')}`
  }
  if (!fromDay && !toDay) {
    const allRows = await loadAllDocumentIdPages<DistExpense>(DIST_COLLECTIONS.expenses)
    return allRows.map((row) => ({
      ...row,
      dayKey: row.dayKey || (row.createdAt ? boliviaDayKeyFromCreatedAt(row.createdAt) : 'Fecha no disponible'),
    }))
  }
  const [keyedRows, createdAtRows] = await Promise.all([
    loadAllDayKeyPages<DistExpense>(DIST_COLLECTIONS.expenses, fromDay, toDay),
    loadAllCreatedAtPages<DistExpense>(DIST_COLLECTIONS.expenses, fromDay, toDay),
  ])
  const uniqueRows = new Map([...keyedRows, ...createdAtRows.filter((row) => !row.dayKey)].map((row) => [row.id, row]))
  return [...uniqueRows.values()].map((row) => ({
    ...row,
    ...(row.dayKey ? {} : { dayKey: row.createdAt ? boliviaDayKeyFromCreatedAt(row.createdAt) : 'Fecha no disponible' }),
  }))
}

export async function loadAllSupplierPayables(fromDay?: string, toDay?: string): Promise<DistPayable[]> {
  return loadAllDayKeyPages<DistPayable>(DIST_COLLECTIONS.payables, fromDay, toDay)
}

export async function loadAllSupplierPayments(fromDay?: string, toDay?: string): Promise<DistSupplierPayment[]> {
  return loadAllDayKeyPages<DistSupplierPayment>(DIST_COLLECTIONS.supplierPayments, fromDay, toDay)
}

/** Cartera global. Todos los roles con acceso a creditos ven la misma deuda. */
export function subscribeReceivables(
  routeId: string | null,
  onData: (rows: DistReceivable[]) => void,
  onError?: (error: Error) => void,
  distributorUid?: string,
) {
  return subscribeQuery<DistReceivable>(
    (context) => {
      const base = collectionRef(context, DIST_COLLECTIONS.receivables)
      if (distributorUid) return query(base, where('distributorUid', '==', distributorUid))
      return routeId ? query(base, where('routeId', '==', routeId)) : base
    },
    onData,
    onError,
  )
}

/**
 * Carga, solo para exportación, el estado completo y confirmado de un cliente.
 * La consulta se hace al servidor para no presentar una cartera parcial desde
 * caché/offline; los distribuidores quedan limitados a sus propios créditos y
 * cobros. Las reglas Firestore siguen siendo la autoridad final.
 */
export async function loadCustomerCreditStatementData(customerId: string, distributorUid?: string): Promise<{
  receivables: DistReceivable[]
  collections: DistCollection[]
  sales: DistSale[]
}> {
  const context = await getContext()
  const receivablesRef = collectionRef(context, DIST_COLLECTIONS.receivables)
  const collectionsRef = collectionRef(context, DIST_COLLECTIONS.collections)
  const receivableQuery = distributorUid
    ? query(receivablesRef, where('distributorUid', '==', distributorUid))
    : query(receivablesRef, where('customerId', '==', customerId))
  const collectionQuery = distributorUid
    ? query(collectionsRef, where('collectedByUid', '==', distributorUid))
    : query(collectionsRef, where('customerId', '==', customerId))

  const [receivablesSnapshot, collectionsSnapshot] = await Promise.all([
    getDocsFromServer(receivableQuery),
    getDocsFromServer(collectionQuery),
  ])
  const receivables = receivablesSnapshot.docs
    .map((entry) => ({ id: entry.id, ...entry.data() }) as DistReceivable)
    .filter((row) => row.customerId === customerId && (!distributorUid || row.distributorUid === distributorUid))
  const collections = collectionsSnapshot.docs
    .map((entry) => ({ id: entry.id, ...entry.data() }) as DistCollection)
    .filter((row) => row.customerId === customerId && (!distributorUid || row.collectedByUid === distributorUid))
    .filter((row) => !row.pendingConfirmation)

  const linkedSaleIds = [...new Set(receivables
    .filter((row) => !row.saleLines?.length && row.saleId)
    .map((row) => row.saleId!))]
  const sales = (await Promise.all(linkedSaleIds.map(async (saleId) => {
    try {
      const snapshot = await getDocFromServer(docRef(context, 'distSales', saleId))
      if (!snapshot.exists()) return null
      const sale = { id: snapshot.id, ...snapshot.data() } as DistSale
      if (distributorUid && sale.sellerUid !== distributorUid) return null
      return sale
    } catch (error) {
      const code = (error as { code?: string }).code
      if (code === 'permission-denied' || code === 'firestore/permission-denied') return null
      throw error
    }
  }))).filter((sale): sale is DistSale => sale !== null)

  return { receivables, collections, sales }
}

/**
 * Recupera por ID de cliente todo el historial disponible desde Firestore,
 * página por página. No depende de los días que mantiene el store en vivo y
 * no descarga ventas de otros clientes. Una consulta incompleta falla completa.
 */
export async function loadCustomerFullHistory(customer: Pick<DistCustomer, 'id' | 'name'>): Promise<{
  sales: DistSale[]
  saleCorrections: DistSaleCorrection[]
  receivables: DistReceivable[]
  collections: DistCollection[]
  receivableAdjustments: DistReceivableAdjustment[]
  unlinkedNameMatches: Array<{ id: string; createdAt: string; customerName?: string; routeName?: string; sellerName?: string; total?: number }>
}> {
  const context = await getContext()
  const pageSize = 200
  const readAll = async <T,>(collectionName: string, field: string, value: string | string[]): Promise<T[]> => {
    const result: T[] = []
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null
    while (true) {
      const constraints: QueryConstraint[] = [where(field, Array.isArray(value) ? 'in' : '==', value), orderBy(documentId(), 'asc')]
      if (cursor) constraints.push(startAfter(cursor))
      constraints.push(limit(pageSize))
      const snapshot = await getDocsFromServer(query(collectionRef(context, collectionName), ...constraints))
      result.push(...snapshot.docs.map(entry => ({ id: entry.id, ...entry.data() }) as T))
      if (snapshot.docs.length < pageSize) break
      cursor = snapshot.docs[snapshot.docs.length - 1]
    }
    return result
  }
  const [sales, receivables, collections, receivableAdjustments] = await Promise.all([
    readAll<DistSale>(DIST_COLLECTIONS.sales, 'customerId', customer.id),
    readAll<DistReceivable>(DIST_COLLECTIONS.receivables, 'customerId', customer.id),
    readAll<DistCollection>(DIST_COLLECTIONS.collections, 'customerId', customer.id),
    readAll<DistReceivableAdjustment>(DIST_COLLECTIONS.receivableAdjustments, 'customerId', customer.id),
  ])
  const linkedSaleIds = new Set(sales.map(sale => sale.id))
  // Legacy records may keep an earlier spelling of the same customer's name.
  // Search name snapshots from this customer's linked debt/payment docs only
  // to surface candidates; they are never silently assigned to the customer.
  const nameAliases = [...new Set([customer.name, ...receivables.map(row => row.customerName), ...collections.map(row => row.customerName)].map(name => name?.trim()).filter((name): name is string => Boolean(name)))]
  const nameChunks: string[][] = []
  for (let index = 0; index < nameAliases.length; index += 30) nameChunks.push(nameAliases.slice(index, index + 30))
  const nameMatchPages = await Promise.all(nameChunks.map(names => readAll<{ id: string; createdAt: string; customerId?: string; customerName?: string; routeName?: string; sellerName?: string; total?: number }>(DIST_COLLECTIONS.sales, 'customerName', names)))
  const nameMatches = [...new Map(nameMatchPages.flat().filter(sale => !sale.customerId && !linkedSaleIds.has(sale.id)).map(sale => [sale.id, sale])).values()]
  const saleIdList = [...linkedSaleIds]
  const correctionChunks: string[][] = []
  for (let index = 0; index < saleIdList.length; index += 30) correctionChunks.push(saleIdList.slice(index, index + 30))
  const correctionsBySale = await Promise.all(correctionChunks.map(ids => readAll<DistSaleCorrection>(DIST_COLLECTIONS.saleCorrections, 'saleId', ids)))
  const saleCorrections = correctionsBySale.flat().sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  return { sales, saleCorrections, receivables, collections, receivableAdjustments, unlinkedNameMatches: nameMatches }
}

export interface ProductMovementCursor {
  dayKey?: string
  createdAt: string
  id: string
}

export interface LoadProductMovementOptions {
  filter?: ProductMovementFilter
  dateRange?: { startDay: string; endDay: string } | null
  pageSize?: number
}

/** Consulta del servidor paginada para el Kardex, independiente del rango que mantiene el store en vivo. */
export async function loadProductMovementPage(
  productId: string,
  cursor: ProductMovementCursor | null,
  options: number | LoadProductMovementOptions = 100,
): Promise<{
  movements: DistStockMovement[]
  nextCursor: ProductMovementCursor | null
  hasMore: boolean
}> {
  const pageSize = typeof options === 'number' ? options : (options.pageSize ?? 100)
  const filter = typeof options === 'object' ? options.filter : undefined
  const dateRange = typeof options === 'object' ? options.dateRange : undefined

  const context = await getContext()
  const constraints: QueryConstraint[] = [where('productId', '==', productId)]

  if (filter && filter !== 'all') {
    const types = MOVEMENT_TYPES_BY_FILTER[filter]
    if (types?.length === 1) {
      constraints.push(where('type', '==', types[0]))
    } else if (types && types.length > 1) {
      constraints.push(where('type', 'in', types))
    }
  }

  const hasDateRange = Boolean(dateRange?.startDay && dateRange?.endDay)
  if (hasDateRange) {
    constraints.push(
      where('dayKey', '>=', dateRange!.startDay),
      where('dayKey', '<=', dateRange!.endDay),
      orderBy('dayKey', 'desc'),
      orderBy('createdAt', 'desc'),
      orderBy(documentId(), 'desc'),
    )
    if (cursor) {
      constraints.push(startAfter(cursor.dayKey || '', cursor.createdAt, cursor.id))
    }
  } else {
    constraints.push(
      orderBy('createdAt', 'desc'),
      orderBy(documentId(), 'desc'),
    )
    if (cursor) {
      constraints.push(startAfter(cursor.createdAt, cursor.id))
    }
  }

  constraints.push(limit(pageSize + 1))
  const snapshot = await getDocsFromServer(query(collectionRef(context, DIST_COLLECTIONS.movements), ...constraints))
  const pageDocs = snapshot.docs.slice(0, pageSize)
  const last = pageDocs.at(-1)
  return {
    movements: pageDocs.map((entry) => ({ id: entry.id, ...entry.data() }) as DistStockMovement),
    nextCursor: last
      ? {
          dayKey: String(last.data().dayKey || ''),
          createdAt: String(last.data().createdAt || ''),
          id: last.id,
        }
      : cursor,
    hasMore: snapshot.docs.length > pageSize,
  }
}

/** Saldo físico guardado en Firestore (no una proyección optimista del store). */
export async function loadProductLocationBalance(productId: string, selectedLocation: string): Promise<number | null> {
  const context = await getContext()
  if (selectedLocation === 'all') return null
  const ref = docRef(context, DIST_COLLECTIONS.balances, `${selectedLocation}__${productId}`)
  const snapshot = await getDocFromServer(ref)
  if (!snapshot.exists()) return 0
  const quantity = Number(snapshot.data().quantity)
  return Number.isFinite(quantity) ? quantity : null
}

/** Historial inmutable de ajustes de cartera: solo Administración lo consulta. */
export function subscribeReceivableAdjustments(
  onData: (rows: DistReceivableAdjustment[]) => void,
  onError?: (error: Error) => void,
) {
  return subscribeQuery<DistReceivableAdjustment>(
    (context) => collectionRef(context, DIST_COLLECTIONS.receivableAdjustments),
    (rows) => onData(rows.sort((a, b) => b.effectiveAt.localeCompare(a.effectiveAt))),
    onError,
  )
}

export function subscribeClosures(
  dayKeys: string[],
  routeId: string | null,
  onData: (rows: DistClosure[]) => void,
  onError?: (error: Error) => void,
  distributorUid?: string,
) {
  // Se conserva el historial completo porque Cierre y el panel de diferencias
  // pendientes lo necesitan. Dashboard aplica el rango elegido al resumen.
  void dayKeys
  return subscribeQuery<DistClosure>(
    ctx => distributorUid
      ? query(collectionRef(ctx, DIST_COLLECTIONS.closures), where('distributorUid', '==', distributorUid))
      : routeId ? query(collectionRef(ctx, DIST_COLLECTIONS.closures), where('routeId', '==', routeId)) : collectionRef(ctx, DIST_COLLECTIONS.closures),
    // Normaliza completamente cada cierre (sea parcial o histórico) para evitar
    // campos incompletos y excepciones de renderizado en el cliente.
    rows => onData(rows.map(row => normalizeClosure(row as Partial<DistClosure> & { id: string }))),
    onError,
  )
}

// ---------------------------------------------------------------------------
// Catalogo, rutas y clientes
// ---------------------------------------------------------------------------

export async function saveProduct(product: Omit<DistProduct, 'restaurantId' | 'createdAt'> & { createdAt?: string }) {
  const context = await getContext(true)
  const batch = writeBatch(context.db)
  const now = new Date().toISOString()
  batch.set(
    docRef(context, DIST_COLLECTIONS.products, product.id),
    {
      ...product,
      approximateWeightKg: product.approximateWeightKg === undefined ? deleteField() : product.approximateWeightKg,
      documentedPackageWeightKg: product.documentedPackageWeightKg === undefined ? deleteField() : product.documentedPackageWeightKg,
      processingConfig: product.processingConfig === undefined ? deleteField() : product.processingConfig,
      referencePrice: round2(product.referencePrice),
      restaurantId: context.restaurantId,
      createdAt: product.createdAt ?? now,
      updatedAt: now,
    },
    { merge: true },
  )
  commitInBackground(batch, `product_${product.id}_${now}`, 'producto')
}

export async function changeProductUnit(productId: string, unitType: UnitType): Promise<void> {
  await submitOperation('changeProductUnit', { productId, unitType }, newOperationId('product-unit'))
}

export async function openWarehouseShift(warehouseId: string, responsibleName: string): Promise<void> {
  await submitOperation('warehouseShift', { warehouseId, responsibleName }, newOperationId('warehouse-shift'))
}

export async function saveRoute(route: Omit<DistRoute, 'restaurantId' | 'createdAt'> & { createdAt?: string }) {
  const context = await getContext(true)
  const batch = writeBatch(context.db)
  batch.set(
    docRef(context, DIST_COLLECTIONS.routes, route.id),
    { ...route, restaurantId: context.restaurantId, createdAt: route.createdAt ?? new Date().toISOString() },
    { merge: true },
  )
  commitInBackground(batch, `route_${route.id}`, 'ruta')
}

export interface CustomerInput {
  photoDataUrl?: string
  addressReference?: string
  id?: string
  name: string
  customerCode?: string
  identityNumber?: string
  phone?: string
  address?: string
  routeId?: string
  notes?: string
  active?: boolean
}

export async function saveCustomer(input: CustomerInput): Promise<DistCustomer> {
  const context = await getContext(true)
  const now = new Date().toISOString()
  const id = input.id || newOperationId('cust')

  if (!input.name.trim()) throw new Error('El nombre es obligatorio.')
  const identityNumber = normalizeCI(input.identityNumber || '')
  if (!identityNumber) throw new Error('El CI del cliente es obligatorio.')
  if (input.photoDataUrl && (!input.photoDataUrl.startsWith('data:image/jpeg;base64,') || input.photoDataUrl.length > 130000)) throw new Error('La fotografía supera el tamaño permitido.')
  const duplicates = await getDocs(query(collectionRef(context, DIST_COLLECTIONS.customers), where('identityNumber', '==', identityNumber)))
  if (duplicates.docs.some(customer => customer.id !== id)) throw new Error('Ya existe un cliente con este CI. Busca su registro para evitar duplicarlo.')
  const customer: DistCustomer = {
    id,
    name: input.name.trim(),
    customerCode: identityNumber,
    identityNumber,
    photoDataUrl: input.photoDataUrl || '',
    addressReference: input.addressReference?.trim() || '',
    phone: input.phone?.trim() || '',
    address: input.address?.trim() || '',
    routeId: input.routeId || '',
    notes: input.notes?.trim() || '',
    active: input.active ?? true,
    restaurantId: context.restaurantId,
    createdAt: now,
    createdBy: context.uid,
    updatedAt: now,
  }

  await runTransaction(context.db, async tx => {
    const ref = docRef(context, DIST_COLLECTIONS.customers, id)
    const previous = await tx.get(ref)
    const identityRef = docRef(context, 'distCustomerIdentities', identityNumber)
    const reserved = await tx.get(identityRef)
    if (reserved.exists() && reserved.data().customerId !== id) throw new Error('Este CI ya pertenece a otro cliente.')
    if (previous.exists()) {
      customer.createdAt = previous.data().createdAt
      customer.createdBy = previous.data().createdBy
    }
    tx.set(identityRef, { restaurantId: context.restaurantId, customerId: id, identityNumber })
    tx.set(ref, customer, { merge: true })
    const oldCI = previous.data()?.identityNumber
    if (oldCI && oldCI !== identityNumber) tx.delete(docRef(context, 'distCustomerIdentities', oldCI))
  })
  return customer
}

// ---------------------------------------------------------------------------
// Movimientos de stock
// ---------------------------------------------------------------------------

/** Ingreso de mercaderia al almacen central */
export async function registerIntake(lines: DistDispatchLine[], note: string, operationId = newOperationId('intake')) {
  await submitOperation('intake', { lines, note, warehouseResponsibleName: localStorage.getItem('sanjose_warehouse_responsible') || '' }, operationId)
  return operationId
}

/** Ajuste manual de almacen central (puede ser negativo) */
export async function registerAdjustment(
  line: DistDispatchLine,
  note: string,
  operationId = newOperationId('adjust'),
  warehouseId = 'central',
) {
  await submitOperation('adjustment', { line, note, warehouseId, warehouseResponsibleName: localStorage.getItem('sanjose_warehouse_responsible') || '' }, operationId)
  return operationId
}

export async function requestAdjustment(line: DistDispatchLine, note: string, operationId = newOperationId('adjust-request'), warehouseId = 'central') {
  await submitOperation('adjustmentRequest', { line, note, warehouseId, warehouseResponsibleName: localStorage.getItem('sanjose_warehouse_responsible') || '' }, operationId)
  return operationId
}

export async function reviewAdjustmentRequest(requestId: string, approve: boolean, operationId = newOperationId('adjust-review')) {
  await submitOperation('reviewAdjustmentRequest', { requestId, approve }, operationId)
  return operationId
}

// ---------------------------------------------------------------------------
// Despachos
// ---------------------------------------------------------------------------

export interface ConfirmDispatchInput {
  routeId: string
  routeName: string
  distributorUid: string
  distributorName: string
  lines: DistDispatchLine[]
  observation?: string
  warehouseId?: string
  warehouseResponsibleName: string
  operationId?: string
}

/** Confirma un despacho: descuenta central y carga la ruta (una sola vez). */
export async function confirmDispatch(input: ConfirmDispatchInput): Promise<string> {
  const id = input.operationId || newOperationId('disp')
  await submitOperation('dispatch', input, id)
  return id
}

export interface AddDispatchLoadInput {
  dispatch: DistDispatch
  lines: DistDispatchLine[]
  registeredByName: string
  note?: string
  warehouseResponsibleName: string
  operationId?: string
}

/** Aumento de carga sobre un despacho abierto, conservando el historial. */
export async function addDispatchLoad(input: AddDispatchLoadInput): Promise<string> {
  const id = input.operationId || newOperationId('add')
  await submitOperation('addition', input, id)
  return id
}

export interface DispatchCorrectionChange {
  targetType: 'initial' | 'addition'
  additionId?: string
  productId?: string
  newQuantity?: number
  newDispatchMerma?: number
  voidAddition?: boolean
  lotId?: string
}

export interface CorrectDispatchInput {
  dispatchId: string
  targetType?: 'initial' | 'addition'
  additionId?: string
  productId?: string
  newQuantity?: number
  newDispatchMerma?: number
  voidAddition?: boolean
  reason: string
  changes?: DispatchCorrectionChange[]
  operationId?: string
}

/** Corrección auditada de despacho o aumento de carga (reintegra stock al lote de origen o añade stock de almacén). */
export async function correctDispatch(input: CorrectDispatchInput): Promise<string> {
  const id = input.operationId || newOperationId('disp-corr')
  await submitOperation('correctDispatch', input, id)
  return id
}

// ---------------------------------------------------------------------------
// Ventas
// ---------------------------------------------------------------------------

export interface RegisterSaleInput {
  saleKind?: 'sale' | 'courtesy'
  courtesyReason?: string
  operationId: string
  sourceLocation: SourceLocation
  routeId: string
  routeName: string
  sellerUid: string
  sellerName: string
  dispatchId?: string
  effectiveDayKey?: string
  lateEntryReason?: string
  customerId?: string
  customerName?: string
  customerCode?: string
  lines: DistSaleLine[]
  total: number
  paymentKind: PaymentKind
  cashAmount: number
  qrAmount: number
  creditAmount: number
  cashReceived?: number
  changeAmount?: number
  note?: string
}

/**
 * Registra una venta real: documento de venta + ledger + saldos + cuenta por
 * cobrar cuando hay credito. Funciona sin conexion.
 */
export async function registerSale(input: RegisterSaleInput): Promise<DistSale> {
  const context = await getContext()
  const registeredAt = new Date().toISOString()
  const effectiveDayKey = input.effectiveDayKey || boliviaDayKey(registeredAt)
  const provisional = {
    ...input,
    ...baseDocFields(context, registeredAt),
    dayKey: effectiveDayKey,
    effectiveDayKey,
    registeredAt,
    registeredBy: context.uid,
    id: input.operationId,
    pendingConfirmation: true,
  } as DistSale
  return submitOperation<DistSale>('sale', input, input.operationId, provisional)
}

// ---------------------------------------------------------------------------
// Cobranzas
// ---------------------------------------------------------------------------

export interface RegisterCollectionInput {
  operationId: string
  receivable?: DistReceivable
  receivableId?: string
  customerId?: string
  customerName?: string
  amount: number
  method: 'cash' | 'qr' | 'mixed'
  cashAmount: number
  qrAmount: number
  collectedByUid: string
  collectedByName: string
  routeId: string
  note?: string
  provisionalSnapshot?: ProvisionalCollectionSnapshot
}

export async function registerOpeningBalance(input: { customerId: string; amount: number; sourceDate: string; note: string; routeId?: string }): Promise<DistReceivable> {
  return submitOperation<DistReceivable>('openingBalance', input, newOperationId('opening-balance'))
}

export async function adjustReceivable(input: {
  receivableId: string
  originalAmount: number
  reason: string
  sourceDate?: string
  note?: string
  adjustedSaleLines?: Array<{ productId: string; creditAmount: number }>
}): Promise<DistReceivable> {
  return submitOperation<DistReceivable>('editReceivable', input, newOperationId('receivable-adjustment'))
}

export async function voidReceivable(input: {
  receivableId: string
  reason: string
  confirmationText: string
}): Promise<DistReceivable> {
  return submitOperation<DistReceivable>('voidReceivable', input, newOperationId('receivable-void'))
}

export async function setCreditOverride(input: { customerId: string; days?: number; reason?: string; revoke?: boolean }): Promise<void> {
  await submitOperation('creditOverride', input, newOperationId('credit-override'))
}

/**
 * Un cobro es un movimiento financiero, no una venta: no toca stock ni
 * salesTotal. Reduce el saldo de la cartera del cliente y conserva el historial.
 */
export async function registerCollection(input: RegisterCollectionInput): Promise<DistCollection> {
  const context = await getContext()
  const customerId = input.customerId || input.receivable?.customerId || ''
  const customerName = input.customerName || input.receivable?.customerName || ''
  const receivableId = input.receivable?.id || input.receivableId || ''
  const provisional = {
    ...baseDocFields(context, new Date().toISOString()),
    id: input.operationId,
    operationId: input.operationId,
    receivableId,
    customerId,
    customerName,
    routeId: input.routeId,
    collectedByUid: context.uid,
    collectedByName: input.collectedByName,
    amount: input.amount,
    method: input.method,
    cashAmount: input.cashAmount,
    qrAmount: input.qrAmount,
    note: input.note || '',
    ...input.provisionalSnapshot,
    pendingConfirmation: true,
  } as DistCollection
  return submitOperation<DistCollection>('collection', input, input.operationId, provisional)
}

// ---------------------------------------------------------------------------
// Gastos
// ---------------------------------------------------------------------------

export interface RegisterExpenseInput {
  operationId: string
  presetId?: string
  concept: string
  amount: number
  expenseQuantity?: number
  expenseUnit?: PurchaseUnit
  expenseUnitLabel?: string
  expenseUnitPrice?: number
  expenseLines?: Array<{ description: string; quantity: number; unit: PurchaseUnit; unitLabel?: string; unitPrice: number; total: number }>
  group?: ExpenseGroupId
  groupId?: ExpenseGroupId
  groupName?: string
  categoryId?: string
  categoryName?: string
  paymentMethod?: 'cash' | 'transfer' | 'other' | 'credit'
  supplierId?: string
  dueDayKey?: string
  purchaseReceiptType?: 'invoice' | 'receipt' | 'other'
  purchaseReceiptNumber?: string
  economicType?: ExpenseEconomicType
  affectsOperatingResult?: boolean
  dayKey?: string
  routeId: string
  routeName: string
  registeredByUid: string
  registeredByName: string
  note?: string
}

export async function registerExpense(input: RegisterExpenseInput, provisionalClassification: Pick<DistExpense, 'group' | 'categoryId' | 'categoryName' | 'economicType' | 'affectsOperatingResult' | 'classificationStatus' | 'classificationSource'>): Promise<DistExpense> {
  const context = await getContext()
  const createdAt = new Date().toISOString()
  const provisional = { ...baseDocFields(context, createdAt), ...input, ...provisionalClassification, id: input.operationId, dayKey: input.dayKey || toDayKey(createdAt), pendingConfirmation: true } as DistExpense
  return submitOperation<DistExpense>('expense', input, input.operationId, provisional)
}

export async function saveExpenseGroup(input: { groupId: string; name: string; economicType: ExpenseEconomicType; active: boolean; order: number }) {
  return submitOperation<DistExpenseGroup>('saveExpenseGroup', input, newOperationId('expense-group'))
}

export async function deleteExpenseGroup(input: { groupId: string }) {
  return submitOperation<{ id: string; deleted: true }>('deleteExpenseGroup', input, newOperationId('delete-expense-group'))
}

export async function saveExpenseSupplier(input: { supplierId: string; name: string; legalName?: string; nit?: string; address?: string; contactName?: string; phone?: string; email?: string; note?: string; active: boolean }) {
  return submitOperation<DistSupplier>('saveExpenseSupplier', input, newOperationId('expense-supplier'))
}

export interface SupplierPurchaseInput {
  operationId: string
  supplierId: string
  groupId?: string
  categoryId?: string
  description: string
  amount: number
  initialPayment: number
  paymentMethod?: 'cash' | 'transfer' | 'other' | 'credit'
  dayKey: string
  dueDayKey?: string
  purchaseReceiptType?: 'invoice' | 'receipt' | 'other'
  purchaseReceiptNumber?: string
  note?: string
  purchaseLines?: SupplierPurchaseLine[]
}

export async function registerSupplierPurchase(input: SupplierPurchaseInput) {
  return submitOperation<{ expense: DistExpense; payable: DistPayable }>('registerSupplierPurchase', input, input.operationId)
}

export interface SupplierPurchaseCorrection extends Partial<Pick<SupplierPurchaseInput, 'supplierId' | 'description' | 'amount' | 'dayKey' | 'purchaseLines'>> {
  payableId: string
  expectedRevision: string
  reason: string
  responsibleUid?: string
  purchaseReceiptType?: SupplierPurchaseInput['purchaseReceiptType'] | ''
  purchaseReceiptNumber?: string
}

export function rectifyPurchaseWaste(input: { payableId: string; revision: string; index: number; waste: number; reason: string }, id: string) {
  return submitOperation<{ correctionId?: string }>('rectifyPurchaseWaste', input, id)
}

export function rectifySupplierPurchase(input: SupplierPurchaseCorrection, id: string) {
  return submitOperation<{ payable: DistPayable; correctionId: string }>('rectifySupplierPurchase', input, id)
}

let distributorSupplierFunctionsEmulatorConnected = false
async function supplierCallable<Result>(name: string): Promise<Result> {
  const context = await getFirebaseContext()
  if (!context) throw new Error('Firebase no está configurado.')
  const { connectFunctionsEmulator, getFunctions, httpsCallable } = await import('firebase/functions')
  const functions = getFunctions(context.app, 'us-central1')
  if (isFirebaseEmulatorEnabled() && !distributorSupplierFunctionsEmulatorConnected) {
    connectFunctionsEmulator(functions, getFirebaseEmulatorHost(), 5001)
    distributorSupplierFunctionsEmulatorConnected = true
  }
  const call = httpsCallable<void, Result>(functions, name)
  return (await call()).data
}

export function listDistributorPurchaseSuppliers() {
  return supplierCallable<Array<{ id: string; name: string }>>('listDistributorPurchaseSuppliers')
}

export function listOwnSupplierPayables() {
  return supplierCallable<{ payables: DistPayable[]; payments: DistSupplierPayment[] }>('listOwnSupplierPayables')
}

export async function paySupplierPayable(input: { payableId: string; dispatchId?: string; amount: number; paymentMethod: 'cash' | 'transfer' | 'other'; dayKey: string; note?: string }, operationId = newOperationId('supplier-payment')) {
  return submitOperation<{ payment: DistSupplierPayment; payable: DistPayable }>('paySupplierPayable', input, operationId)
}

export async function voidSupplierPayment(input: { paymentId: string; reason: string }) {
  return submitOperation<{ payment: DistSupplierPayment; payable: DistPayable }>('voidSupplierPayment', input, newOperationId('void-supplier-payment'))
}

export async function voidSupplierPurchase(input: { payableId: string; reason: string }) {
  return submitOperation<DistPayable>('voidSupplierPurchase', input, newOperationId('void-supplier-purchase'))
}

export interface ResolveQuarantineInput {
  lotId: string
  location: string
  resolution: 'released_existing_lot' | 'released_new_lot' | 'discarded'
  destinationLotId?: string
  newLotCode?: string
  manufacturedOn?: string
  expiresOn?: string
  productionCost?: number
  reason: string
}

export async function resolveQuarantine(input: ResolveQuarantineInput, operationId = newOperationId('quarantine-resolution')) {
  return submitOperation('resolveQuarantine', input, operationId)
}

export function subscribeSupportSettings(onData: (settings: SupportSettings) => void, onError?: (error: Error) => void) {
  return subscribeQuery<SupportSettings>(ctx => collectionRef(ctx, 'supportConfig'), rows => onData({ ...DEFAULT_SUPPORT_SETTINGS, ...(rows[0] || {}) }), onError)
}

export async function deleteExpense(expenseId: string, reason = ''): Promise<void> {
  await submitOperation('deleteExpense', { expenseId, reason }, newOperationId('delete-expense'))
}

export async function saveExpenseCategory(input: { categoryId: string; group: ExpenseGroupId; name: string; active: boolean; order: number; autoClassifiable: boolean; distributorVisible: boolean }) {
  return submitOperation<DistExpenseCategory>('saveExpenseCategory', input, newOperationId('expense-category'))
}

export async function deleteExpenseCategory(input: { categoryId: string }) {
  return submitOperation<{ id: string; deleted: true }>('deleteExpenseCategory', input, newOperationId('delete-expense-category'))
}

export async function classifyExpense(input: { expenseId: string; group: ExpenseGroupId; categoryId: string; economicType: ExpenseEconomicType }) {
  return submitOperation<DistExpense>('classifyExpense', input, newOperationId('expense-classification'))
}

export async function deleteProduct(productId: string): Promise<void> {
  await submitOperation('deleteProduct', { productId }, newOperationId('delete-product'))
}

// ---------------------------------------------------------------------------
// Retorno, conciliacion y cierre de ruta
// ---------------------------------------------------------------------------

export interface SaveClosureInput {
  closure: DistClosure
  /** Solo la primera vez que almacen registra el retorno se mueve el stock */
  applyStockReturn: boolean
}

/**
 * Guarda el arqueo. Cuando almacen confirma el retorno fisico:
 * - devuelve al almacen central exactamente lo retornado
 * - descarga la ruta por lo retornado y ajusta el faltante/sobrante,
 *   de modo que la ruta queda en cero y nunca se descuenta dos veces central.
 */
export async function saveClosure(input: SaveClosureInput, operationId = newOperationId('closure')): Promise<string> {
  await submitOperation('closure', { ...input, mode: input.applyStockReturn ? 'warehouse' : 'money', warehouseResponsibleName: localStorage.getItem('sanjose_warehouse_responsible') || '' }, operationId)
  return input.closure.id
}

/** Reapertura administrativa de una ruta o caja cerrada */
export async function reopenClosure(closure: DistClosure, reason: string, preserveFinancialSnapshot = false): Promise<void> {
  await submitOperation('reopen', { closureId: closure.id, reason: reason.trim(), preserveFinancialSnapshot }, newOperationId('reopen'))
}

/** Reconoce o devuelve a pendientes una diferencia histórica de productos. */
export async function setClosureVarianceReviewed(closureId: string, reviewed: boolean): Promise<void> {
  await submitOperation('reviewVariance', { closureId, reviewed }, newOperationId('review-variance'))
}

export function subscribeLots(onData: (rows: DistLot[]) => void, onError?: (error: Error) => void) { return subscribeQuery<DistLot>(ctx => collectionRef(ctx, 'distLots'), onData, onError) }
export function subscribeOperations(onData: (rows: PendingOperation[]) => void, onError?: (error: Error) => void) { return subscribeQuery<PendingOperation>(ctx => query(collectionRef(ctx, 'distOperations'), where('createdBy', '==', ctx.uid), where('status', 'in', ['queued', 'rejected'])), onData, onError) }

/**
 * Suscripción a movimientos físicos acotada por jornadas operativas (`dayKey`).
 * Mantiene hoy activo por defecto sin abrir ventanas históricas globales.
 */
export function subscribeMovementsByDayKeys(
  dayKeys: readonly string[],
  onData: (rows: DistStockMovement[]) => void,
  onError?: (error: Error) => void,
  options?: { includeToday?: boolean },
): () => void {
  const todayKey = options?.includeToday === false ? undefined : toDayKey(new Date())
  const groups = normalizeMovementDayKeyGroups(dayKeys, todayKey)
  if (groups.length === 0) {
    onData([])
    return () => {}
  }
  let disposed = false
  const segmentRows: Array<DistStockMovement[] | null> = groups.map(() => null)
  const unsubscribers = groups.map((group, index) => subscribeQuery<DistStockMovement>(
    ctx => {
      const ref = collectionRef(ctx, DIST_COLLECTIONS.movements)
      if (group.length === 1) return query(ref, where('dayKey', '==', group[0]))
      return query(ref, where('dayKey', '>=', group[0]), where('dayKey', '<=', group[group.length - 1]))
    },
    rows => {
      if (disposed) return
      segmentRows[index] = rows
      if (segmentRows.some(entry => entry === null)) return
      const combined = new Map<string, DistStockMovement>()
      for (const batch of segmentRows) {
        if (!batch) continue
        for (const row of batch) combined.set(row.id, row)
      }
      onData([...combined.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
    },
    onError,
  ))
  return () => {
    disposed = true
    unsubscribers.forEach(unsubscribe => unsubscribe())
  }
}

/** @deprecated Usar `subscribeMovementsByDayKeys`; acotado a la jornada actual por seguridad. */
export function subscribeMovements(onData: (rows: DistStockMovement[]) => void, onError?: (error: Error) => void) {
  return subscribeMovementsByDayKeys([], onData, onError, { includeToday: true })
}

async function queryMovementsInChunks(
  field: 'lotId' | 'dispatchId' | 'refId',
  values: readonly string[],
  predicate?: (row: DistStockMovement) => boolean,
): Promise<DistStockMovement[]> {
  const unique = [...new Set(values.map(v => v.trim()).filter(Boolean))]
  if (unique.length === 0) return []
  const context = await getContext()
  const ref = collectionRef(context, DIST_COLLECTIONS.movements)
  const chunks: string[][] = []
  for (let i = 0; i < unique.length; i += 30) chunks.push(unique.slice(i, i + 30))
  const snapshots = await Promise.all(chunks.map(chunk => getDocs(query(ref, where(field, 'in', chunk)))))
  const byId = new Map<string, DistStockMovement>()
  for (const snapshot of snapshots) {
    for (const entry of snapshot.docs) {
      const row = { id: entry.id, ...entry.data() } as DistStockMovement
      if (!predicate || predicate(row)) byId.set(row.id, row)
    }
  }
  return [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Movimientos origen (`overage` / `customer_return`) bajo demanda para lotes de cuarentena. */
export async function loadQuarantineSourceMovements(lotIds: readonly string[]): Promise<DistStockMovement[]> {
  return queryMovementsInChunks('lotId', lotIds, row => row.type === 'overage' || row.type === 'customer_return')
}

/** Avisos de trazabilidad contable bajo demanda para Kardex e inspecciones puntuales. */
export async function loadTraceabilityNotices(): Promise<DistStockMovement[]> {
  const context = await getContext()
  const snapshot = await getDocs(query(collectionRef(context, DIST_COLLECTIONS.movements), where('type', '==', 'traceability_notice')))
  return snapshot.docs
    .map(entry => ({ id: entry.id, ...entry.data() }) as DistStockMovement)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Movimientos por despacho para conciliar excepciones cross-day (p. ej. faltantes o retornos). */
export async function loadMovementsByDispatchIds(dispatchIds: readonly string[]): Promise<DistStockMovement[]> {
  return queryMovementsInChunks('dispatchId', dispatchIds)
}

/** Movimientos `sale_void` por IDs de venta para asegurar consistencia cross-day en mermas. */
export async function loadSaleVoidMovementsBySaleIds(saleIds: readonly string[]): Promise<DistStockMovement[]> {
  return queryMovementsInChunks('refId', saleIds, row => row.type === 'sale_void')
}
export function subscribeTransfers(onData: (rows: DistTransfer[]) => void, onError?: (error: Error) => void) { return subscribeQuery<DistTransfer>(ctx => collectionRef(ctx, 'distTransfers'), onData, onError) }
export function subscribeClaims(routeId: string | null, onData: (rows: DistClaim[]) => void, onError?: (error: Error) => void) {
  const sellerBySale = new Map<string, { uid: string; name: string }>()
  let revision = 0
  return subscribeQuery<DistClaim>(
    ctx => routeId ? query(collectionRef(ctx, 'distClaims'), where('routeId', '==', routeId)) : collectionRef(ctx, 'distClaims'),
    rows => {
      const current = ++revision
      // Los reclamos antiguos no guardaban el vendedor. Administración recupera
      // la venta original aunque pertenezca a otro periodo, antes de reportar.
      if (routeId || rows.every(row => row.sellerUid)) { onData(rows); return }
      void (async () => {
        try {
          const ctx = await getContext()
          const missing = [...new Set(rows.filter(row => !row.sellerUid && !sellerBySale.has(row.saleId)).map(row => row.saleId))]
          await Promise.all(missing.map(async saleId => {
            const sale = await getDoc(docRef(ctx, DIST_COLLECTIONS.sales, saleId))
            const data = sale.data()
            if (!data?.sellerUid) throw new Error('No se pudo identificar al vendedor de una devolución histórica.')
            sellerBySale.set(saleId, { uid: data.sellerUid, name: data.sellerName || '' })
          }))
          if (current === revision) onData(rows.map(row => row.sellerUid ? row : { ...row, sellerUid: sellerBySale.get(row.saleId)?.uid, sellerName: sellerBySale.get(row.saleId)?.name }))
        } catch (error) { if (current === revision) onError?.(error as Error) }
      })()
    },
    onError,
  )
}

export function subscribeAdjustmentRequests(onData: (rows: DistAdjustmentRequest[]) => void, onError?: (error: Error) => void) {
  return subscribeQuery<DistAdjustmentRequest>(ctx => collectionRef(ctx, DIST_COLLECTIONS.adjustmentRequests), onData, onError)
}
export function subscribeCreditStatus(onData: (rows: DistCreditStatus[]) => void, onError?: (error: Error) => void) { return subscribeQuery<DistCreditStatus>(ctx => collectionRef(ctx, 'distCreditStatus'), onData, onError) }
export function subscribeCreditOverrides(onData: (rows: DistCreditOverride[]) => void, onError?: (error: Error) => void) { return subscribeQuery<DistCreditOverride>(ctx => collectionRef(ctx, 'distCreditOverrides'), onData, onError) }
export async function registerClaim(payload: Record<string, unknown>, operationId: string) { return submitOperation<DistClaim>('claim', payload, operationId) }

export function dismissSyncError() {
  localStorage.removeItem(SYNC_ERROR_KEY)
  syncState = { ...syncState, lastError: null, lastErrorDetails: null }
  emitSyncState()
}

export async function loadLotOriginHistory(exceptionIds: string[]) {
  const context = await getContext()
  return Promise.all([...new Set(exceptionIds)].map(async id => {
    const snapshot = await getDocFromServer(docRef(context, 'distLotHistory', id))
    if (!snapshot.exists()) throw new Error('No existe la excepción histórica del lote.')
    const row = snapshot.data()
    return { id, createdAt: String(row?.createdAt || ''), createdBy: String(row?.createdBy || ''), reason: String(row?.reason || ''), sourceMovementId: String(row?.sourceMovementId || '') }
  }))
}

export async function loadLotOriginReconciliations(lotId: string, location: string) {
  const context = await getContext()
  const snapshot = await getDocsFromServer(query(collectionRef(context, 'distLotHistory'), where('lotId', '==', lotId)))
  return snapshot.docs.map(doc => ({ id: doc.id, row: doc.data() }))
    .filter(({ row }) => row.action === 'physical_origin_reconciled' && row.location === location)
    .map(({ id, row }) => ({ id, quantity: Number(row.quantity), createdAt: String(row.createdAt || ''), responsible: String(row.responsibleName || ''), reason: String(row.reason || '') }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export async function loadLotFromServer(lotId: string): Promise<DistLot> {
  const context = await getContext()
  const snapshot = await getDocFromServer(docRef(context, 'distLots', lotId))
  if (!snapshot.exists()) throw new Error('El lote ya no está disponible.')
  return { ...snapshot.data(), id: snapshot.id } as DistLot
}

export function deliverReservedCourtesy(input: {
  reservationId: string; expectedRemainingQuantity: number; quantity: number; recipient: string
  reason: string; explicitConfirmation: true; deliveredWeightG?: number
}, operationId: string) {
  return submitOperation('deliverReservedCourtesy', { ...input, deliveryId: operationId }, operationId)
}

/**
 * Búsqueda de lotes por código en distLots, incluso con existencia en cero (lotes agotados).
 */
export async function searchLotsByCode(lotCode: string, productId?: string): Promise<DistLot[]> {
  const trimmed = lotCode.trim()
  if (!trimmed) return []
  const ctx = await getContext()
  const ref = collectionRef(ctx, 'distLots')
  const constraints: QueryConstraint[] = [where('lotCode', '==', trimmed)]
  if (productId) {
    constraints.push(where('productId', '==', productId))
  }
  const snap = await getDocs(query(ref, ...constraints))
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as DistLot)
}

/**
 * Consulta de lotes por producto para histórico de existencias agotadas.
 */
export async function loadLotsByProduct(productId: string, limitCount = 50): Promise<DistLot[]> {
  const ctx = await getContext()
  const ref = collectionRef(ctx, 'distLots')
  const snap = await getDocs(query(ref, where('productId', '==', productId), limit(limitCount)))
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as DistLot)
}

/**
 * Consulta puntual de ventas por IDs para resolver detalles de cliente y vendedor.
 */
export async function loadSalesByIds(saleIds: readonly string[]): Promise<Record<string, DistSale>> {
  const unique = [...new Set(saleIds.filter(Boolean))]
  if (unique.length === 0) return {}
  const ctx = await getContext()
  const result: Record<string, DistSale> = {}
  await Promise.all(
    unique.map(async (id) => {
      try {
        const snap = await getDoc(docRef(ctx, DIST_COLLECTIONS.sales, id))
        if (snap.exists()) {
          result[id] = { id: snap.id, ...snap.data() } as DistSale
        }
      } catch {
        // Ignora fallos de lectura individual
      }
    }),
  )
  return result
}

/**
 * Movimientos físicos vinculados a un lote específico.
 */
export async function loadLotMovements(productId: string, lotId: string, lotCode?: string): Promise<DistStockMovement[]> {
  const ctx = await getContext()
  const ref = collectionRef(ctx, DIST_COLLECTIONS.movements)
  const snap = await getDocs(query(ref, where('productId', '==', productId)))
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as DistStockMovement)
  return rows.filter((m) => isMovementRelatedToLot(m, lotId, lotCode))
}

/**
 * Carga completa de trazabilidad de un lote: identificación, resumen, ventas con cliente y cronología.
 */
export async function loadFullLotTraceability(params: {
  lotId: string
  lotCode?: string
  productId?: string
  existingLot?: DistLot
  existingProduct?: DistProduct
  skipProductLookup?: boolean
  routes?: DistRoute[]
}): Promise<LotTraceabilityData> {
  const lot = params.existingLot || (await loadLotFromServer(params.lotId))
  const productId = params.productId || lot.productId
  const lotCode = params.lotCode || lot.lotCode

  const movements = await loadLotMovements(productId, lot.id, lotCode)

  const saleIds = movements
    .filter((m) => m.type === 'sale')
    .map((m) => m.refId || m.saleId || m.id)
    .filter(Boolean) as string[]

  const salesById = await loadSalesByIds(saleIds)

  let product: DistProduct | undefined = params.existingProduct
  if (!product && productId && !params.skipProductLookup) {
    try {
      const ctx = await getContext()
      const pSnap = await getDoc(docRef(ctx, DIST_COLLECTIONS.products, productId))
      if (pSnap.exists()) product = { id: pSnap.id, ...pSnap.data() } as DistProduct
    } catch {
      // Ignora error de producto
    }
  }

  return buildLotTraceability({
    lot,
    product,
    movements,
    salesById,
    routes: params.routes,
  })
}

export function rectifyCollectionPayment(input: { collectionId: string; revision: string; cash: number; reason: string }, id: string) {
  return submitOperation<{ correctionId?: string }>('rectifyCollectionPayment', input, id)
}
