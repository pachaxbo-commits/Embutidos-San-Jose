# Integridad financiera de San José

## Fuentes y relaciones

| Hecho | Fuente e identidad | Fecha y efectos |
| --- | --- | --- |
| Venta y detalle | `distSales.id`, líneas, asignaciones de lote y `effectiveSnapshot` | `dayKey` efectivo. Reconoce ingreso y costo histórico de lo entregado. El desglose efectivo/QR/crédito separa dinero y cartera. Una cortesía se valora como gasto físico. |
| Crédito y cobro | `distReceivables.id`; `distCollections.receivableId`; ajustes vinculados | La fecha de venta origina cartera. La fecha del cobro rige el flujo. El cobro reduce la obligación sin generar otra venta. Para cortes históricos, usar la cartera a la fecha de corte. |
| Compra y obligación | `distExpenses.id`, `distPayables.purchaseExpenseId`, líneas de compra | La compra se registra por su fecha efectiva. Sus líneas contienen cantidad, unidad, precio, total y merma. La obligación refleja el importe vigente menos el pago acumulado. |
| Pago inicial y abonos | `distSupplierPayments.payableId` y asiento vinculado en `distExpenses` | El pago inicial está representado en los medios del egreso de compra. El abono posterior aparece como `supplier_payment` por su fecha efectiva. La deuda disminuye; el pago genera una sola salida y conserva la caja que lo financió. |
| Despacho y cierre | `distClosures.dispatchId`, referencias de las operaciones de ruta | Distinguir día operativo del despacho, fechas de las operaciones y momento del cierre. El arqueo compara efectivo físico esperado y declarado. La responsabilidad de la compra, el operador y la caja son atributos distintos. |
| Inventario y lotes | Movimientos, asignaciones, lotes y referencias a venta, despacho, cierre o elaboración | La cantidad física se concilia con movimientos vigentes. La valoración congelada de venta procede de sus líneas y asignaciones históricas. El precio de catálogo actual no es una fuente de costo histórico. |
| Elaboración y porcionado | Lotes fuente, movimientos de consumo y producto terminado, asignaciones y costo de materiales | Seguir el costo histórico del lote hasta la salida que lo reconoce. El peso adicional entregado en ventas se incluye en su costo de venta. |
| Cambios y devoluciones | `distClaims.saleId`, reemplazo, devolución, condición de reembolso y caja responsable | El efecto económico y la liquidación de dinero se determinan por separado. La clasificación contable respeta la disposición de cuarentena y el costo histórico. |
| Cortesías, pérdidas y ajustes | Ventas de cortesía y movimientos vinculados; `physicalLoss.ts` para pérdidas | La cortesía vinculada se reconoce una vez. La pérdida requiere un tipo o clasificación física válida. Reservas, ajustes administrativos, cuarentena pendiente y transferencias internas conservan su trazabilidad. |
| Anulación, rectificación y compensación | Identificadores de operación y documentos de origen, instantáneas efectivas y marcas de reversión | Mantener historia y vínculo explícito. Separar vigencia económica del cobro original y su reembolso cuando ambos ocurrieron. |

`createdAt` conserva el registro técnico. Preferir la fecha efectiva persistida en `dayKey`; para registros de reportes sin esa fecha, convertir el sello a `America/La_Paz`. Aplicar los mismos límites de período a todos los componentes. Un pago de diciembre de una compra de noviembre pertenece al flujo de diciembre y al saldo acumulado de esa obligación.

## Agregaciones

- `expenseAccounting.ts`: salidas efectivas por medio de pago desde el libro de Egresos. Los documentos de obligación y los recibos de proveedor permiten conciliar este libro; sumarlos nuevamente duplicaría dinero.
- `reportExports.ts`: Movimiento de efectivo reconcilia cobros de ventas, cobros originales de ventas anuladas, cartera, reembolsos realizados y salidas pagadas. Panel, PDF y Excel consumen las mismas filas. Los totales de compras nominales y pagos se muestran por separado.
- `operatingResult.ts` y `productProfit.ts`: ventas netas, costo histórico de lo vendido, margen y resultado económico. Las compras de materia prima aparecen con fines informativos cuando el costo se reconoce al vender, y los abonos a proveedores se excluyen de gastos económicos.
- `physicalLoss.ts` y `reportMovementScope.ts`: distinguen pérdida física confirmada y atribución por vínculos de venta o despacho. Los movimientos sin atribución comprobable se conservan en el consolidado y requieren atención para un desglose por responsable.
- Un costo desconocido deja el indicador incompleto. Un costo histórico cero solo es admisible si está almacenado explícitamente. Un asiento de subtotal exportado no es un movimiento económico.
- Cuando se investiga una diferencia, comparar identidad, documento de origen, caja, medio, fecha efectiva y estado. Una coincidencia de importe o proveedor requiere evidencia adicional.

## Validación y publicación

Ejecutar `npm ci`, `npm run typecheck` y `npm run test:financial-integrity`. El workflow de GitHub ejecuta las mismas validaciones. Para cambios transaccionales, ejecutar además en un proyecto demo las pruebas pertinentes de compras, abonos, devoluciones, concurrencia y cierres. Usar fechas límite de Bolivia, estados pendientes/anulados y casos de múltiples responsables en una misma ruta. Comparar panel, detalle y exportaciones; para cambios de PDF, comprobar también la presentación. El workflow aún requiere configuración de protección de rama para convertir su resultado en un requisito de fusión.

Antes de agregar un cálculo financiero, localizar la fuente compartida y agregar una regresión de equivalencia para los consumidores pertinentes. Los agentes de desarrollo deben documentar las relaciones económicas y los cambios de importe antes/después con datos sintéticos y, cuando corresponda, con una conciliación de solo lectura. Mantener contabilidad real y diagnóstico separados del repositorio.

## Diagnóstico local

`npm run audit:financial -- <snapshot.json> <desde> <hasta>` lee una extracción JSON autorizada, calcula totales y devuelve JSON por salida estándar. El archivo debe ser un arreglo con un objeto por período exacto, con `from`, `to` y colecciones `distExpenses`, `distPayables`, `distSupplierPayments`, `distSales`, `distCollections`, `distClaims`, `distStockMovements`, `distClosures` y `distReceivables`, cada fila con su `id`. Extraer con límites explícitos y guardar localmente fuera de Git. La herramienta no contacta Production.

Los cruces que requieren otra ventana se señalan para revisión. Una obligación o crédito puede ser anterior al período y el pago posterior; la ausencia en la extracción no prueba que el documento sea huérfano. Una diferencia de arqueo declarada tampoco prueba un defecto. Verificar ambos casos contra el origen y contra las rectificaciones antes de proponer cambios.
