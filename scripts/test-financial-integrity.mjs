import { spawnSync } from 'node:child_process'

const tests = [
  'expense-accounting', 'expense-supplier-lines', 'expense-review', 'merma-report',
  'processing-integrity', 'processing-parity', 'processing-domain', 'processing-ui', 'processing-reports',
  'credits-and-expenses', 'asof-credits', 'collection-receipts', 'collection-provisional',
  'distribution', 'closure-regression', 'closure-queue', 'dispatch-sale-scope',
  'dispatch-merma-settlement', 'return-waste', 'operating-result', 'product-profit',
  'seller-breakdown-export', 'seller-report-documents', 'financial-report-exports',
]
const npmPath = process.env.npm_execpath
if (!npmPath) throw new Error('Ejecute npm run test:financial-integrity')
for (const test of tests) {
  const result = spawnSync(process.execPath, [npmPath, 'run', 'test:' + test], { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
