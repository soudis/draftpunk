import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { initSite } from '@schlor/generator'
import { exactValueReport, exactValues } from './exact-values'
import { designTools } from './tools'

const call = { toolCallId: 'exact', messages: [] as never[] }

test('the hex colors and sizes of a message are read in one form', () => {
  assert.deepEqual(exactValues('Das Rot vom Datumsband ist #D65050, die Schrift 1.25rem und der Abstand 12 px, nicht #fff.'), ['#d65050', '#ffffff', '1.25rem', '12px'])
  assert.deepEqual(exactValues('Mach es 2px tiefer und 50% breiter'), ['2px', '50%'])
  assert.deepEqual(exactValues('mach den Header rot'), [])
  assert.deepEqual(exactValues('Issue #12 and v2.5'), [])
})

test('the result says which given values a change writes, and which other values it writes instead', () => {
  const asked = exactValues('Nimm #d65050 für das Band')
  const swapped = exactValueReport(asked, '.band { background: var(--color-primary) }', '.band { background: #cf4545 }')
  assert.match(swapped, /#d65050 not written by this change/)
  assert.match(swapped, /This change also writes #cf4545, which the person did not give/)
  const given = exactValueReport(asked, '.band { background: #cf4545 }', '.band { background: #D65050 }')
  assert.match(given, /#d65050 written as given\.$/)
  assert.equal(exactValueReport([], 'a', 'b'), '')
})

test('edit_design puts the values the person gave beside the ones it wrote', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-exact-'))
  initSite(root)
  fs.appendFileSync(path.join(root, 'design', 'styles.css'), '\n.band { background: var(--color-primary); }\n')
  const tools = designTools(root, { asked: exactValues('Das Band soll genau #d65050 sein') })
  const result = String(
    await tools.edit_design.execute!({ path: 'styles.css', find: '.band { background: var(--color-primary); }', replace: '.band { background: color-mix(in srgb, #d65050 88%, #233452); }' }, call),
  )
  assert.match(result, /Exact values from the person's message: #d65050 written as given\. This change also writes #233452, which the person did not give/)
})
