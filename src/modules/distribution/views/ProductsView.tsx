import { useMemo, useState } from 'react'
import { ImagePlus, Pencil, Plus, Search, Sparkles, Trash2 } from 'lucide-react'
import { Modal } from '../../../components/ui/Modal'
import { Field, NumberInput, Segmented, SelectInput, TextInput } from '../../../components/ui/Form'
import { EmptyBlock, Screen } from '../../../components/ui/Screen'
import { round2 } from '../domain/engine'
import { unitForCategory } from '../domain/productUnits'
import { changeProductUnit, deleteProduct, saveProduct, saveRoute } from '../data/distributionRepository'
import { prepareProductPhoto } from '../data/productPhoto'
import { SAN_JOSE_PRODUCTS, SAN_JOSE_ROUTES } from '../seed/sanJoseSeed'
import { getProductPresentation } from '../domain/productPresentation'
import { suggestSourceProductForFinished } from '../domain/processingCompatibility'
import { PrimaryButton, SecondaryButton, formatBs, formatQty } from './shared'
import type { DistributionViewProps } from './DistributionApp'
import type { DistProduct, ProcessingFlowType, ProductFlavorProfile, ProductProcessingConfig, ProductThermalState, UnitType } from '../types'

/**
 * Catalogo de SKU. Cada producto declara su unidad real (kg, unidad o paquete)
 * y su precio de referencia, que es solo el valor por defecto de la venta.
 */
