import type {
  DistProduct,
  ProcessingFlowType,
  ProductFlavorProfile,
  ProductProcessingConfig,
  ProductThermalState,
} from '../types'

export interface CompatibilityAttributes {
  family: string | null
  subvariety: string | null
  thermalState: ProductThermalState | null
  flavorProfile: ProductFlavorProfile | null
  smoked: boolean | null
  economico: boolean | null
  hasExplicitConfig: boolean
  allowedSourceIds: string[]
  allowedProcessTypes: ProcessingFlowType[] | null
}

export interface ProductCompatibilityResult {
  compatible: boolean
  reason: string
  configuredByCatalog: boolean
}

const PROCESS_LABELS: Record<string, string> = {
  bagging: 'Sacheteado y Embolsado',
  portioning: 'Porcionado',
  repackaging: 'Sacheteado y Embolsado',
}

function normalizeName(text: string | undefined | null): string {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function hasWord(norm: string, pattern: RegExp): boolean {
  return pattern.test(norm)
}

/**
 * Extrae atributos estructurales exclusivamente de `processingConfig` y del nombre
 * comercial (`product.name`), NUNCA del `id` técnico del documento (ej. slugs históricos
 * con palabras antiguas como `precocido` en un producto cuyo nombre real es `CRUDO`).
 */
export function extractProductCompatibilityAttributes(product: Pick<DistProduct, 'name' | 'processingConfig'>): CompatibilityAttributes {
  const cfg: ProductProcessingConfig | undefined = product.processingConfig
  const norm = normalizeName(product.name)

  let family: string | null = cfg?.family?.trim() || null
  if (!family) {
    if (hasWord(norm, /\b(transporte|envio|envios|flete|servicio)\b/)) family = 'service'
    else if (hasWord(norm, /\bchorizo\b/)) family = 'chorizo'
    else if (hasWord(norm, /\b(salchicha|viena)\b/)) family = 'salchicha'
    else if (hasWord(norm, /\bmortadela\b/)) family = 'mortadela'
    else if (hasWord(norm, /\bjamon\b/)) family = 'jamon'
    else if (hasWord(norm, /\btocino\b/)) family = 'tocino'
    else if (hasWord(norm, /\bpate\b/)) family = 'pate'
    else if (hasWord(norm, /\bcostilla|costillas\b/)) family = 'costilla'
    else if (hasWord(norm, /\benrollado\b/)) family = 'enrollado'
  }

  let subvariety: string | null = null
  if (family === 'chorizo') {
    if (hasWord(norm, /\b(freir|tarateno)\b/)) subvariety = 'freir'
    else if (hasWord(norm, /\bparrillero\b/)) subvariety = 'parrillero'
  } else if (family === 'mortadela') {
    if (hasWord(norm, /\bprimavera\b/)) subvariety = 'primavera'
    else if (hasWord(norm, /\bjamonada\b/)) subvariety = 'jamonada'
  } else if (family === 'salchicha') {
    if (hasWord(norm, /\bcoctelera\b/)) subvariety = 'coctelera'
    else if (hasWord(norm, /\bagua\b/)) subvariety = 'agua'
    else if (hasWord(norm, /\b(clasico|clasica|granel 1)\b/)) subvariety = 'clasico'
  }

  let thermalState: ProductThermalState | null = cfg?.thermalState || null
  if (!thermalState) {
    if (hasWord(norm, /\bprecocido\b/)) thermalState = 'precooked'
    else if (hasWord(norm, /\bcocido\b/)) thermalState = 'cooked'
    else if (hasWord(norm, /\bcrudo\b/)) thermalState = 'raw'
  }

  let flavorProfile: ProductFlavorProfile | null = cfg?.flavorProfile || null
  if (!flavorProfile && family && family !== 'service') {
    flavorProfile = hasWord(norm, /\bpicante\b/) ? 'spicy' : 'regular'
  }

  let smoked: boolean | null = typeof cfg?.smoked === 'boolean' ? cfg.smoked : null
  if (smoked === null && family && family !== 'service') {
    if (hasWord(norm, /\bahumado|ahumada\b/)) smoked = true
    else if (family === 'chorizo' && thermalState === 'raw') smoked = false
  }

  const economico: boolean | null = family && family !== 'service'
    ? hasWord(norm, /\beconomico|economica\b/)
    : null

  const allowedSourceIds = [
    ...(cfg?.sourceProductId ? [cfg.sourceProductId.trim()] : []),
    ...(Array.isArray(cfg?.allowedSourceProductIds) ? cfg.allowedSourceProductIds.map(id => id.trim()) : []),
  ].filter(Boolean)

  const allowedProcessTypes = Array.isArray(cfg?.allowedProcessTypes) && cfg.allowedProcessTypes.length > 0
    ? cfg.allowedProcessTypes
    : null

  return {
    family,
    subvariety,
    thermalState,
    flavorProfile,
    smoked,
    economico,
    hasExplicitConfig: allowedSourceIds.length > 0 || Boolean(allowedProcessTypes),
    allowedSourceIds: [...new Set(allowedSourceIds)],
    allowedProcessTypes,
  }
}

export function evaluateProductCompatibility(
  sourceProduct: Pick<DistProduct, 'id' | 'name' | 'unitType' | 'processingConfig'>,
  targetProduct: Pick<DistProduct, 'id' | 'name' | 'unitType' | 'active' | 'deleted' | 'processingConfig'>,
  processType: string = 'bagging',
): ProductCompatibilityResult {
  const processLabel = PROCESS_LABELS[processType] || 'Sacheteado y Embolsado'
  if (targetProduct.id === sourceProduct.id) {
    return { compatible: false, configuredByCatalog: false, reason: 'El producto terminado debe ser distinto al producto a granel de origen.' }
  }
  if (targetProduct.deleted || targetProduct.active === false) {
    return { compatible: false, configuredByCatalog: false, reason: `El producto terminado ${targetProduct.name} está inactivo o eliminado.` }
  }

  const srcAttr = extractProductCompatibilityAttributes(sourceProduct)
  const dstAttr = extractProductCompatibilityAttributes(targetProduct)

  // Capa 1: Reglas explícitas configuradas en catálogo (distProducts.processingConfig)
  if (dstAttr.allowedProcessTypes && !dstAttr.allowedProcessTypes.includes(processType as ProcessingFlowType)) {
    return {
      compatible: false,
      configuredByCatalog: true,
      reason: `${targetProduct.name} no está habilitado para ${processLabel} según la configuración del catálogo.`,
    }
  }
  if (dstAttr.allowedSourceIds.length > 0 && !dstAttr.allowedSourceIds.includes(sourceProduct.id)) {
    return {
      compatible: false,
      configuredByCatalog: true,
      reason: `${targetProduct.name} está configurado para elaborarse desde otro producto a granel y no es compatible con ${sourceProduct.name}.`,
    }
  }

  // Capa 2: Guardias físicas y de variedad para prevenir transformaciones inválidas
  if (dstAttr.family === 'service') {
    return {
      compatible: false,
      configuredByCatalog: dstAttr.hasExplicitConfig,
      reason: `${targetProduct.name} no es un producto terminado elaborable.`,
    }
  }

  if (srcAttr.family && dstAttr.family && srcAttr.family !== dstAttr.family) {
    return {
      compatible: false,
      configuredByCatalog: dstAttr.hasExplicitConfig,
      reason: `${targetProduct.name} pertenece a una familia distinta a ${sourceProduct.name}. Selecciona una presentación compatible.`,
    }
  }
  if (srcAttr.family && !dstAttr.family && dstAttr.allowedSourceIds.length === 0) {
    return {
      compatible: false,
      configuredByCatalog: false,
      reason: `${targetProduct.name} no coincide con la familia de ${sourceProduct.name} ni tiene relación autorizada en el catálogo.`,
    }
  }

  if (srcAttr.subvariety && dstAttr.subvariety && srcAttr.subvariety !== dstAttr.subvariety) {
    return {
      compatible: false,
      configuredByCatalog: dstAttr.hasExplicitConfig,
      reason: `${targetProduct.name} (${dstAttr.subvariety}) no corresponde a la variedad de ${sourceProduct.name} (${srcAttr.subvariety}).`,
    }
  }

  if (srcAttr.thermalState && dstAttr.thermalState && srcAttr.thermalState !== dstAttr.thermalState) {
    if (srcAttr.thermalState === 'raw' && (dstAttr.thermalState === 'precooked' || dstAttr.thermalState === 'cooked')) {
      return {
        compatible: false,
        configuredByCatalog: dstAttr.hasExplicitConfig,
        reason: `El producto seleccionado es ${dstAttr.thermalState === 'precooked' ? 'precocido' : 'cocido'} y el producto de origen es crudo. Esta transformación no está permitida mediante ${processLabel}.`,
      }
    }
    return {
      compatible: false,
      configuredByCatalog: dstAttr.hasExplicitConfig,
      reason: `La condición térmica de ${targetProduct.name} no coincide con la de ${sourceProduct.name}. Esta transformación no está permitida mediante ${processLabel}.`,
    }
  }

  if (srcAttr.flavorProfile && dstAttr.flavorProfile && srcAttr.flavorProfile !== dstAttr.flavorProfile) {
    return {
      compatible: false,
      configuredByCatalog: dstAttr.hasExplicitConfig,
      reason: dstAttr.flavorProfile === 'spicy'
        ? `${targetProduct.name} es PICANTE mientras que ${sourceProduct.name} no lo es. No pueden mezclarse ni transformarse en ${processLabel}.`
        : `${sourceProduct.name} es PICANTE y ${targetProduct.name} corresponde a sabor regular. Selecciona la presentación picante correspondiente.`,
    }
  }

  if (srcAttr.smoked !== null && dstAttr.smoked !== null && srcAttr.smoked !== dstAttr.smoked) {
    return {
      compatible: false,
      configuredByCatalog: dstAttr.hasExplicitConfig,
      reason: dstAttr.smoked
        ? `El producto seleccionado es ahumado y el producto de origen (${sourceProduct.name}) no lo es. Esta transformación no está permitida mediante ${processLabel}.`
        : `El producto de origen (${sourceProduct.name}) es ahumado y ${targetProduct.name} no corresponde a presentación ahumada.`,
    }
  }

  if (srcAttr.economico !== null && dstAttr.economico !== null && srcAttr.economico !== dstAttr.economico) {
    return {
      compatible: false,
      configuredByCatalog: dstAttr.hasExplicitConfig,
      reason: dstAttr.economico
        ? `${targetProduct.name} es línea ECONÓMICA y no corresponde al origen estándar ${sourceProduct.name}.`
        : `${sourceProduct.name} es línea ECONÓMICA y no puede embolsarse como presentación estándar (${targetProduct.name}).`,
    }
  }

  return {
    compatible: true,
    configuredByCatalog: dstAttr.hasExplicitConfig,
    reason: '',
  }
}

export function getCompatibleDestinationProducts<T extends Pick<DistProduct, 'id' | 'name' | 'unitType' | 'active' | 'deleted' | 'processingConfig'>>(
  sourceProduct: Pick<DistProduct, 'id' | 'name' | 'unitType' | 'processingConfig'> | undefined,
  allProducts: T[],
  processType: string = 'bagging',
): T[] {
  const activeTargets = allProducts.filter(product => product.active !== false && !product.deleted)
  if (!sourceProduct) return []
  return activeTargets.filter(target => evaluateProductCompatibility(sourceProduct, target, processType).compatible)
}

export function suggestSourceProductForFinished<T extends Pick<DistProduct, 'id' | 'name' | 'unitType' | 'active' | 'deleted' | 'processingConfig'>>(
  targetProduct: Pick<DistProduct, 'id' | 'name' | 'unitType' | 'active' | 'deleted' | 'processingConfig'>,
  allProducts: T[],
): T[] {
  const bulkCandidates = allProducts.filter(p => p.unitType === 'kg' && p.active !== false && !p.deleted && p.id !== targetProduct.id)
  const dstAttr = extractProductCompatibilityAttributes(targetProduct)
  if (!dstAttr.family || dstAttr.family === 'service') return []
  return bulkCandidates.filter(bulk => {
    const srcAttr = extractProductCompatibilityAttributes(bulk)
    if (srcAttr.family !== dstAttr.family) return false
    if (srcAttr.subvariety && dstAttr.subvariety && srcAttr.subvariety !== dstAttr.subvariety) return false
    if (srcAttr.thermalState && dstAttr.thermalState && srcAttr.thermalState !== dstAttr.thermalState) return false
    if (srcAttr.flavorProfile && dstAttr.flavorProfile && srcAttr.flavorProfile !== dstAttr.flavorProfile) return false
    if (srcAttr.smoked !== null && dstAttr.smoked !== null && srcAttr.smoked !== dstAttr.smoked) return false
    if (srcAttr.economico !== null && dstAttr.economico !== null && srcAttr.economico !== dstAttr.economico) return false
    return true
  })
}
