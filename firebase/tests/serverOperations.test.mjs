// All writes are confined to local emulators. Never point this suite at production.
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {initializeTestEnvironment,assertFails} from '@firebase/rules-unit-testing'
import {collection,getDocs,getDoc,doc,setDoc,writeBatch} from 'firebase/firestore'
const req=createRequire(new URL('../../functions/package.json',import.meta.url))
process.env.FIRESTORE_EMULATOR_HOST='127.0.0.1:8085'
process.env.FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9095'
const {initializeApp}=req('firebase-admin/app'),{getFirestore}=req('firebase-admin/firestore')
const {getAuth}=req('firebase-admin/auth')
const {processCommand,dayKey}=req('./operations.cjs')
const {prepareCleanDelivery,executeCleanDelivery}=req('./maintenance.cjs')
const projectId='demo-pachax-audit',adminApp=initializeApp({projectId},'qa-operations'),db=getFirestore(adminApp),adminAuth=getAuth(adminApp),root=db.doc('restaurants/sanjose')
const env=await initializeTestEnvironment({projectId,firestore:{host:'127.0.0.1',port:8085,rules:fs.readFileSync('firebase/firestore.rules','utf8')}})
const prefix=`q${Date.now().toString(36)}`,pid=`${prefix}-p`,pid2=`${prefix}-p2`,pid3=`${prefix}-p3`,pid4=`${prefix}-p4`,route=`${prefix}-route`,wh=`${prefix}-wh`,cust=`${prefix}-customer`,old=`${prefix}-overdue`,admin=`${prefix}-admin`,seller=`${prefix}-seller`,warehouse=`${prefix}-warehouse`
let checks=0
const ok=(v,msg)=>{assert(v,msg);checks++;console.log('PASS',msg)}
const read=async(col,id)=>(await root.collection(col).doc(id).get()).data()
async function command(actor,type,payload,expect='confirmed'){
 const id=`${prefix}-${type}-${Math.random().toString(36).slice(2)}`
 await setDoc(doc(env.authenticatedContext(actor).firestore(),'restaurants','sanjose','distOperations',id),{id,restaurantId:'sanjose',createdBy:actor,createdAt:new Date().toISOString(),type,payload,status:'queued'})
 // The emulator trigger is the production entrypoint. Poll only the resulting record.
 const until=Date.now()+60000;let op
 while(Date.now()<until){op=await read('distOperations',id);if(op.status!=='queued')break;await new Promise(r=>setTimeout(r,100))}
 assert.equal(op.status,expect,`${type}: ${op.error||'sin procesar'}`);return {...op,id}
}
try {
 await adminAuth.createUser({uid:admin,email:`${prefix}-admin@example.test`,password:'Inicial123'})
 const passwordTarget=`${prefix}-password-target`
 await adminAuth.createUser({uid:passwordTarget,email:`${prefix}-target@example.test`,password:'Inicial123'})
 await root.collection('members').doc(admin).set({role:'admin',active:true,displayName:'QA administración'})
 await root.collection('members').doc(passwordTarget).set({role:'distributor',active:true,routeId:route,displayName:'QA contraseña'})
 await root.collection('members').doc(seller).set({role:'distributor',active:true,routeId:route,displayName:'QA vendedor'})
 await root.collection('members').doc(warehouse).set({role:'warehouse',active:true,warehouseId:wh,displayName:'QA almacén'})
 await root.collection('distWarehouses').doc(wh).set({id:wh,restaurantId:'sanjose',name:'QA interno',active:true})
 for(const [id,price,cost] of [[pid,10,5],[pid2,8,3],[pid3,6,2],[pid4,12,7]])await root.collection('distProducts').doc(id).set({id,restaurantId:'sanjose',name:id,unitType:'kg',active:true,referencePrice:price,productionCost:cost})
 for(const id of [cust,old])await root.collection('distCustomers').doc(id).set({id,restaurantId:'sanjose',name:id,identityNumber:id===cust?'6543210':'6543211',customerCode:id===cust?'6543210':'6543211',active:true,createdAt:new Date().toISOString(),createdBy:admin})
 await root.collection('distReceivables').doc(`${prefix}-old`).set({id:`${prefix}-old`,restaurantId:'sanjose',customerId:old,routeId:route,originalAmount:5,paidAmount:0,balance:5,createdAt:new Date(Date.now()-8*86400000).toISOString()})
 const date=(days)=>dayKey(new Date(Date.now()+days*86400000))
 const intake=await command(admin,'intake',{lines:[{productId:pid,quantity:10,lotCode:'FUTURO',manufacturedOn:date(-10),expiresOn:date(30)},{productId:pid,quantity:2,lotCode:'PRIMERO',manufacturedOn:date(-10),expiresOn:date(5)},{productId:pid,quantity:4,lotCode:'VENCIDO',manufacturedOn:date(-10),expiresOn:date(-1)},{productId:pid2,quantity:4,lotCode:'REEMPLAZO',manufacturedOn:date(-10),expiresOn:date(30)},{productId:pid4,quantity:2,lotCode:'CAMBIOS',manufacturedOn:date(-10),expiresOn:date(30)}],note:'QA'})
 ok((await read('distBalances',`central__${pid}`)).quantity===16,'ingreso por lotes suma stock físico')
 const intakeMovements=await root.collection('distStockMovements').where('productId','==',pid).get()
 ok(intakeMovements.docs.some(entry=>entry.data().type==='intake'&&entry.data().responsibleRole==='admin'&&entry.data().responsibleName==='QA administración'),'historial de ingreso conserva rol y nombre del usuario')
 await command(admin,'updateLot',{lotId:`${intake.id}__0`,lotCode:'FUTURO-EDITADO',manufacturedOn:date(-9),expiresOn:date(31),productionCost:5,reason:'Corrección QA',explicitConfirmation:true,evidenceNote:'Se verificó físicamente la etiqueta del lote QA.'})
 ok((await read('distLots',`${intake.id}__0`)).lotCode==='FUTURO-EDITADO'&&!(await root.collection('distLotHistory').where('lotId','==',`${intake.id}__0`).get()).empty,'edición de lote conserva historial anterior y nuevo')
 await command(admin,'adjustment',{warehouseId:'central',line:{productId:pid,quantity:-1},note:'Merma técnica QA'})
 ok((await read('distBalances',`central__${pid}`)).quantity===15,'ajuste negativo descuenta stock y queda auditado')
 await command(admin,'deleteProduct',{productId:pid},'rejected');checks++
 const deletedProduct=await command(admin,'deleteProduct',{productId:pid3})
 ok(deletedProduct.result.deleted==true&&(await read('distProducts',pid3)).deleted===true,'eliminación de producto exige stock cero y conserva marca de auditoría')
 const expense=await command(seller,'expense',{concept:'Combustible',amount:15,routeId:route,routeName:'QA ruta'})
 ok(expense.result.affectsOperatingResult===true&&expense.result.economicType==='operating_expense','egreso de distribuidor mantiene el tipo de gasto operativo por defecto')
 const productionPurchase=await command(admin,'expense',{concept:'Carne QA',amount:100,group:'production_input',categoryId:'production_input-1',economicType:'production_input',paymentMethod:'cash',routeId:'administracion',routeName:'Administración'})
 ok(productionPurchase.result.economicType==='production_input'&&productionPurchase.result.affectsOperatingResult===false&&productionPurchase.result.paymentMethod==='cash','materia prima no resta al resultado y conserva la salida de caja')
 await command(seller,'expense',{concept:'Materia prima no autorizada',amount:10,group:'production_input',categoryId:'production_input-1',economicType:'production_input',routeId:route,routeName:'QA ruta'},'rejected')
 await command(admin,'deleteExpense',{expenseId:expense.id,reason:'Duplicado de prueba'})
 ok((await read('distExpenses',expense.id)).voided===true&&(await read('distExpenses',expense.id)).voidReason==='Duplicado de prueba','egreso anulado conserva motivo para excluirlo de totales y reportes')
 const expenseCategoryId=`${prefix}-category`
 const expenseCategory=await command(admin,'saveExpenseCategory',{categoryId:expenseCategoryId,group:'administration',name:'Servicios QA',active:true,order:1})
 ok(expenseCategory.result.name==='Servicios QA'&&(await read('distExpenseCategories',expenseCategoryId)).active===true,'categorías de egreso se guardan por operación administrativa')
 const oldExpense=await command(seller,'expense',{concept:'Egreso anterior sin categoría',amount:6,routeId:route,routeName:'QA ruta'})
 const oldExpenseDoc=await read('distExpenses',oldExpense.id)
 const sellerOperationsDb=env.authenticatedContext(seller).firestore()
 await assertFails(setDoc(doc(sellerOperationsDb,'restaurants','sanjose','distOperations',`${prefix}-classify-forbidden`),{id:`${prefix}-classify-forbidden`,restaurantId:'sanjose',createdBy:seller,createdAt:new Date().toISOString(),type:'classifyExpense',payload:{expenseId:oldExpense.id,group:'administration',categoryId:expenseCategoryId,affectsOperatingResult:false},status:'queued'}));checks++
 await command(seller,'expense',{concept:'Decisión no autorizada',amount:8,routeId:route,routeName:'QA ruta',affectsOperatingResult:false},'rejected')
 const classifiedExpense=await command(admin,'classifyExpense',{expenseId:oldExpense.id,group:'production_input',categoryId:'production_input-1',economicType:'production_input'})
 ok(classifiedExpense.result.categoryName==='Carne'&&classifiedExpense.result.classificationHistory.length===1,'clasificar egreso histórico conserva categoría e historial')
 ok(classifiedExpense.result.economicType==='production_input'&&classifiedExpense.result.affectsOperatingResult===false&&classifiedExpense.result.classificationHistory[0].next.economicType==='production_input','materia prima queda separada del resultado y auditada con tipo semántico')
 const legacyClassifyId=`${prefix}-legacy-classify-expense`
 const legacyClassify={id:legacyClassifyId,restaurantId:'sanjose',concept:'Carne histórica QA',amount:858,dayKey:'2026-10-15',routeId:'route-norte',routeName:'Zona Norte',registeredByUid:seller,registeredByName:'QA vendedor',paymentMethod:'cash',createdAt:new Date().toISOString()}
 await root.collection('distExpenses').doc(legacyClassifyId).set(legacyClassify)
 const exactLegacyClassify=await command(admin,'classifyExpense',{expenseId:legacyClassifyId,group:'production_input',categoryId:'production_input-1',economicType:'production_input'})
 const exactLegacyDoc=await read('distExpenses',legacyClassifyId),exactLegacyPrevious=exactLegacyDoc.classificationHistory[0].previous
 ok(exactLegacyClassify.status==='confirmed'&&exactLegacyClassify.result.economicType==='production_input'&&exactLegacyClassify.result.group==='production_input'&&exactLegacyClassify.result.categoryName==='Carne'&&exactLegacyClassify.result.affectsOperatingResult===false,'egreso histórico sin clasificación completa termina confirmed como materia prima Carne')
 ok(exactLegacyPrevious.economicType===null&&exactLegacyPrevious.affectsOperatingResult===null&&exactLegacyDoc.classificationHistory[0].next.economicType==='production_input','historial conserva previous y next sin valores undefined')
 ok(['amount','dayKey','routeId','routeName','registeredByUid','registeredByName','paymentMethod'].every(key=>exactLegacyDoc[key]===legacyClassify[key]),'clasificar egreso histórico preserva monto, fecha, origen, responsable y forma de pago')
 const reclassifiedExpense=await command(admin,'classifyExpense',{expenseId:oldExpense.id,group:'indirect',categoryId:'indirect-1',economicType:'operating_expense'})
 ok(reclassifiedExpense.result.classificationHistory.length===2&&reclassifiedExpense.result.classificationHistory[1].previous.economicType==='production_input'&&reclassifiedExpense.result.classificationHistory[1].next.economicType==='operating_expense'&&reclassifiedExpense.result.affectsOperatingResult===true,'cambiar el tipo económico queda en historial y deriva el indicador interno')
 const categoryOnly=await command(admin,'classifyExpense',{expenseId:oldExpense.id,group:'indirect',categoryId:'indirect-2',economicType:'operating_expense'})
 ok(categoryOnly.result.economicType==='operating_expense'&&categoryOnly.result.affectsOperatingResult===true&&categoryOnly.result.categoryName==='Viáticos','cambiar solo la categoría no cambia el tipo económico')
 ok(reclassifiedExpense.result.amount===oldExpenseDoc.amount&&reclassifiedExpense.result.paymentMethod===oldExpenseDoc.paymentMethod&&reclassifiedExpense.result.routeId===oldExpenseDoc.routeId&&reclassifiedExpense.result.dayKey===oldExpenseDoc.dayKey,'reclasificar conserva monto, pago, origen y fecha del egreso')
 const adminExpenseClient=env.authenticatedContext(admin).firestore()
 await assertFails(setDoc(doc(adminExpenseClient,'restaurants','sanjose','distExpenseCategories',`${prefix}-forged`),{id:`${prefix}-forged`,name:'Directa'}));checks++
 await command(admin,'transfer',{from:'central',to:wh,line:{productId:pid,quantity:13},note:''},'rejected')
 ok((await read('distBalances',`central__${pid}`)).quantity===15,'lotes vencidos no se transfieren ni alteran el saldo')
 const transfer=await command(admin,'transfer',{from:'central',to:wh,line:{productId:pid,quantity:4},note:'QA'})
 ok(transfer.result.allocations[0].lotCode==='PRIMERO','FEFO prioriza el vencimiento más próximo')
 const dispatch=await command(warehouse,'dispatch',{warehouseId:wh,routeId:route,routeName:'QA ruta',distributorUid:seller,distributorName:'QA vendedor',lines:[{productId:pid,quantity:3.5}]})
 // Simula cambio de día con la ruta aún abierta, enteramente dentro del emulador.
 await root.collection('distDispatches').doc(dispatch.id).update({dayKey:date(-1)})
 const pendingDaySale=await command(seller,'sale',{sourceLocation:'route',routeId:route,routeName:'QA ruta',dispatchId:dispatch.id,effectiveDayKey:date(-1),lateEntryReason:'Venta del día anterior registrada al recuperar conexión',lines:[{productId:pid,quantity:0.25,actualUnitPrice:10}],cashAmount:2.5,qrAmount:0,creditAmount:0,paymentKind:'cash'})
 const pendingDayDoc=await read('distSales',pendingDaySale.id)
 ok(pendingDayDoc.dayKey===date(-1)&&pendingDayDoc.effectiveDayKey===date(-1)&&pendingDayDoc.createdAt.slice(0,10)===date(0)&&pendingDayDoc.registeredAt===pendingDayDoc.createdAt&&pendingDayDoc.registeredBy===seller&&pendingDayDoc.dispatchId===dispatch.id&&pendingDayDoc.lateEntryReason.includes('día anterior'),'venta pendiente guarda fecha efectiva, registro real, autor, despacho y motivo por separado')
 await command(seller,'sale',{sourceLocation:'route',routeId:route,routeName:'QA ruta',dispatchId:dispatch.id,effectiveDayKey:date(-2),lateEntryReason:'Fecha arbitraria',lines:[{productId:pid,quantity:0.25,actualUnitPrice:10}],cashAmount:2.5,qrAmount:0,creditAmount:0,paymentKind:'cash'},'rejected');checks++
 await command(seller,'sale',{sourceLocation:'route',routeId:route,routeName:'QA ruta',dispatchId:dispatch.id,effectiveDayKey:date(-1),lines:[{productId:pid,quantity:0.25,actualUnitPrice:10}],cashAmount:2.5,qrAmount:0,creditAmount:0,paymentKind:'cash'},'rejected');checks++
 const mondayOnSundayDispatch=await command(seller,'sale',{sourceLocation:'route',routeId:route,routeName:'QA ruta',dispatchId:dispatch.id,effectiveDayKey:date(0),lines:[{productId:pid,quantity:0.25,actualUnitPrice:10}],cashAmount:0,qrAmount:2.5,creditAmount:0,paymentKind:'qr'})
 ok(mondayOnSundayDispatch.result.dayKey===date(0)&&mondayOnSundayDispatch.result.dispatchId===dispatch.id&&mondayOnSundayDispatch.result.qrAmount===2.5,'venta realmente realizada hoy conserva fecha de hoy, pago QR y vínculo al despacho anterior')
 const closedDispatchSales=await root.collection('distSales').where('dispatchId','==',dispatch.id).get()
 ok(closedDispatchSales.docs.some(row=>row.id===pendingDaySale.id)&&closedDispatchSales.docs.some(row=>row.id===mondayOnSundayDispatch.id),'ventas de ambas fechas quedan disponibles para el cierre acumulado por despacho')
 const adminPhysicalSale=await command(admin,'sale',{sourceLocation:'centralWarehouse',routeId:'administracion',routeName:'Administración',lines:[{productId:pid,quantity:1,physicalQuantity:1.125,actualUnitPrice:10}],cashAmount:10,qrAmount:0,creditAmount:0,paymentKind:'cash'})
 const physicalSaleLine=adminPhysicalSale.result.lines[0],physicalSaleMovement=(await root.collection('distStockMovements').where('refId','==',adminPhysicalSale.id).get()).docs.map(row=>row.data()).find(row=>row.type==='sale')
 ok(physicalSaleLine.quantity===1&&physicalSaleLine.physicalQuantity===1.125&&physicalSaleLine.excessWeightQuantity===0.125&&physicalSaleLine.subtotal===10,'venta de Administración cobra 1 kg y registra 1.125 kg entregados físicamente')
 ok(physicalSaleMovement.quantity===1.125&&physicalSaleMovement.chargedQuantity===1&&physicalSaleMovement.excessWeightQuantity===0.125&&(await read('distBalances',`central__${pid}`)).quantity===9.875,'Kardex y stock descuentan el peso físico sin aumentar el importe cobrado')
 const physicalSaleCorrection=await command(admin,'editSale',{saleId:adminPhysicalSale.id,reason:'Ajuste del peso cobrado',lines:[{productId:pid,quantity:1.05,physicalQuantity:1.125,actualUnitPrice:10}],paymentKind:'cash',cashAmount:10.5,qrAmount:0,creditAmount:0})
 const correctedPhysicalSale=await read('distSales',adminPhysicalSale.id)
 ok(correctedPhysicalSale.effectiveSnapshot.lines[0].quantity===1.05&&correctedPhysicalSale.effectiveSnapshot.lines[0].physicalQuantity===1.125&&(await read('distBalances',`central__${pid}`)).quantity===9.875&&physicalSaleCorrection.status==='confirmed','corrección de venta preserva la cantidad física entregada y no duplica stock')
 const base={sourceLocation:'route',routeId:route,routeName:'QA ruta',dispatchId:dispatch.id,customerId:cust,lines:[{productId:pid,quantity:2,actualUnitPrice:10}],cashAmount:0,qrAmount:0,creditAmount:20,paymentKind:'credit'}
 await command(seller,'sale',{...base,lines:[{productId:pid,quantity:1,physicalQuantity:1.1,actualUnitPrice:10}],creditAmount:10},'rejected');checks++
 await command(seller,'sale',{...base,lines:[{productId:pid,quantity:2,actualUnitPrice:9}],creditAmount:18},'rejected');checks++
 const promotional=await command(seller,'sale',{...base,effectiveDayKey:date(-1),lateEntryReason:'Venta QA realizada el día anterior',lines:[{productId:pid,quantity:0.5,actualUnitPrice:9,isPromotional:true}],creditAmount:4.5})
 ok(promotional.result.lines[0].isPromotional===true&&promotional.result.lines[0].referenceUnitPrice===10,'venta promocional conserva precio oficial y precio aplicado')
 const previousCredit=await read('distReceivables',promotional.id)
 ok(previousCredit.dayKey===date(-1)&&previousCredit.sourceDayKey===date(-1),'crédito conserva la fecha efectiva de la venta pendiente')
 await command(seller,'sale',{...base,customerId:old,creditAmount:0,cashAmount:20,paymentKind:'cash'},'rejected');checks++
 const sold=await command(seller,'sale',base)
 ok(sold.result.lines[0].costTotal===10,'venta conserva el costo histórico')
 await processCommand(db,root.collection('distOperations').doc(sold.id))
 ok((await read('distBalances',`route__${route}__${pid}`)).quantity===0.5,'reintento no duplica la venta')
 const laterPayment=await command(seller,'collection',{receivable:{id:sold.id},amount:5,method:'cash'})
 ok(laterPayment.result.dayKey===date(0)&&laterPayment.result.dispatchId===dispatch.id&&laterPayment.result.allocations.some(row=>row.saleId===sold.id),'un cobro posterior conserva su fecha real y se asigna al despacho abierto correspondiente')
 await command(admin,'claim',{kind:'exchange',saleId:sold.id,productId:pid,quantity:1,replacementProductId:pid2,replacementQuantity:1,warehouseId:'central',reason:'Mal envasado',method:'cash'})
 let debt=await read('distReceivables',sold.id)
 const customerDebtsAfterExchange=await root.collection('distReceivables').where('customerId','==',cust).get()
 ok(customerDebtsAfterExchange.docs.reduce((sum,row)=>sum+row.data().balance,0)===17.5&&debt.originalAmount===20&&debt.creditedAmount===2,'cobro FIFO y cambio compensan la cartera sin modificar importes de origen')
 await command(admin,'claim',{kind:'return',saleId:sold.id,productId:pid,quantity:1,warehouseId:'central',reason:'Deteriorado',method:'cash'})
 const customerDebtsAfterReturn=await root.collection('distReceivables').where('customerId','==',cust).get()
 ok(customerDebtsAfterReturn.docs.reduce((sum,row)=>sum+row.data().balance,0)===7.5,'devolución reduce el saldo total restante')
 await command(admin,'claim',{kind:'return',saleId:sold.id,productId:pid,quantity:1,warehouseId:'central',reason:'Repetido',method:'cash'},'rejected');checks++
 const transferExpense=await command(seller,'expense',{concept:'Pago QR combustible',amount:10,routeId:route,routeName:'QA ruta',group:'indirect',categoryId:'indirect-1',categoryName:'Combustible',paymentMethod:'transfer'})
 const oldCashExpense=await command(seller,'expense',{concept:'Gasto histórico efectivo',amount:2,routeId:route,routeName:'QA ruta'})
 ok(transferExpense.result.paymentMethod==='transfer'&&oldCashExpense.result.paymentMethod==='cash'&&oldCashExpense.result.cashPaidAmount===2,'nuevos egresos conservan método y los antiguos se interpretan como efectivo')
 const closeInput={closure:{dispatchId:dispatch.id,products:[{productId:pid,actualReturn:0}],physicalCashDeclared:3},mode:'warehouse'}
 await command(warehouse,'closure',closeInput)
 ok((await read('distBalances',`warehouse__${wh}__${pid}`)).quantity===0.5,'conciliación registra el faltante sin devolver stock inexistente')
 const closed=await command(seller,'closure',{...closeInput,mode:'money'})
 assert.equal(closed.result.expectedCash,5.5,`cierre acumulado incluye ventas posteriores (cashSales=${closed.result.cashSales}, cashCollections=${closed.result.cashCollections}, cashExpenses=${closed.result.cashExpenses}, claimCash=${closed.result.claimCash})`);checks++
 assert.equal(closed.result.cashDifference,-2.5,'el cierre concilia el efectivo declarado contra ventas/cobros/egresos');checks++
 await command(seller,'sale',{sourceLocation:'route',routeId:route,routeName:'QA ruta',dispatchId:dispatch.id,effectiveDayKey:date(-1),lateEntryReason:'No debe pasar',lines:[{productId:pid,quantity:0.25,actualUnitPrice:10}],cashAmount:2.5,qrAmount:0,creditAmount:0,paymentKind:'cash'},'rejected');checks++
 const sellerClient=env.authenticatedContext(seller).firestore()
 await assertFails(setDoc(doc(sellerClient,'restaurants','sanjose','distOperations',`${prefix}-forbidden-review`),{id:`${prefix}-forbidden-review`,restaurantId:'sanjose',createdBy:seller,createdAt:new Date().toISOString(),type:'reviewVariance',payload:{closureId:`closure_${dispatch.id}`,reviewed:true},status:'queued'}));checks++
 await command(admin,'reviewVariance',{closureId:`closure_${dispatch.id}`,reviewed:true})
 ok(Boolean((await read('distClosures',`closure_${dispatch.id}`)).varianceReviewedAt),'Administración marca una diferencia histórica como revisada')
 await command(admin,'reviewVariance',{closureId:`closure_${dispatch.id}`,reviewed:false})
 ok(!(await read('distClosures',`closure_${dispatch.id}`)).varianceReviewedAt,'Administración puede devolver la diferencia a pendientes')
 const client=sellerClient
 const adminClient=env.authenticatedContext(admin).firestore()
 await assertFails(setDoc(doc(client,'restaurants','sanjose','distSales',`${prefix}-forged`),{restaurantId:'sanjose',routeId:route}));checks++
 await assertFails(setDoc(doc(client,'restaurants','sanjose','distBalances',`route__${route}__${pid}`),{quantity:999},{merge:true}));checks++
 await assertFails(setDoc(doc(client,'restaurants','sanjose','distOperations',`${prefix}-forged-actor`),{id:`${prefix}-forged-actor`,restaurantId:'sanjose',createdBy:admin,createdAt:new Date().toISOString(),type:'intake',payload:{},status:'queued'}));checks++
 const drafts=[{sourceLocation:'centralWarehouse',routeId:'route-directa',routeName:'Directa',lines:[{productId:pid2,quantity:2,actualUnitPrice:8}],cashAmount:16,qrAmount:0,creditAmount:0,paymentKind:'cash'},{sourceLocation:'centralWarehouse',routeId:'route-directa',routeName:'Directa',lines:[{productId:pid2,quantity:2,actualUnitPrice:8}],cashAmount:16,qrAmount:0,creditAmount:0,paymentKind:'cash'}]
 const concurrent=await Promise.allSettled(drafts.map(p=>command(admin,'sale',p)))
 ok(concurrent.filter(r=>r.status==='fulfilled').length===1,'ventas concurrentes no dejan stock negativo')

 const directSale=await command(admin,'sale',{sourceLocation:'centralWarehouse',routeId:route,routeName:'QA ruta',customerId:cust,lines:[{productId:pid,quantity:1,actualUnitPrice:10}],cashAmount:10,qrAmount:0,creditAmount:0,paymentKind:'cash'})
 ok(directSale.result.routeId==='administracion'&&directSale.result.routeName==='Administración','venta de Administración nunca se atribuye a una zona')
 const dearer=await command(admin,'claim',{kind:'exchange',saleId:directSale.id,productId:pid,quantity:1,replacementProductId:pid4,replacementQuantity:1,warehouseId:'central',reason:'Producto dañado',method:'cash'})
 ok(dearer.result.cashIn===2&&dearer.result.cashOut===0&&dearer.result.sellerUid===admin,'cambio más caro registra cobro y vendedor original')
 const dearerSale=await command(admin,'sale',{sourceLocation:'centralWarehouse',routeId:route,routeName:'QA ruta',customerId:cust,lines:[{productId:pid4,quantity:1,actualUnitPrice:12}],cashAmount:12,qrAmount:0,creditAmount:0,paymentKind:'cash'})
 const cheaper=await command(admin,'claim',{kind:'exchange',saleId:dearerSale.id,productId:pid4,quantity:1,replacementProductId:pid,replacementQuantity:1,warehouseId:'central',reason:'Producto dañado',method:'qr'})
 ok(cheaper.result.qrOut===2&&cheaper.result.cashOut===0,'cambio más barato registra devolución por QR')
 await command(admin,'claim',{kind:'exchange',saleId:directSale.id,productId:pid,quantity:1,replacementProductId:pid4,replacementQuantity:1,warehouseId:'central',reason:'Sin medio de cobro',method:'none'},'rejected');checks++

 await assertFails(setDoc(doc(client,'restaurants','sanjose','distClosures',`closure_${dispatch.id}`),{physicalCashDeclared:999,expectedCash:999},{merge:true}));checks++
 await assertFails(setDoc(doc(client,'restaurants','sanjose','distProducts',pid),{referencePrice:1},{merge:true}));checks++
 await command(admin,'reopen',{closureId:`closure_${dispatch.id}`,reason:'Verificación de prueba'});ok((await read('distDispatches',dispatch.id)).status==='open','reapertura administrativa conserva el retorno recibido')
 const status=await command(seller,'creditStatus',{customerId:old});ok(!!status.result.oldestPendingAt,'consulta de crédito funciona con clientes anteriores')
 const foreignDebtId=`${prefix}-foreign-debt`
 await root.collection('distReceivables').doc(foreignDebtId).set({id:foreignDebtId,restaurantId:'sanjose',customerId:cust,customerName:'Cliente de otra ruta',routeId:'otra-ruta',distributorUid:'otro-vendedor',originalAmount:12,paidAmount:0,balance:12,status:'OPEN',createdAt:new Date().toISOString(),dayKey:dayKey(new Date())})
 const globalCredits=await getDocs(collection(client,'restaurants','sanjose','distReceivables'))
 ok(globalCredits.docs.some(entry=>entry.id===foreignDebtId),'distribuidor ve la cartera global aunque la deuda sea de otra ruta')
 const foreignCollection=await command(seller,'collection',{receivable:{id:foreignDebtId},amount:2,method:'cash'})
 ok(foreignCollection.result.allocations.reduce((sum,row)=>sum+row.amount,0)===2,'distribuidor cobra a la cartera general con asignación FIFO')
 ok(foreignCollection.result.routeId===route,'cobro cruzado entra a la caja del cobrador')
 const mixedCollection=await command(seller,'collection',{receivable:{id:foreignDebtId},amount:5,method:'mixed',cashAmount:2,qrAmount:3})
 ok(mixedCollection.result.cashAmount===2&&mixedCollection.result.qrAmount===3&&mixedCollection.result.allocations.reduce((sum,row)=>sum+row.amount,0)===5,'cobro mixto separa efectivo y QR sin duplicar la deuda')
ok(mixedCollection.result.portfolioBalanceAfter===mixedCollection.result.portfolioBalanceBefore-5,'cobro guarda saldos históricos antes y después')
 const opening=await command(admin,'openingBalance',{customerId:cust,amount:30,sourceDate:'2020-01-01',note:'Saldo verificado anterior al sistema'})
 ok(opening.result.sourceType==='opening_balance'&&opening.result.saleId==='','saldo anterior se registra sin venta ficticia')
 const portfolioCollection=await command(seller,'collection',{customerId:cust,amount:3,method:'cash',routeId:route})
 ok(portfolioCollection.result.allocations[0].receivableId===opening.id&&(await read('distReceivables',opening.id)).balance===27,'cobro general se asigna FIFO al origen más antiguo')
ok(portfolioCollection.result.allocations[0].sourceType==='opening_balance'&&portfolioCollection.result.portfolioBalanceAfter===portfolioCollection.result.portfolioBalanceBefore-3,'comprobante conserva origen y saldo del cobro FIFO')
 const override=await command(admin,'creditOverride',{customerId:old,days:2,reason:'Autorización temporal QA'})
 ok(override.result.activeUntil>override.result.grantedAt,'Administración concede autorización temporal auditada')
 await command(admin,'creditOverride',{customerId:old,revoke:true})
 ok(Boolean((await read('distCreditOverrides',old)).revokedAt),'Administración revoca la autorización temporal')
 const editPid=`${prefix}-editable`
 await root.collection('distProducts').doc(editPid).set({id:editPid,name:'Editable QA',category:'Otros',unitType:'unit',referencePrice:10,productionCost:4,active:true,restaurantId:'sanjose',createdAt:new Date().toISOString()})
 await command(admin,'intake',{lines:[{productId:editPid,quantity:3,lotCode:'EDIT-QA',manufacturedOn:dayKey(new Date()),expiresOn:'2099-12-31'}],note:'Prueba corrección'})
 const editableSale=await command(admin,'sale',{sourceLocation:'centralWarehouse',routeId:'administracion',routeName:'Administración',customerId:cust,lines:[{productId:editPid,quantity:1,actualUnitPrice:10}],cashAmount:10,qrAmount:0,creditAmount:0,paymentKind:'cash'})
 const correction=await command(admin,'editSale',{saleId:editableSale.id,reason:'Cantidad digitada incorrectamente',lines:[{productId:editPid,quantity:2,actualUnitPrice:10}],paymentKind:'cash',cashAmount:20,qrAmount:0,creditAmount:0})
 const editedSale=await read('distSales',editableSale.id)
 ok(editedSale.lines[0].quantity===1&&editedSale.effectiveSnapshot.lines[0].quantity===2&&correction.result.revision===1,'corrección conserva venta original y guarda versión auditada')
 ok((await read('distBalances',`central__${editPid}`)).quantity===1,'corrección ajusta stock transaccionalmente')
 const request=await command(warehouse,'adjustmentRequest',{warehouseId:wh,line:{productId:pid,quantity:-0.5},note:'Merma solicitada QA'})
 ok(request.result.status==='pending'&&(await read('distBalances',`warehouse__${wh}__${pid}`)).quantity===0.5,'solicitud de Almacén no descuenta stock antes de aprobarse')
 await command(admin,'reviewAdjustmentRequest',{requestId:request.id,approve:true})
 ok((await read('distAdjustmentRequests',request.id)).status==='approved'&&(await read('distBalances',`warehouse__${wh}__${pid}`)).quantity===0,'Administración aprueba y recién entonces se descuenta stock')
 const validPhoto='data:image/jpeg;base64,/9j/2Q=='
 await setDoc(doc(adminClient,'restaurants','sanjose','distProducts',pid2),{photoDataUrl:validPhoto},{merge:true});checks++
 await assertFails(setDoc(doc(adminClient,'restaurants','sanjose','distProducts',pid2),{photoDataUrl:'data:image/png;base64,AAAA'},{merge:true}));checks++
 await assertFails(setDoc(doc(adminClient,'restaurants','sanjose','distProducts',pid2),{photoDataUrl:`data:image/jpeg;base64,${'A'.repeat(150001)}`},{merge:true}));checks++
 const customerId=`${prefix}-ci`,ci=String(Date.now()).slice(-11),createdAt=new Date().toISOString()
 const customerData={id:customerId,restaurantId:'sanjose',name:'Cliente CI',identityNumber:ci,customerCode:ci,createdAt,createdBy:seller}
 const batch=writeBatch(client);batch.set(doc(client,'restaurants','sanjose','distCustomers',customerId),customerData);batch.set(doc(client,'restaurants','sanjose','distCustomerIdentities',ci),{restaurantId:'sanjose',identityNumber:ci,customerId});await batch.commit();checks++
 await assertFails(setDoc(doc(client,'restaurants','sanjose','distCustomers',`${customerId}-duplicate`),{...customerData,id:`${customerId}-duplicate`}));checks++
 await assertFails(setDoc(doc(client,'restaurants','sanjose','distCustomers',customerId),{customerCode:'OTRO'},{merge:true}));checks++
 await assertFails(setDoc(doc(client,'restaurants','sanjose','distCustomers',customerId),{photoDataUrl:'x'.repeat(130001)},{merge:true}));checks++
 const signIn=async(email,password)=>{const response=await fetch('http://127.0.0.1:9095/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})});return {response,data:await response.json()}}
 const adminSignIn=await signIn(`${prefix}-admin@example.test`,'Inicial123')
 const memberCall=async payload=>{const response=await fetch('http://127.0.0.1:5001/demo-pachax-audit/us-central1/changeSanJoseMemberPassword',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${adminSignIn.data.idToken}`},body:JSON.stringify({data:payload})});return {response,data:await response.json()}}
 const passwordCall=(await memberCall({action:'changePassword',uid:passwordTarget,password:'NuevaClave123'})).response
 ok(passwordCall.ok,'Administración puede cambiar directamente la contraseña de otro usuario')
 const targetSignIn=await signIn(`${prefix}-target@example.test`,'NuevaClave123')
 ok(targetSignIn.response.ok,'la nueva contraseña permite iniciar sesión')
 const changedEmail=`${prefix}-target-edited@example.test`
 const edited=await memberCall({action:'updateMember',uid:passwordTarget,displayName:'Responsable editado',email:changedEmail,role:'distributor',active:true,routeId:route})
 const editedMember=await read('members',passwordTarget),editedMap=(await db.collection('users').doc(passwordTarget).get()).data(),editedAuth=await adminAuth.getUser(passwordTarget)
 ok(edited.response.ok&&editedMember.displayName==='Responsable editado'&&editedMember.email===changedEmail&&editedMap.email===changedEmail&&editedAuth.email===changedEmail,'edición coordina nombre y correo en acceso y perfil')
 ok((await signIn(changedEmail,'NuevaClave123')).response.ok,'el correo nuevo permite iniciar sesión')
 await assertFails(setDoc(doc(adminClient,'restaurants','sanjose','members',passwordTarget),{displayName:'Cambio directo prohibido'},{merge:true}));checks++
 const lastAdmin=await memberCall({action:'updateMember',uid:admin,active:false})
 ok(!lastAdmin.response.ok&&!(await adminAuth.getUser(admin)).disabled&&(await read('members',admin)).active===true,'no se puede desactivar la última cuenta administrativa')
 const removable=`${prefix}-removable`,removableEmail=`${prefix}-removable@example.test`
 await adminAuth.createUser({uid:removable,email:removableEmail,password:'Eliminar123'})
 await root.collection('members').doc(removable).set({uid:removable,email:removableEmail,displayName:'Usuario eliminable',role:'warehouse',active:true,warehouseId:wh,routeId:''})
 await db.collection('users').doc(removable).set({uid:removable,email:removableEmail,displayName:'Usuario eliminable',defaultRestaurantId:'sanjose'})
 const deletedMember=await memberCall({action:'deleteMember',uid:removable})
 let deletedFromAuth=false;try{await adminAuth.getUser(removable)}catch(error){deletedFromAuth=error.code==='auth/user-not-found'}
 ok(deletedMember.response.ok&&deletedFromAuth&&!(await root.collection('members').doc(removable).get()).exists&&!(await db.collection('users').doc(removable).get()).exists,'eliminar retira acceso, perfil y mapa del usuario')
 const deleteSelf=await memberCall({action:'deleteMember',uid:admin})
 ok(!deleteSelf.response.ok&&(await root.collection('members').doc(admin).get()).exists,'Administración no puede eliminar su propia cuenta')

 const support=`${prefix}-support`
 await adminAuth.createUser({uid:support,email:`${prefix}-support@example.test`,password:'Soporte123'})
 await root.collection('members').doc(support).set({uid:support,email:`${prefix}-support@example.test`,displayName:'QA soporte',role:'support',active:true,createdAt:new Date().toISOString(),routeId:'',warehouseId:'central'})
 const supportClient=env.authenticatedContext(support).firestore()
 await assertFails(getDocs(collection(supportClient,'restaurants','sanjose','distSales')));checks++
 await assertFails(getDocs(collection(supportClient,'restaurants','sanjose','distCustomers')));checks++
 await assertFails(getDocs(collection(supportClient,'restaurants','sanjose','distProducts')));checks++
 const supportSettings={restaurantId:'sanjose',companyName:'Embutidos San José',taxId:'123',address:'QA',phone:'70000000',receiptHeader:'SAN JOSE',receiptFooter:'Gracias',expiryAlertDays:14,creditBlockDays:7,requireQrVerification:true,defaultPaperWidth:'80mm',updatedAt:new Date().toISOString(),updatedBy:support}
 await setDoc(doc(supportClient,'restaurants','sanjose','supportConfig','main'),supportSettings);checks++
 ok((await getDoc(doc(supportClient,'restaurants','sanjose','supportConfig','main'))).data().creditBlockDays===7,'Soporte solo puede leer y guardar configuración técnica')
 const warehouseClient=env.authenticatedContext(warehouse).firestore()
 for (const [role, roleClient] of [['Administración', adminClient], ['Almacén', warehouseClient], ['Distribuidor', client]]) {
  const settingsQuery=await getDocs(collection(roleClient,'restaurants','sanjose','supportConfig'))
  ok(settingsQuery.docs.some(entry=>entry.id==='main'),`${role} puede suscribirse a la configuración operativa`)
 }
 const supportRequest={auth:{uid:support,token:{auth_time:Math.floor(Date.now()/1000)}},data:{}}
 const preview=await prepareCleanDelivery(db,{...supportRequest,data:{selectedGroups:['customers','credits','sales','expenses','inventory','dispatches','closures','claims','qr','technical']}})
 ok(preview.totalDocuments>0&&preview.counts.distSales>0,'entrega limpia muestra conteo sin devolver datos comerciales')
 const reset=await executeCleanDelivery(db,{...supportRequest,data:{requestId:preview.requestId,phrase:'LIMPIAR EMBUTIDOS SAN JOSE',acknowledgement:true}})
 ok(reset.deletedDocuments>0&&(await root.collection('distSales').get()).empty,'entrega limpia respalda y elimina los datos operativos')
 ok((await root.collection('distProducts').doc(pid).get()).exists&&(await root.collection('members').doc(support).get()).exists&&(await root.collection('distWarehouses').doc(wh).get()).exists,'entrega limpia conserva productos, usuarios y almacenes')
 const backup=await root.collection('maintenanceBackups').doc(reset.backupId).get()
 ok(backup.data().status==='complete'&&backup.data().documentCount>0,'respaldo restringido queda completo antes de finalizar la limpieza')
 fs.mkdirSync('../PACHAX_QA_RESULTS/Embutidos-San-Jose',{recursive:true})
 fs.writeFileSync('../PACHAX_QA_RESULTS/Embutidos-San-Jose/server-operations-result.json',JSON.stringify({passed:true,checks,at:new Date().toISOString()},null,2))
 console.log(`${checks} comprobaciones aprobadas`)
}finally{await env.cleanup()}
