import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SellView } from '../src/modules/distribution/views/SellView'

const routeId = 'route-late-sale-qa'
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const yesterdayDate = new Date(`${today}T12:00:00-04:00`); yesterdayDate.setDate(yesterdayDate.getDate() - 1)
const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit' }).format(yesterdayDate)
const products = Array.from({ length: 12 }, (_, index) => ({ id: `qa-product-${index + 1}`, name: `Producto QA ${index + 1}`, unitType: 'unit' as const, category: 'Prueba', active: true, referencePrice: 10, description: '' }))
const dispatch = { id: 'dispatch-late-sale-qa', routeId, routeName: 'Ruta sintética', distributorUid: 'driver-qa', distributorName: 'Chofer QA', warehouseId: 'central', status: 'open' as const, dayKey: yesterday, createdAt: `${yesterday}T12:00:00-04:00`, lines: products.map(product => ({ productId: product.id, productName: product.name, unitType: product.unitType, quantity: 20 })), additions: [] }
const sameDayDispatch = { ...dispatch, id: 'dispatch-today-qa', dayKey: today, createdAt: new Date().toISOString() }
const data = { products, balances: products.map(product => ({ id: `route__${routeId}__${product.id}`, locationKind: 'route' as const, routeId, productId: product.id, productName: product.name, unitType: 'unit' as const, quantity: 20 })), routes: [{ id: routeId, name: 'Ruta sintética' }], openDispatches: [dispatch], sales: [], customers: [], creditStatus: [], creditOverrides: [], supportSettings: { companyName: 'Embutidos San José', creditBlockDays: 7 }, operations: [], closures: [], lots: [], movements: [], claims: [], collections: [], expenses: [], receivables: [] }
const session = { uid: 'driver-qa', userName: 'Chofer QA', role: 'distributor' as const, routeId, restaurantName: 'Embutidos San José', dayKeys: [today], setDayKeys() {}, can: () => true }
function App() {
  const [old, setOld] = useState(!new URLSearchParams(window.location.search).has('today'))
  return <><button type="button" onClick={() => setOld(value => !value)}>{old ? 'Usar despacho de hoy' : 'Usar despacho anterior'}</button><SellView session={session as never} data={{ ...data, openDispatches: [old ? dispatch : sameDayDispatch] } as never} /></>
}
createRoot(document.getElementById('root')!).render(<App />)