export function ProductsView({ data }: DistributionViewProps) {
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<DistProduct | null>(null)
  const [isOpen, setIsOpen] = useState(false)
  const [name, setName] = useState('')
  const [category, setCategory] = useState('Al vacio')
  const [presentation, setPresentation] = useState('')
  const [unitType, setUnitType] = useState<UnitType>('package')
  const [price, setPrice] = useState('0')
  const [weight, setWeight] = useState('')
  const [documentedPackageWeight, setDocumentedPackageWeight] = useState('')
  const [cost, setCost] = useState('0')
  const [minimum, setMinimum] = useState('0')
  const [photoDataUrl, setPhotoDataUrl] = useState('')
  const [isPreparingPhoto, setIsPreparingPhoto] = useState(false)
  const [active, setActive] = useState(true)
  const [isSeeding, setIsSeeding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [deleteMode, setDeleteMode] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<DistProduct | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [sourceProductId, setSourceProductId] = useState('')
  const [allowedProcessTypes, setAllowedProcessTypes] = useState<ProcessingFlowType[]>([])
  const [thermalState, setThermalState] = useState<ProductThermalState | ''>('')
  const [flavorProfile, setFlavorProfile] = useState<ProductFlavorProfile | ''>('')
  const [smokedConfig, setSmokedConfig] = useState<'auto' | 'yes' | 'no'>('auto')
  const [suggestionHint, setSuggestionHint] = useState<string>('')

  const bulkProducts = useMemo(
    () => data.products.filter(product => product.unitType === 'kg' && product.active !== false && !product.deleted && product.id !== editing?.id),
    [data.products, editing?.id],
  )

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    return term
      ? data.products.filter(
          (product) => product.name.toLowerCase().includes(term) || product.category.toLowerCase().includes(term),
        )
      : data.products
  }, [data.products, search])

  const openCreate = () => {
    setEditing(null)
    setName('')
    setCategory('Al vacio')
    setPresentation('')
    setUnitType('package')
    setPrice('0')
    setWeight('')
    setDocumentedPackageWeight('')
    setCost('0'); setMinimum('0')
    setPhotoDataUrl('')
    setActive(true)
    setSourceProductId('')
    setAllowedProcessTypes([])
    setThermalState('')
    setFlavorProfile('')
    setSmokedConfig('auto')
    setSuggestionHint('')
    setError(null)
    setIsOpen(true)
  }

  const openEdit = (product: DistProduct) => {
    setEditing(product)
    setName(product.name)
    setCategory(product.category)
    setPresentation(product.presentation?.trim() || product.description?.trim() || '')
    setUnitType(product.unitType)
    setPrice(String(product.referencePrice))
    setCost(String(product.productionCost || 0)); setMinimum(String(product.minimumStock || 0))
    setPhotoDataUrl(product.photoDataUrl || '')
    setWeight(product.approximateWeightKg ? String(product.approximateWeightKg) : '')
    setDocumentedPackageWeight(product.documentedPackageWeightKg ? String(product.documentedPackageWeightKg) : '')
    setActive(product.active !== false)
    setSourceProductId(product.processingConfig?.sourceProductId || '')
    setAllowedProcessTypes(product.processingConfig?.allowedProcessTypes || [])
    setThermalState(product.processingConfig?.thermalState || '')
    setFlavorProfile(product.processingConfig?.flavorProfile || '')
    setSmokedConfig(product.processingConfig?.smoked === true ? 'yes' : product.processingConfig?.smoked === false ? 'no' : 'auto')
    setSuggestionHint('')
    setError(null)
    setIsOpen(true)
  }

  const changeCategory = (nextCategory: string) => {
    const categoryUnit = unitForCategory(nextCategory)
    setCategory(nextCategory)
    if (categoryUnit) setUnitType(categoryUnit)
    setError(null)
  }

  const submit = async () => {
    if (!name.trim()) {
      setError('El nombre es obligatorio.')
      return
    }

    const id =
      editing?.id ||
      `sku-${name
        .toLowerCase()
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 40)}-${Date.now().toString(36)}`

    if ([price, cost, minimum].some(v => !Number.isFinite(Number(v)) || Number(v) < 0)) { setError('Precio, costo y mínimo deben ser números positivos o cero.'); return }
    if (documentedPackageWeight && (!Number.isFinite(Number(documentedPackageWeight)) || Number(documentedPackageWeight) <= 0 || unitType === 'kg')) { setError('El peso documentado debe ser mayor que cero y solo aplica a paquetes o unidades.'); return }
    try {
    if (editing && unitType !== editing.unitType) await changeProductUnit(editing.id, unitType)
    const cleanPresentation = presentation.trim()
    const nextProcessingConfig: ProductProcessingConfig | undefined = unitType !== 'kg' && (
      sourceProductId.trim() || allowedProcessTypes.length > 0 || thermalState || flavorProfile || smokedConfig !== 'auto'
    ) ? {
      ...(sourceProductId.trim() ? { sourceProductId: sourceProductId.trim(), allowedSourceProductIds: [sourceProductId.trim()] } : {}),
      ...(allowedProcessTypes.length > 0 ? { allowedProcessTypes } : {}),
      ...(thermalState ? { thermalState } : {}),
      ...(flavorProfile ? { flavorProfile } : {}),
      ...(smokedConfig === 'yes' ? { smoked: true } : smokedConfig === 'no' ? { smoked: false } : {}),
    } : undefined
    await saveProduct({
      id,
      name: name.trim(),
      photoDataUrl,
      category,
      presentation: cleanPresentation,
      description: cleanPresentation,
      unitType,
      referencePrice: round2(Number(price)),
      productionCost: round2(Number(cost)), minimumStock: round2(Number(minimum)),
      approximateWeightKg: weight ? round2(Number(weight)) : undefined,
      documentedPackageWeightKg: unitType === 'package' && documentedPackageWeight ? Math.round((Number(documentedPackageWeight) + Number.EPSILON) * 1000) / 1000 : undefined,
      processingConfig: nextProcessingConfig,
      active,
      sortOrder: editing?.sortOrder ?? data.products.length,
      createdAt: editing?.createdAt,
    })
    setIsOpen(false)
    } catch (err) { setError((err as Error).message) }
  }

  /** Siembra el catalogo inicial sin pisar lo que ya exista (ids estables). */
  const seedCatalog = async () => {
    setIsSeeding(true)
    try {
      const existingProducts = new Set(data.products.map((product) => product.id))
      const existingRoutes = new Set(data.routes.map((route) => route.id))

      let index = data.products.length
      for (const product of SAN_JOSE_PRODUCTS) {
        if (existingProducts.has(product.id)) continue
        await saveProduct({ ...product, active: true, sortOrder: index++ })
      }
      for (const route of SAN_JOSE_ROUTES) {
        if (existingRoutes.has(route.id)) continue
        await saveRoute({ ...route, active: true })
      }
    } finally {
      setIsSeeding(false)
    }
  }

  return (
    <Screen
      title="Productos"
      subtitle={`${data.products.length} SKU en catalogo`}
      actions={
        <div className="flex items-center gap-2">
          <button type="button" aria-label={deleteMode ? 'Salir de eliminar productos' : 'Eliminar productos'} onClick={() => setDeleteMode(value => !value)} className={`flex h-11 w-11 items-center justify-center rounded-2xl border ${deleteMode ? 'border-rose-300 bg-rose-50 text-rose-700' : 'border-slate-200 bg-white text-slate-600'}`}><Pencil size={17} /></button>
          <PrimaryButton onClick={openCreate}><Plus size={16} /> Nuevo</PrimaryButton>
        </div>
      }
    >
      <div className="grid w-full min-w-0 gap-3">
        {data.products.length === 0 && (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-4">
            <p className="text-xs font-bold text-slate-700">El catalogo esta vacio.</p>
            <p className="mt-1 text-[11px] font-semibold text-slate-500">
              Puedes cargar el catalogo inicial de Embutidos San Jose y luego editar precios y presentaciones.
            </p>
            <div className="mt-3">
              <SecondaryButton disabled={isSeeding} onClick={() => void seedCatalog()}>
                <Sparkles size={16} /> {isSeeding ? 'Cargando...' : 'Cargar catalogo y rutas iniciales'}
              </SecondaryButton>
            </div>
          </div>
        )}

        <div className="relative w-full">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <TextInput
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar producto..."
            className="pl-9"
          />
        </div>

        {filtered.length === 0 && data.products.length > 0 && <EmptyBlock title="Sin coincidencias" />}

        {deleteMode && <p className="rounded-2xl bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800">Toca un producto para eliminarlo. Solo se permite si no tiene existencias ni despachos abiertos.</p>}
        <div className="grid grid-cols-2 gap-2 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filtered.map((product) => {
            const stock = data.balances.find(balance => balance.locationKind === 'central' && (balance.warehouseId || 'central') === 'central' && balance.productId === product.id)?.availableQuantity ?? 0
            return (
            <button
              key={product.id}
              type="button"
              onClick={() => deleteMode ? setDeleteTarget(product) : openEdit(product)}
              className={`relative flex min-h-[112px] w-full min-w-0 flex-col overflow-hidden rounded-2xl border bg-white text-left shadow-sm transition active:scale-[0.99] ${deleteMode ? 'border-rose-300' : 'border-slate-200'}`}
            >
              {deleteMode && <span className="absolute right-2 top-2 z-10 flex h-8 w-8 items-center justify-center rounded-full bg-rose-600 text-white shadow"><Trash2 size={15} /></span>}
              {product.photoDataUrl && <img src={product.photoDataUrl} alt={`Foto de ${product.name}`} onError={(event) => { event.currentTarget.style.display = 'none' }} className="aspect-[16/9] w-full object-cover" />}
              <div className="flex min-w-0 flex-1 flex-col justify-between gap-2 p-3">
                <div className="min-w-0">
                  <p className="break-words text-xs font-extrabold leading-snug text-slate-900">{product.name}</p>
                  {getProductPresentation(product) && (
                    <p className="mt-0.5 break-words text-[11px] font-medium text-slate-500 line-clamp-1">
                      {getProductPresentation(product)}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-end justify-between gap-1.5">
                  <span className="text-[10px] font-semibold text-slate-500">{formatQty(stock, product.unitType)} disponibles</span>
                  <span className="text-sm font-black tabular-nums" style={{ color: 'var(--primary)' }}>{formatBs(product.referencePrice)}</span>
                </div>
              </div>
            </button>
            )
          })}
        </div>
      </div>

      <Modal
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        title={editing ? 'Editar producto' : 'Nuevo producto'}
        footer={
          <PrimaryButton full onClick={() => void submit()}>
            Guardar producto
          </PrimaryButton>
        }
      >
        <div className="grid gap-3">
          <Field label="Fotografía del producto" hint="Opcional. Se recorta de forma proporcional en el catálogo.">
            <div className="grid gap-2">
              {photoDataUrl && <img src={photoDataUrl} alt="Vista previa del producto" onError={(event) => { event.currentTarget.style.display = 'none' }} className="aspect-[16/9] w-full rounded-2xl border border-slate-200 object-cover" />}
              <div className="grid grid-cols-2 gap-2">
                <label className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-3 text-xs font-extrabold text-slate-700">
                  <ImagePlus size={16} /> {isPreparingPhoto ? 'Procesando...' : photoDataUrl ? 'Cambiar foto' : 'Agregar foto'}
                  <input type="file" accept="image/*" className="sr-only" disabled={isPreparingPhoto} onChange={async event => { const file = event.target.files?.[0]; if (!file) return; setIsPreparingPhoto(true); setError(null); try { setPhotoDataUrl(await prepareProductPhoto(file)) } catch (photoError) { setError((photoError as Error).message) } finally { setIsPreparingPhoto(false); event.target.value = '' } }} />
                </label>
                <button type="button" disabled={!photoDataUrl} onClick={() => setPhotoDataUrl('')} className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-2xl border border-slate-200 px-3 text-xs font-extrabold text-slate-600 disabled:opacity-40"><Trash2 size={15} /> Quitar</button>
              </div>
            </div>
          </Field>
          <Field label={`Costo de producción por ${unitType === 'kg' ? 'kg' : unitType === 'package' ? 'paquete' : 'unidad'} (Bs)`} hint="Ingresa el costo de producir una sola unidad de venta, no el costo de todo un lote."><NumberInput min={0} step={0.01} value={cost} onChange={event => setCost(event.target.value)} /></Field>
          <Field label={`Existencia mínima (${unitType === 'kg' ? 'kg' : unitType === 'package' ? 'paquetes' : 'unidades'})`}><NumberInput min={0} value={minimum} onChange={event => setMinimum(event.target.value)} /></Field>
          <Field label="Nombre" required>
            <TextInput value={name} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field label="Categoria / presentacion comercial">
            <Segmented value={category} onChange={changeCategory} options={[{ value: 'Al vacio', label: 'Al vacío' }, { value: 'Granel', label: 'Granel' }, { value: 'Otros', label: 'Otros' }]} />
          </Field>
          <Field label="Detalle de presentación" hint="Ej: Paquete al vacío de 500 g, Granel, Sachet de 200 g">
            <TextInput value={presentation} onChange={(event) => setPresentation(event.target.value)} placeholder="Ej: Paquete al vacío de 500 g" />
          </Field>
          <Field label="Unidad de venta" hint="Si el producto tiene existencias o historial, el sistema rechazará el cambio para proteger los cálculos anteriores.">
            <Segmented value={unitType} onChange={setUnitType} options={[{ value: 'kg', label: 'Granel (kg)' }, { value: 'package', label: 'Paquete' }, { value: 'unit', label: 'Unidad' }]} />
          </Field>
          <Field label="Precio de referencia (Bs)" hint="Solo Administración puede modificar el precio de venta.">
            <NumberInput value={price} min={0} step={0.5} onChange={(event) => setPrice(event.target.value)} />
          </Field>
          {unitType !== 'kg' && (
            <Field label="Peso aproximado (kg)" hint="Informativo. No se usa para convertir reportes.">
              <NumberInput value={weight} min={0} step={0.05} onChange={(event) => setWeight(event.target.value)} />
            </Field>
          )}
          {unitType === 'package' && <Field label="Peso neto documentado por sachet (kg)" hint="Solo si está respaldado por el empaque o ficha del producto. Se guarda en futuras ventas; los registros anteriores conservan su peso aproximado o no disponible."><NumberInput value={documentedPackageWeight} min={0} step={0.001} onChange={event => setDocumentedPackageWeight(event.target.value)} /></Field>}
          {unitType !== 'kg' && (
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-extrabold text-slate-900">Compatibilidad de elaboración (Sacheteado / Porcionado)</p>
                  <p className="text-[11px] text-slate-500">Define desde qué producto a granel puede elaborarse este SKU y en qué flujos está autorizado.</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const candidate: DistProduct = {
                      id: editing?.id || 'draft-sku',
                      name: name.trim(),
                      category,
                      unitType,
                      referencePrice: 0,
                      active,
                      sortOrder: 0,
                      restaurantId: 'sanjose',
                      createdAt: '',
                      processingConfig: {
                        ...(thermalState ? { thermalState } : {}),
                        ...(flavorProfile ? { flavorProfile } : {}),
                        ...(smokedConfig === 'yes' ? { smoked: true } : smokedConfig === 'no' ? { smoked: false } : {}),
                      },
                    }
                    const matches = suggestSourceProductForFinished(candidate, data.products)
                    if (matches.length === 1) {
                      setSourceProductId(matches[0].id)
                      setSuggestionHint(`Sugerencia aplicada: ${matches[0].name}. Verifica antes de guardar.`)
                    } else if (matches.length > 1) {
                      setSourceProductId(matches[0].id)
                      setSuggestionHint(`Múltiples posibles orígenes (${matches.map(m => m.name).join(', ')}). Revisa cuál corresponde antes de guardar.`)
                    } else {
                      setSuggestionHint('No se encontró un producto a granel inequívoco por similitud. Selecciona el origen manualmente.')
                    }
                  }}
                  className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-slate-300 bg-white px-2.5 text-[11px] font-extrabold text-slate-700 hover:bg-slate-100"
                >
                  <Sparkles size={13} /> Sugerir origen
                </button>
              </div>
              {suggestionHint && <p className="text-[11px] font-semibold text-sky-900 bg-sky-50 border border-sky-200 rounded-xl px-2.5 py-1.5">{suggestionHint}</p>}
              <Field label="Producto a granel de origen autorizado">
                <SelectInput value={sourceProductId} onChange={event => { setSourceProductId(event.target.value); setSuggestionHint('') }}>
                  <option value="">Sin origen fijo (validar familia/condición automática)</option>
                  {bulkProducts.map(bulk => (
                    <option key={bulk.id} value={bulk.id}>{bulk.name}</option>
                  ))}
                </SelectInput>
              </Field>
              <div>
                <p className="mb-1 text-xs font-bold text-slate-700">Procesos permitidos (opcional; vacío = ambos si son compatibles)</p>
                <div className="flex flex-wrap gap-3 text-xs font-semibold text-slate-700">
                  {([['bagging', 'Sacheteado y embolsado'], ['portioning', 'Porcionado']] as const).map(([flowKey, flowLabel]) => (
                    <label key={flowKey} className="flex min-h-9 items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={allowedProcessTypes.includes(flowKey)}
                        onChange={event => setAllowedProcessTypes(prev => event.target.checked ? [...new Set([...prev, flowKey])] : prev.filter(item => item !== flowKey))}
                        className="h-4 w-4"
                      />
                      {flowLabel}
                    </label>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <Field label="Estado térmico">
                  <SelectInput value={thermalState} onChange={event => setThermalState(event.target.value as ProductThermalState | '')}>
                    <option value="">Automático</option>
                    <option value="raw">Crudo</option>
                    <option value="precooked">Precocido</option>
                    <option value="cooked">Cocido</option>
                    <option value="cured_smoked">Curado / Ahumado</option>
                    <option value="other">Otro</option>
                  </SelectInput>
                </Field>
                <Field label="Sabor">
                  <SelectInput value={flavorProfile} onChange={event => setFlavorProfile(event.target.value as ProductFlavorProfile | '')}>
                    <option value="">Automático</option>
                    <option value="regular">Normal</option>
                    <option value="spicy">Picante</option>
                    <option value="other">Otro</option>
                  </SelectInput>
                </Field>
                <Field label="Ahumado">
                  <SelectInput value={smokedConfig} onChange={event => setSmokedConfig(event.target.value as 'auto' | 'yes' | 'no')}>
                    <option value="auto">Automático</option>
                    <option value="yes">Sí, ahumado</option>
                    <option value="no">No ahumado</option>
                  </SelectInput>
                </Field>
              </div>
            </div>
          )}
          <label className="flex min-h-[44px] items-center gap-2 text-xs font-bold text-slate-700">
            <input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} className="h-5 w-5" />
            Producto activo
          </label>
          {error && <p className="text-xs font-bold text-rose-600">{error}</p>}
        </div>
      </Modal>
      <Modal isOpen={!!deleteTarget} onClose={() => setDeleteTarget(null)} title="Eliminar producto" subtitle={deleteTarget?.name} footer={<div className="grid grid-cols-2 gap-2"><SecondaryButton full disabled={isDeleting} onClick={() => setDeleteTarget(null)}>Cancelar</SecondaryButton><button type="button" disabled={isDeleting} onClick={async () => { if (!deleteTarget) return; setIsDeleting(true); setError(null); try { await deleteProduct(deleteTarget.id); setDeleteTarget(null) } catch (e) { setError((e as Error).message) } finally { setIsDeleting(false) } }} className="min-h-[44px] rounded-2xl bg-rose-600 px-3 text-sm font-extrabold text-white disabled:opacity-50">{isDeleting ? 'Eliminando...' : 'Sí, eliminar'}</button></div>}><p className="text-sm text-slate-700">El producto dejará de aparecer en ventas, inventario y selectores. Sus ventas anteriores conservarán el detalle histórico.</p>{error && <p className="mt-3 text-xs font-bold text-rose-600">{error}</p>}</Modal>
    </Screen>
  )
}
