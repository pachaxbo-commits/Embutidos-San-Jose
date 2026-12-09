const PROCESS_LABELS = {
  bagging: 'Sacheteado y Embolsado',
  portioning: 'Porcionado',
  repackaging: 'Sacheteado y Embolsado',
};

function normalizeName(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function hasWord(norm, pattern) {
  return pattern.test(norm);
}

/**
 * Extrae atributos únicamente desde `processingConfig` explícito y `product.name`.
 * Nunca lee el `id` técnico para evitar falsos positivos con slugs históricos.
 */
function extractProductCompatibilityAttributes(product) {
  const cfg = product?.processingConfig;
  const norm = normalizeName(product?.name);

  let family = cfg?.family ? String(cfg.family).trim() : null;
  if (!family) {
    if (hasWord(norm, /\b(transporte|envio|envios|flete|servicio)\b/)) family = 'service';
    else if (hasWord(norm, /\bchorizo\b/)) family = 'chorizo';
    else if (hasWord(norm, /\b(salchicha|viena)\b/)) family = 'salchicha';
    else if (hasWord(norm, /\bmortadela\b/)) family = 'mortadela';
    else if (hasWord(norm, /\bjamon\b/)) family = 'jamon';
    else if (hasWord(norm, /\btocino\b/)) family = 'tocino';
    else if (hasWord(norm, /\bpate\b/)) family = 'pate';
    else if (hasWord(norm, /\bcostilla|costillas\b/)) family = 'costilla';
    else if (hasWord(norm, /\benrollado\b/)) family = 'enrollado';
  }

  let subvariety = null;
  if (family === 'chorizo') {
    if (hasWord(norm, /\b(freir|tarateno)\b/)) subvariety = 'freir';
    else if (hasWord(norm, /\bparrillero\b/)) subvariety = 'parrillero';
  } else if (family === 'mortadela') {
    if (hasWord(norm, /\bprimavera\b/)) subvariety = 'primavera';
    else if (hasWord(norm, /\bjamonada\b/)) subvariety = 'jamonada';
  } else if (family === 'salchicha') {
    if (hasWord(norm, /\bcoctelera\b/)) subvariety = 'coctelera';
    else if (hasWord(norm, /\bagua\b/)) subvariety = 'agua';
    else if (hasWord(norm, /\b(clasico|clasica|granel 1)\b/)) subvariety = 'clasico';
  }

  let thermalState = cfg?.thermalState || null;
  if (!thermalState) {
    if (hasWord(norm, /\bprecocido\b/)) thermalState = 'precooked';
    else if (hasWord(norm, /\bcocido\b/)) thermalState = 'cooked';
    else if (hasWord(norm, /\bcrudo\b/)) thermalState = 'raw';
  }

  let flavorProfile = cfg?.flavorProfile || null;
  if (!flavorProfile && family && family !== 'service') {
    flavorProfile = hasWord(norm, /\bpicante\b/) ? 'spicy' : 'regular';
  }

  let smoked = typeof cfg?.smoked === 'boolean' ? cfg.smoked : null;
  if (smoked === null && family && family !== 'service') {
    if (hasWord(norm, /\bahumado|ahumada\b/)) smoked = true;
    else if (family === 'chorizo' && thermalState === 'raw') smoked = false;
  }

  const economico = family && family !== 'service'
    ? hasWord(norm, /\beconomico|economica\b/)
    : null;

  const allowedSourceIds = [
    ...(cfg?.sourceProductId ? [String(cfg.sourceProductId).trim()] : []),
    ...(Array.isArray(cfg?.allowedSourceProductIds) ? cfg.allowedSourceProductIds.map(id => String(id).trim()) : []),
  ].filter(Boolean);

  const allowedProcessTypes = Array.isArray(cfg?.allowedProcessTypes) && cfg.allowedProcessTypes.length > 0
    ? cfg.allowedProcessTypes
    : null;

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
  };
}

