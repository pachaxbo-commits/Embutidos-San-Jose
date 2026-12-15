# Identidad física, continuación de lotes y compatibilidad de elaboraciones (Sacheteado / Porcionado)

Este documento define las reglas estructurales vigentes en `Embutidos San José` para evitar bloqueos por identificadores técnicos y prevenir selecciones incompatibles de producto terminado.

## 1. Identidad física de un lote fuente vs. documentos internos de Firestore

Un mismo lote físico producido en planta puede estar representado por **más de un documento interno** en `distLots` (por ejemplo: un ingreso inicial `intake_A`, una rectificación o aumento de ingreso `intake_B`, o un saldo reingresado).

La identidad física de un lote fuente se calcula en:
- Frontend: `physicalSourceLotKey()` en `src/modules/distribution/domain/processingContinuation.ts`
- Backend: `physicalSourceLotKey()` en `functions/processing-continuation.cjs`

Regla:
- Si el lote cuenta con `productId`, `lotCode` normalizado (`trim().toUpperCase()`), `manufacturedOn` y `expiresOn` válidos, su clave física es `phys:<productId>|<LOT_CODE>|<manufacturedOn>|<expiresOn>`.
- Si carece de fechas o código trazable, utiliza su identificador técnico `id:<lot.id>` para impedir falsas coincidencias.
- Dos productos distintos que compartan el mismo código visible (por ejemplo `041226` en Tocino y en Chorizo Crudo) nunca colisionan porque `productId` forma parte de la clave física.

## 2. Reglas de continuación de lotes físicos existentes

Evaluado en `evaluateLotContinuation()` (UI y validación previa) y `validateContinuationServer()` (`confirmProcessingBatch` en `functions/operations.cjs`):

1. **Consistencia histórica obligatoria:** Todos los documentos `finished` previos con el mismo `(productId, lotCode)` deben coincidir en `lotCode`, `manufacturedOn`, `expiresOn`, `sourceProductId`, `unitType` y pertenecer a procesos primarios de transformación desde granel compatibles (`bagging` / `Sacheteado y embolsado` y `portioning` / `Porcionado` son compatibles entre sí; `repackaging` / `Reenvasado` sigue siendo incompatible). La UI consulta las elaboraciones referenciadas bajo demanda y aplica exactamente las mismas reglas de paridad que el servidor antes del envío, conservando marcada la casilla de confirmación salvo que cambie la identidad del destino o lote de origen (mostrando aviso explícito cuando ocurra).
2. **Protección contra ambigüedad de origen (`ambiguous_origin`):** Aunque dos documentos internos de materia prima compartan `(productId, lotCode, manufacturedOn, expiresOn)`, el sistema **no** los agrupa ni los continúa automáticamente si difieren en procedencia (`intake`, `processing:<batchId>`, `quarantine_resolved`, `repack`) o en `productionCost` histórico. En esos casos exige revisión explícita de Administración.
3. **Validación de origen por subconjunto físico (`selectedOrigins ⊆ historicalOrigins`):**
   - La elaboración nueva **no** exige volver a seleccionar lotes históricos que ya se encuentran agotados (`stock = 0`).
   - La elaboración nueva **sí** exige que todo lote fuente seleccionado en la nueva operación pertenezca al conjunto de orígenes físicos registrados para ese lote terminado.
   - Si existe un nuevo documento interno de inventario correspondiente al mismo lote físico (`phys:...` idéntico y misma procedencia y costo histórico), se reconoce automáticamente como compatible.
   - Si el usuario selecciona un lote fuente cuyo origen físico no pertenece al historial del lote terminado, la operación se rechaza tanto en el paso 2 de la UI como en el servidor, indicando explícitamente origen esperado vs. seleccionado.
4. **Trazabilidad independiente por incorporación:** Cada continuación confirmada genera su propio documento `distLots` con sus lotes fuente reales consumidos, cantidades, pesos físicos, costos históricos y fecha `packagedOn` (que puede ser posterior al primer embolsado sin modificar elaboraciones previas). Las fechas `manufacturedOn` y `expiresOn` heredadas del lote terminado permanecen protegidas contra cambios accidentales.

## 3. Compatibilidad entre materia prima y productos terminados

Evaluado en `evaluateProductCompatibility()` (`src/modules/distribution/domain/processingCompatibility.ts` y `functions/processing-compatibility.cjs`):

- **Capa 1 — Configuración explícita en catálogo (`distProducts.processingConfig`):**
  Administración puede vincular desde **Productos** el `sourceProductId` (o `allowedSourceProductIds`), `allowedProcessTypes` (`bagging` / `portioning`), `thermalState`, `flavorProfile` y `smoked`. Si existe configuración explícita, tanto el selector como el servidor la hacen cumplir estrictamente.
