import React from 'react'
import { createRoot } from 'react-dom/client'
import '../src/index.css'
import { ExpensesView } from '../src/modules/distribution/views/ExpensesView'
import { generateClosurePdf } from '../src/modules/distribution/data/distributionDocumentPrintService'
import type { DistClosure, DistClosureProductRow } from '../src/modules/distribution/types'
import type { DistributionData } from '../src/modules/distribution/state/useDistributionStore'

const session = {
  restaurantId: 'synthetic-san-jose', restaurantName: 'Embutidos San José', uid: 'qa-chofer', userName: 'Chofer QA',
  role: 'distributor' as const, routeId: 'route-qa', can: () => true, dayKeys: ['2026-12-02'], setDayKeys: () => {},
}
const data = {
  routes: [{ id: 'route-qa', name: 'Ruta de prueba', active: true }], expenses: [], expenseCategories: [], expenseGroups: [],
} as unknown as DistributionData

const products = (count: number): DistClosureProductRow[] => Array.from({ length: count }, (_, index) => ({
  productId: `qa-product-${index + 1}`, productName: `Producto sintético ${String(index + 1).padStart(2, '0')}`,
  unitType: 'unit', initialDispatch: 20, additions: 0, totalLoaded: 20, sold: 12, courtesy: 0, expectedReturn: 8,
  actualReturn: 8, returnMerma: 0, returnWaste: 0, shortage: 0, overage: 0,
}))

const closure = (productCount: number): DistClosure => ({
  id: `qa-closure-${productCount}`, restaurantId: 'synthetic-san-jose', createdAt: '2026-12-02T12:00:00.000Z', updatedAt: '2026-12-02T12:30:00.000Z',
  dispatchId: 'qa-dispatch', routeId: 'route-qa', routeName: 'Ruta de prueba', distributorUid: 'qa-chofer', distributorName: 'Chofer QA',
  status: 'closed', products: products(productCount), cashSales: 1560, qrSales: 470, creditGenerated: 230, cashCollections: 85, qrCollections: 40,
  cashExpenses: 125, expectedCash: 1520, physicalCashDeclared: productCount === 10 ? 1530 : 1510, cashDifference: productCount === 10 ? 10 : -10, closedBy: 'qa-admin',
  warehouseResponsibleName: 'Almacén QA', note: productCount === 32
    ? `Observación sintética para forzar continuación: ${'Revisión del registro, soporte documental, conciliación e identificación de responsables. '.repeat(30)}`
    : 'Documento sintético para revisión visual; no corresponde a una operación real.',
})

declare global { interface Window { generatedClosurePdfBase64?: string } }

createRoot(document.getElementById('root')!).render(<>
  <ExpensesView session={session} data={data}/>
  <aside className="fixed bottom-3 right-3 z-50 flex gap-2 rounded-lg bg-white p-2 shadow">
    {[0, 10, 20, 32].map(count => <button key={count} id={`pdf-${count}`} className="rounded bg-slate-800 px-3 py-2 text-xs font-bold text-white" onClick={async () => {
      const doc = await generateClosurePdf(closure(count))
      window.generatedClosurePdfBase64 = doc.output('datauristring').split(',')[1]
      document.body.dataset.pdfReady = String(count)
    }}>PDF {count}</button>)}
  </aside>
</>)
