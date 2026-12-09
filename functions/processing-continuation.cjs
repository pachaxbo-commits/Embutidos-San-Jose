function normalizeLotCode(code) {
  return String(code || '').trim().toUpperCase();
}

/**
 * Clave de identidad física para un lote de origen en backend.
 * Permite reconocer que varios documentos internos de Firestore corresponden
 * al mismo lote físico (mismo SKU, código normalizado, elaboración y vencimiento).
 */
function physicalSourceLotKey(lot) {
  if (!lot) return '';
  const productId = String(lot.productId || '').trim();
  const code = normalizeLotCode(lot.lotCode);
  const manufacturedOn = String(lot.manufacturedOn || '').trim();
  const expiresOn = String(lot.expiresOn || '').trim();
  if (productId && code && manufacturedOn && expiresOn) {
    return `phys:${productId}|${code}|${manufacturedOn}|${expiresOn}`;
  }
  return `id:${lot.id}`;
}

function formatOriginLabel(lot, fallbackId) {
  if (!lot) return String(fallbackId || '');
  const code = String(lot.lotCode || fallbackId || '').trim();
  const dates = [
    lot.manufacturedOn ? `elab. ${lot.manufacturedOn}` : '',
    lot.expiresOn ? `vence ${lot.expiresOn}` : '',
  ].filter(Boolean).join(', ');
  return dates ? `${code} (${dates})` : code;
}

/**
 * Evalúa en el servidor si una continuación de lote terminado es físicamente compatible
 * con todos los documentos históricos existentes para ese (productId, lotCode).
 * Acepta subconjuntos compatibles de los orígenes históricos y múltiples documentos
 * internos del mismo lote físico; rechaza orígenes incompatibles o historiales contradictorios.
 */
function validateContinuationServer({
  sameCodeLots,
  sourceLotsById,
  selectedSourceLots,
  destination,
  targetProduct,
  sourceProduct,
  processType,
  currentBatchId,
  previousBatchesById,
}) {
  if (!Array.isArray(sameCodeLots) || sameCodeLots.length === 0) {
    return { ok: false, error: 'El lote que intentas continuar ya no existe. Revisa el código.' };
  }
  const primary = sameCodeLots[0];

  for (const previous of sameCodeLots) {
    const eligible = previous.processingBatchId
      && previous.processingBatchId !== currentBatchId
      && previous.processingDestinationKind === 'finished'
      && !previous.derivedReturn
      && !previous.processingRepackId
      && !previous.legacy
      && !previous.quarantined
      && previous.unitType === targetProduct.unitType
      && previous.manufacturedOn
      && previous.expiresOn;
    if (!eligible) {
      return { ok: false, error: 'El código pertenece a un lote que no es compatible con una continuación de sacheteado.' };
    }

    const previousBatch = previousBatchesById.get(previous.processingBatchId);
    if (!previousBatch || previousBatch.processType !== processType || previousBatch.sourceProductId !== sourceProduct.id) {
      return { ok: false, error: 'El tipo de elaboración o el producto de origen no coincide con el lote físico existente.' };
    }

    if (previous.lotCode !== primary.lotCode) {
      return { ok: false, error: 'Los registros históricos de este lote tienen variantes de código contradictorias. Se requiere revisión de Administración.' };
    }

    if (previous.manufacturedOn !== primary.manufacturedOn || previous.expiresOn !== primary.expiresOn) {
      return { ok: false, error: 'Los registros históricos de este lote tienen fechas contradictorias. Se requiere revisión de Administración.' };
    }

    if (previous.manufacturedOn !== destination.manufacturedOn) {
      return {
        ok: false,
        error: `La fecha de elaboración no coincide con el lote físico existente. Lote ${previous.lotCode}: registrada ${previous.manufacturedOn}; ingresada ${destination.manufacturedOn}. Verifica la etiqueta. [CONTINUE_LOT:${destination.id}]`,
      };
    }

    if (previous.expiresOn !== destination.expiresOn) {
      return {
        ok: false,
        error: `El vencimiento no coincide con el lote físico existente. Lote ${previous.lotCode}: registrado ${previous.expiresOn}; ingresado ${destination.expiresOn}. Verifica la etiqueta. [CONTINUE_LOT:${destination.id}]`,
      };
    }
  }

  const historicalOriginKeys = new Set();
  const historicalLabels = [];
  const seenHistoricalLabels = new Set();

  for (const previous of sameCodeLots) {
    const prevIds = (Array.isArray(previous.processingSourceLotIds) && previous.processingSourceLotIds.length > 0)
      ? previous.processingSourceLotIds
      : (Array.isArray(previous.processingSourceAllocations) ? previous.processingSourceAllocations.map(a => a.sourceLotId).filter(Boolean) : []);
    if (prevIds.length === 0) {
      return { ok: false, error: 'Los registros históricos de este lote carecen de lotes fuente trazables. Se requiere revisión de Administración.' };
    }
    for (const srcId of prevIds) {
      const lotDoc = sourceLotsById.get(srcId);
      const key = lotDoc ? physicalSourceLotKey(lotDoc) : `id:${srcId}`;
      historicalOriginKeys.add(key);
      if (!seenHistoricalLabels.has(key)) {
        seenHistoricalLabels.add(key);
        const alloc = Array.isArray(previous.processingSourceAllocations)
          ? previous.processingSourceAllocations.find(a => a.sourceLotId === srcId)
          : null;
        historicalLabels.push(formatOriginLabel(lotDoc, alloc?.sourceLotCode || srcId));
      }
    }
  }

  if (!Array.isArray(selectedSourceLots) || selectedSourceLots.length === 0) {
    return { ok: false, error: 'Se requiere al menos un lote fuente válido para continuar el lote físico existente.' };
  }

  const unexpected = [];
  for (const selLot of selectedSourceLots) {
    const key = physicalSourceLotKey(selLot);
    if (!historicalOriginKeys.has(key)) {
      unexpected.push(formatOriginLabel(selLot, selLot.id));
    }
  }

  if (unexpected.length > 0) {
    return {
      ok: false,
      error: `El lote fuente seleccionado (${unexpected.join(', ')}) pertenece a un origen diferente al registrado en ${primary.lotCode} (origen histórico: ${historicalLabels.join(', ')}). Revisa la etiqueta o utiliza un nuevo código de lote terminado.`,
    };
  }

  if (!destination.continuePhysicalLot) {
    return {
      ok: false,
      error: `El código ya existe. Confirma que esta producción continúa el mismo lote físico. [CONTINUE_LOT:${destination.id}]`,
    };
  }

  return { ok: true, canonicalLotCode: primary.lotCode };
}

module.exports = {
  normalizeLotCode,
  physicalSourceLotKey,
  validateContinuationServer,
};
