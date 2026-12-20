#!/usr/bin/env node
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs'
import { preview, PreviewError } from './src/preview.mjs'

const help = `Usage: node preview.mjs [--json [--details]] [--strict] <qase-export.json>

  --json     Print the field report as JSON
  --details  Include projected case and suite text in JSON (may be sensitive)
  --strict   Exit 1 on any changes, skipped records or unsupported fields
  --version  Show the installed version
  --help     Show this message

Reads one local file. No account or network required.`

function readExport(file) {
  const limit = 8 * 1024 * 1024
  if (/^[a-z][a-z+.-]*:\/\//i.test(file) || /^[\\/]{2}/.test(file)) {
    throw new PreviewError('Use a local file path.')
  }
  if (!lstatSync(file).isFile()) throw new PreviewError('Expected a regular file.')
  const fd = openSync(file, 'r')
  let bytes
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > limit) throw new PreviewError('Use a regular file of at most 8 MiB.')
    const buffer = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < buffer.length) {
      const n = readSync(fd, buffer, offset, buffer.length - offset)
      if (!n) throw new PreviewError('The file changed while reading.')
      offset += n
    }
    if (readSync(fd, Buffer.alloc(1), 0, 1)) throw new PreviewError('The file changed while reading.')
    bytes = buffer
  } finally {
    closeSync(fd)
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    // JSON.parse errors can include excerpts from the source file.
    throw new PreviewError('Expected a valid UTF-8 JSON export.')
  }
}

const totals = counts => Object.entries(counts).map(([k, v]) => v + ' ' + k).join(' · ')

const plural = (n, label) => n + ' ' + label + (n === 1 ? '' : 's')

function format({ summary, rootFields, records }) {
  const lines = [
    'Qase → TestImprint  ·  Offline preview',
    plural(summary.suites, 'suite') + ' · ' + plural(summary.cases, 'case') + ' · ' + plural(summary.projectedSteps, 'projected step'),
    'Records  ' + totals(summary.records),
    'Fields   ' + totals(summary.fields),
    ''
  ]
  function explain(fields) {
    for (const f of fields) {
      if (f.status === 'preserved') continue
      const count = f.count ? ' (' + f.count + ')' : ''
      const arrow = f.target ? ' → ' + f.target : ''
      lines.push('  ' + f.status + '  ' + f.source + count + arrow + '  ' + f.reason)
    }
  }
  if (rootFields.length) { lines.push('Export metadata'); explain(rootFields) }
  for (const row of records) {
    const parent = row.parentId ? ' in suite #' + row.parentId : ''
    const steps = row.stepOrder ? ' · ' + plural(row.stepOrder.length, 'step') : ''
    lines.push(row.kind + ' #' + (row.sourceId ?? '?') + parent + ' · ' + row.status + steps + ' · ' + row.sourcePath)
    if (row.reason) lines.push('  ' + row.reason)
    explain(row.fields)
  }
  lines.push('', 'No changes made. Review flagged fields against the source before moving cases.')
  return lines.join('\n')
}

function main(args) {
  if (args.length === 1 && args[0] === '--version') {
    return console.log(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version)
  }
  if (args.length === 1 && args[0] === '--help') return console.log(help)
  const paths = args.filter(arg => !arg.startsWith('-'))
  const json = args.includes('--json')
  const details = args.includes('--details')
  if (paths.length !== 1 || (details && !json) ||
      args.some(arg => arg.startsWith('-') && !['--json', '--details', '--strict'].includes(arg))) {
    throw new PreviewError(help)
  }
  const report = preview(readExport(paths[0]), { details })
  console.log(json ? JSON.stringify(report, null, 2) : format(report))
  if (args.includes('--strict') && [report.summary.records, report.summary.fields]
    .some(c => c.changed || c.skipped || c.unsupported)) process.exitCode = 1
}

try {
  main(process.argv.slice(2))
} catch (error) {
  // File errors can contain a private path. Show only messages we control.
  console.error(error instanceof PreviewError ? error.message : 'Cannot read this export. Check the file and permissions.')
  process.exitCode = 2
}
