import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { shippedHints, type Report } from '../src/core/research'
import { runTrial } from '../src/desktop/research'

// This code path only accepts built-in synthetic fixtures. A proposal can
// change the shipped prompt recipe, never the validator or its test set.
const dir = join('.cache', 'research', String(Date.now()))
await mkdir(dir, { recursive: true })
const reports: Report[] = []
let current = shippedHints
let turn = 0
const signal = AbortSignal.timeout(540000)
for (let i = 0; i < 4; i++) {
  const report = await runTrial(join('vendor', 'models'), { current, samples: [], turn }, signal)
  reports.push(report)
  console.log(JSON.stringify(report))
  if (report.promoted) {
    current = report.candidate
    turn = 0
  } else turn++
  await writeFile(join(dir, 'rounds.json'), JSON.stringify(reports, null, 2))
}
if (current !== shippedHints) {
  const file = 'src/core/research.ts'
  const source = await readFile(file, 'utf8')
  const lines = source.split('\n')
  const line = lines.findIndex((s) => s.startsWith('export const shippedHints:'))
  if (line < 0) throw new Error('Could not locate prompt defaults')
  const value = current.map((h) => "'" + h + "'").join(', ')
  const patch = [
    '--- a/' + file,
    '+++ b/' + file,
    '@@ -' + (line - 1) + ',5 +' + (line - 1) + ',5 @@',
    ' ' + lines[line - 2],
    ' ' + lines[line - 1],
    '-' + lines[line],
    '+export const shippedHints: Hint[] = [' + value + ']',
    ' ' + lines[line + 1],
    ' ' + lines[line + 2],
    '',
  ].join('\n')
  await writeFile(join(dir, 'proposal.patch'), patch)
  console.log('Review ' + join(dir, 'proposal.patch') + ' before applying.')
} else console.log('No candidate cleared the checks. Defaults unchanged.')