function evaluateProductCompatibility(sourceProduct, targetProduct, processType = 'bagging') {
  const processLabel = PROCESS_LABELS[processType] || 'Sacheteado y Embolsado';
  if (!sourceProduct || !targetProduct) {
    return { compatible: false, configuredByCatalog: false, reason: 'Producto de origen o destino no encontrado.' };
  }
  if (targetProduct.id === sourceProduct.id) {
    return { compatible: false, configuredByCatalog: false, reason: 'El producto terminado debe ser un SKU previamente configurado y distinto del SKU a granel de origen.' };
  }
  if (targetProduct.deleted || targetProduct.active === false) {
    return { compatible: false, configuredByCatalog: false, reason: `El producto terminado ${targetProduct.name} está inactivo o eliminado.` };
  }

  const srcAttr = extractProductCompatibilityAttributes(sourceProduct);
  const dstAttr = extractProductCompatibilityAttributes(targetProduct);

  if (dstAttr.allowedProcessTypes && !dstAttr.allowedProcessTypes.includes(processType)) {
    return {
      compatible: false,
      configuredByCatalog: true,
      reason: `${targetProduct.name} no está habilitado para ${processLabel} según la configuración del catálogo.`,
    };
  }
  if (dstAttr.allowedSourceIds.length > 0 && !dstAttr.allowedSourceIds.includes(sourceProduct.id)) {
    return {
      compatible: false,
      configuredByCatalog: true,
      reason: `${targetProduct.name} está configurado para elaborarse desde otro producto a granel y no es compatible con ${sourceProduct.name}.`,
    };
  }

  if (dstAttr.family === 'service') {
    return {
      compatible: false,
      configuredByCatalog: dstAttr.hasExplicitConfig,
      reason: `${targetProduct.name} no es un producto terminado elaborable.`,
    };
  }

  if (srcAttr.family && dstAttr.family && srcAttr.family !== dstAttr.family) {
    return {
      compatible: false,
      configuredByCatalog: dstAttr.hasExplicitConfig,
      reason: `${targetProduct.name} pertenece a una familia distinta a ${sourceProduct.name}. Selecciona una presentación compatible.`,
    };
  }
  if (srcAttr.family && !dstAttr.family && dstAttr.allowedSourceIds.length === 0) {
    return {
      compatible: false,
      configuredByCatalog: false,
      reason: `${targetProduct.name} no coincide con la familia de ${sourceProduct.name} ni tiene relación autorizada en el catálogo.`,
    };
  }

  if (srcAttr.subvariety && dstAttr.subvariety && srcAttr.subvariety !== dstAttr.subvariety) {
    return {
      compatible: false,
      configuredByCatalog: dstAttr.hasExplicitConfig,
      reason: `${targetProduct.name} (${dstAttr.subvariety}) no corresponde a la variedad de ${sourceProduct.name} (${srcAttr.subvariety}).`,
    };
  }

  if (srcAttr.thermalState && dstAttr.thermalState && srcAttr.thermalState !== dstAttr.thermalState) {
    if (srcAttr.thermalState === 'raw' && (dstAttr.thermalState === 'precooked' || dstAttr.thermalState === 'cooked')) {
      return {
        compatible: false,
        configuredByCatalog: dstAttr.hasExplicitConfig,
        reason: `El producto seleccionado es ${dstAttr.thermalState === 'precooked' ? 'precocido' : 'cocido'} y el producto de origen es crudo. Esta transformación no está permitida mediante ${processLabel}.`,
      };
    }
    return {
      compatible: false,
      configuredByCatalog: dstAttr.hasExplicitConfig,
      reason: `La condición térmica de ${targetProduct.name} no coincide con la de ${sourceProduct.name}. Esta transformación no está permitida mediante ${processLabel}.`,
    };
  }

  if (srcAttr.flavorProfile && dstAttr.flavorProfile && srcAttr.flavorProfile !== dstAttr.flavorProfile) {
    return {
      compatible: false,
      configuredByCatalog: dstAttr.hasExplicitConfig,
      reason: dstAttr.flavorProfile === 'spicy'
        ? `${targetProduct.name} es PICANTE mientras que ${sourceProduct.name} no lo es. No pueden mezclarse ni transformarse en ${processLabel}.`
        : `${sourceProduct.name} es PICANTE y ${targetProduct.name} corresponde a sabor regular. Selecciona la presentación picante correspondiente.`,
    };
  }

  if (srcAttr.smoked !== null && dstAttr.smoked !== null && srcAttr.smoked !== dstAttr.smoked) {
    return {
      compatible: false,
      configuredByCatalog: dstAttr.hasExplicitConfig,
      reason: dstAttr.smoked
        ? `El producto seleccionado es ahumado y el producto de origen (${sourceProduct.name}) no lo es. Esta transformación no está permitida mediante ${processLabel}.`
        : `El producto de origen (${sourceProduct.name}) es ahumado y ${targetProduct.name} no corresponde a presentación ahumada.`,
    };
  }

  if (srcAttr.economico !== null && dstAttr.economico !== null && srcAttr.economico !== dstAttr.economico) {
    return {
      compatible: false,
      configuredByCatalog: dstAttr.hasExplicitConfig,
      reason: dstAttr.economico
        ? `${targetProduct.name} es línea ECONÓMICA y no corresponde al origen estándar ${sourceProduct.name}.`
        : `${sourceProduct.name} es línea ECONÓMICA y no puede embolsarse como presentación estándar (${targetProduct.name}).`,
    };
  }

  return { compatible: true, configuredByCatalog: dstAttr.hasExplicitConfig, reason: '' };
}

module.exports = {
  extractProductCompatibilityAttributes,
  evaluateProductCompatibility,
};