- **Capa 2 — Guardias de seguridad estructurales (solo sobre `processingConfig` y `product.name`, nunca sobre `product.id`):**
  Impide transformaciones inválidas incluso en productos todavía sin `processingConfig` explícito:
  - Bloquea `crudo` -> `precocido` o `cocido` en Sacheteado/Porcionado.
  - Bloquea `picante` <-> `normal` dentro de la misma familia.
  - Bloquea `ahumado` <-> `no ahumado` incompatible y línea `ECONÓMICO` <-> estándar.
  - Bloquea cruces entre familias distintas (`chorizo`, `salchicha`, `mortadela`, `jamón`, `tocino`, `paté`, `costillas`, `enrollado`) o subvariedades (`parrillero` vs `freír/tarateño`, `primavera` vs `jamonada`, `coctelera` vs `para el agua` vs `clásico` incluyendo `Salchicha tipo VIENA Granel 1` -> `clásico`), así como SKU no elaborables (`TRANSPORTE - ENVIOS`).
- **Nota crítica de identificador técnico:** Nunca se inspeccionan tokens del `id` del documento (`sku-chorizo-parrillero-precocido-picante-gra-mwyv7q81` contiene `precocido` en el ID aunque el producto es `Chorizo parrillero CRUDO PICANTE granel`).

## 4. Matriz del catálogo auditado (`sanjose` al 09/12/2026)

### A. Relaciones inequívocas (validadas por familia/variedad y operación histórica)
- `Chorizo parrillero CRUDO Granel` -> `Sachet Chorizo parrillero criollo CRUDO 1kg`, `Sachet Chorizo parrillero criollo CRUDO 500g`.
- `Chorizo parrillero CRUDO PICANTE granel` -> `Sachet Chorizo parrillero criollo CRUDO PICANTE 1kg`, `Sachet Chorizo parrillero criollo CRUDO PICANTE 500 GR`.
- `Chorizo Parrillero criollo crudo ECONÓMICO a granel` -> `Sachet Chorizo parrillero Criollo crudo ECONÓMICO 1 Kg.`, `Sachet Chorizo parrillero Criollo crudo ECONÓMICO 500 gr`.
- `Chorizo de FREIR a granel` -> `Sachet Chorizo de freír tipo TARATEÑO 1KG`, `Sachet Chorizo de freír tipo TARATEÑO 500G`.
- `Chorizo parrillero PRECOCIDO ahumado Granel` -> `Sachet Chorizo parrillero PRECOCIDO ahumado 500 gr`.
- `Chorizo parrillero PRECOCIDO ahumado PICANTE granel` -> `Sachet Chorizo parrillero PRECOCIDO ahumado PICANTE 500 gr`.
- `JAMON de cerdo Granel` -> `SACHET JAMON DE CERDO`, `Jamon de cerdo PORCIONADO 1Kg`, `Jamon de cerdo PORCIONADA de 0.5 kg`.
- `Mortadela PRIMAVERA Granel` -> `Sachet Mortadela PRIMAVERA`, `Mortadela primavera PORCIONADO 1Kg`.
- `Mortadela JAMONADA Granel` -> `Sachet Mortadela JAMONADA`, `Mortadela jamonada PORCIONADO 1 KG`, `Mortadela jamonada PORCIONADA de 0.5 KG`.
- `Salchicha tipo VIENA Granel 1` -> `Sachet Salchicha tipo VIENA clásico 320 gr. Aprox`, `Sachet Salchicha tipo Viena Clásico 420 gr`.
- `Salchicha tipo Viena COCTELERA a granel` -> `Sachet Salchicha tipo Viena COCTELERA 500 gr`.
- `Salchicha tipo VIENA para el AGUA` -> `Sachet Salchicha tipo Viena para el agua EXTRALARGO (650 gr aprox. )`, `Sachet Salchicha tipo Viena para el agua PEQUEÑO (280 gr aprox.)`.
- `Tocino ahumado granel` -> `SACHET TOCINO ahumado 140 gr`, `Sachet Tocino ahumado de 0.5 Kg`, `Sachet Tocino ahumado de 1 kg`.

### B. Relaciones incompatibles bloqueadas
- Cualquier `CRUDO` -> cualquier `PRECOCIDO` o `COCIDO`.
- Cualquier `PICANTE` <-> presentación regular sin picante.
- Cualquier línea `ECONÓMICO` <-> presentación estándar.
- Cruces entre familias o subvariedades (`PRIMAVERA` <-> `JAMONADA`, `PARRILLERO` <-> `FREÍR/TARATEÑO`, `COCTELERA` <-> `PARA EL AGUA`).

### C. Productos terminados/especiales pendientes de vínculo explícito o no originados en sachetado desde catálogo actual
- `Salchicha tipo VIENA Granel 2 ECONOMICO` (sin sachet económico en catálogo; pendiente si Administración crea presentación dedicada).
- `COSTILLAS`, `Pate de higado de cerdo 100 gr`, `Pate de higado de cerdo 200 gr`, `Sachet Enrollado de cerdo` (sin SKU a granel propio registrado en el catálogo; si en el futuro se elaboran desde granel, vincular vía `processingConfig` en **Productos**).
- `TRANSPORTE - ENVIOS` (SKU de servicio, bloqueado como destino).
