// Runs the boundary suites and exits nonzero on any failure. A fresh checkout can replay
// this without machine-specific `.claude` scripts. Each suite asserts at import time via
// the shared harness.
import { summary } from './support/harness.mjs'

let suiteError = false
for (const name of ['transport', 'side-hook', 'side', 'mapper', 'settings', 'security', 'config', 'store', 'resume', 'faces', 'providers', 'guarded-async', 'spectacle', 'shell', 'instrument', 'browser', 'surface-mcp', 'annotate', 'elicit', 'ledger', 'git-status', 'files', 'diff', 'tree', 'file-icons', 'picker', 'persist', 'runs', 'workflow', 'links', 'context', 'packet', 'composer', 'change-refs', 'peek', 'html-view', 'html-ui', 'markdown', 'usage-report', 'mermaid', 'images', 'pdf', 'sheets', 'workbook', 'office', 'soffice', 'start-dir', 'file-landing', 'schedules', 'account', 'account-refresh', 'run-order', 'memory', 'attention', 'pets-assets', 'stream', 'pets-vendor', 'pet-projection', 'pet-shadow', 'pet-relay', 'pet-ipc', 'pet-protocol', 'pet-clock', 'pet-decode', 'pet-band', 'pet-drag', 'pet-page', 'pet-label']) {
  console.log(`\n# ${name}`)
  try {
    await import(`./${name}.test.ts`)
  } catch (e) {
    suiteError = true
    console.log('  SUITE ERROR:', e && e.stack ? e.stack : e)
  }
}

const { passed, failed } = summary()
const green = failed === 0 && !suiteError
console.log(`\n${green ? '✓ PASS' : '✗ FAIL'} — ${passed} passed, ${failed} failed`)
process.exit(green ? 0 : 1)
