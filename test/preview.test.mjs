import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { preview, PreviewError } from '../src/preview.mjs'

const cli = fileURLToPath(new URL('../preview.mjs', import.meta.url))
const fixture = fileURLToPath(new URL('../fixtures/checkout.json', import.meta.url))
const data = JSON.parse(readFileSync(fixture, 'utf8'))
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
const example = overrides => ({ id: 11, title: 'Review totals', ...overrides })
const project = overrides => preview({ cases: [example(overrides)] }, { details: true }).records[0]

test('fixture reconciles all records and keeps repeated titles in distinct cases', () => {
  const result = preview(data, { details: true })
  assert.deepEqual(result.summary, {
    suites: 2, cases: 4, projectedSteps: 4,
    records: { preserved: 3, changed: 1, skipped: 1, unsupported: 1 },
    fields: { preserved: 28, changed: 4, skipped: 0, unsupported: 4 }
  })
  const [root, child, free, paid, remove, skipped] = result.records
  assert.equal(root.sourceId, free.sourceId)
  assert.equal(child.parentId, root.sourceId)
  assert.equal(free.parentId, child.sourceId)
  assert.equal(remove.parentId, root.sourceId)
  assert.equal(free.projection.title, paid.projection.title)
  assert.notEqual(free.sourceId, paid.sourceId)
  assert.equal(skipped.sourceId, 9)
  assert.equal(skipped.projection, undefined)
  assert.equal(free.projection.status, 'active')
  assert.deepEqual(free.stepOrder, [{ source: 'steps[1]' }, { source: 'steps[0]' }])
  assert.deepEqual(free.projection.steps, [
    { instruction: 'Set subtotal\nData: $50.00', expectedResult: null },
    { instruction: 'Review the totals', expectedResult: 'Shipping is free' }
  ])
})

test('nested, shared and Gherkin steps retain visible text and flag lost links', () => {
  const row = project({
    steps_type: 'gherkin',
    steps: [
      { id: 8, value: 'Given a cart', steps: [{ action: 'When I pay', shared_step_hash: 'private' }] },
      { expected_result: 'Order received' },
      { steps: [{ value: 'Then show receipt' }] }
    ]
  })
  assert.deepEqual(row.projection.steps.map(s => s.instruction), [
    'Given a cart', 'When I pay', 'Verify the expected result', 'Then show receipt'
  ])
  assert.equal(row.stepOrder[0].sourceId, 8)
  assert.equal(row.status, 'unsupported')
  assert.ok(row.fields.some(f => f.source === 'steps[0].steps[0].shared_step_hash' && f.status === 'unsupported'))
  assert.ok(row.fields.some(f => f.source === 'steps[2]' && f.status === 'skipped'))
  assert.doesNotMatch(JSON.stringify(row), /private/)
})

test('partial positions retain array order and consistent ties are stable', () => {
  const a = { action: 'A', position: 3 }, b = { action: 'B' }, c = { action: 'C', position: 1 }
  const row = project({ steps: [a, b, c] })
  assert.deepEqual(row.projection.steps.map(s => s.instruction), ['A', 'B', 'C'])
  assert.ok(row.fields.some(f => f.reason?.includes('Incomplete positions')))
  const tied = project({ steps: [a, { ...b, position: 3 }, c] })
  assert.deepEqual(tied.projection.steps.map(s => s.instruction), ['C', 'A', 'B'])
})

test('flat references resolve in either order without merging duplicate suite titles', () => {
  const { records } = preview({
    suites: [example({ id: 2, parent_id: 1 }), example({ id: 1 })],
    cases: [example({ id: 1, suite_id: 2 }), example({ id: 2 })]
  })
  assert.deepEqual(records.map(x => x.parentId), [1, null, 2, null])
  assert.ok(records.every(x => x.status === 'preserved'))
})

test('skips every ambiguous duplicate, descendant, conflicting reference, orphan and cycle', () => {
  const { records } = preview({
    suites: [
      example({ id: 1, cases: [example({ id: 1 })] }), example({ id: 1 }),
      example({ id: 2, parent_id: 3 }), example({ id: 3, parent_id: 2 }),
      example({ id: 4, title: '', cases: [example({ id: 2 })] }),
      example({ id: 5, cases: [example({ id: 3, suite_id: 1 })] })
    ],
    cases: [
      example({ id: 4, suite_id: 99 }), example({ id: 5, suite_id: 2 }),
      example({ id: 6 }), example({ id: 6 }), example({ id: 0 })
    ]
  })
  assert.deepEqual(records.filter(x => x.status !== 'skipped').map(x => x.sourceId), [5])
  assert.equal(records.filter(x => x.reason?.includes('Duplicate')).length, 4)
  assert.ok(records.some(x => x.reason?.includes('conflicts')))
})

test('a suite beyond level 12 and its cases are skipped', () => {
  const suites = Array.from({ length: 13 }, (_, i) => example({ id: i + 1, parent_id: i || null }))
  const result = preview({ suites, cases: [example({ suite_id: 13 })] })
  assert.equal(result.summary.records.skipped, 2)
})

test('workspace-defined option numbers are never guessed and duplicate tags are visible', () => {
  const row = project({ priority: 1, status: 'deprecated', tags: [' qa ', { title: 'qa' }, 'smoke'] })
  assert.equal(row.projection.status, 'archived')
  assert.equal(row.projection.priority, undefined)
  assert.deepEqual(row.projection.tags, ['qa', 'smoke'])
  assert.ok(row.fields.some(f => f.source === 'tags[1]' && f.status === 'skipped'))
  assert.ok(row.fields.some(f => f.source === 'priority' && f.status === 'unsupported'))
})

test('attachment metadata and unsupported values stay out of every mode', () => {
  const attachment = { url: 'https://example.invalid/SENSITIVE', file: 'SENSITIVE.jpg' }
  const source = { project: 'SENSITIVE', cases: [example({
    steps: [{ action: 'Check', attachments: [attachment] }],
    attachments: [attachment, attachment],
    custom_fields: { SENSITIVE: 'SENSITIVE' },
    ['bad\x1b[2J']: 'SENSITIVE'
  })] }
  for (const details of [true, false]) {
    const report = preview(source, { details })
    const output = JSON.stringify(report)
    assert.doesNotMatch(output, /SENSITIVE|https:|bad|example.invalid/)
    assert.equal(report.rootFields[0].source, 'project')
    assert.equal(report.records[0].fields.find(f => f.source === 'attachments').count, 2)
    assert.ok(report.records[0].fields.some(f => f.source === 'steps[0].attachments'))
    if (!details) assert.doesNotMatch(output, /Review totals|Check"/)
  }
})

test('rejects malformed envelopes and over-limit data without partial previews', () => {
  for (const input of [[], null, {}, { cases: {} }, { suites: [{ cases: null }] },
    { cases: Array(1001).fill({}) }, { cases: [example({ steps: Array(1001).fill({}) })] }
  ]) assert.throws(() => preview(input), PreviewError)
  assert.equal(project({ steps: [{ action: 'a'.repeat(16385) }] }).status, 'changed')
})

test('CLI output is deterministic and leaves the input unchanged', () => {
  const original = readFileSync(fixture)
  const before = JSON.stringify(data)
  const first = run('--json', fixture)
  assert.equal(first.status, 0, first.stderr)
  assert.deepEqual(JSON.parse(first.stdout), preview(data))
  assert.equal(run(fixture, '--json').stdout, first.stdout)
  assert.doesNotMatch(first.stdout, /Calculate shipping|Synthetic region|example.invalid/)
  const full = run('--json', '--details', '--strict', fixture)
  assert.equal(full.status, 1)
  assert.match(full.stdout, /Calculate shipping/)
  assert.doesNotMatch(full.stdout, /Synthetic region|example.invalid/)
  assert.equal(run('--details', fixture).status, 2)
  const readable = run(fixture)
  assert.match(readable.stdout, /3 preserved · 1 changed · 1 skipped · 1 unsupported/)
  assert.doesNotMatch(readable.stdout, /Calculate shipping|Synthetic region|example.invalid/)
  assert.equal(JSON.stringify(data), before)
  assert.deepEqual(readFileSync(fixture), original)
})

test('CLI supports a UTF-8 BOM and rejects invalid, oversized or non-local input privately', t => {
  const dir = mkdtempSync(join(tmpdir(), 'preview-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'PERSONAL.json')
  const rejected = (...args) => {
    const result = run(...args)
    assert.equal(result.status, 2)
    assert.equal(result.stdout, '')
    assert.doesNotMatch(result.stderr, /PERSONAL/)
  }
  rejected(dir)
  rejected(path)
  rejected('--write', fixture)
  rejected('https://example.invalid/PERSONAL.json')
  for (const source of ['{"PERSONAL": "oops"', Buffer.from([0xff]), Buffer.alloc(8 * 1024 * 1024 + 1)]) {
    writeFileSync(path, source)
    rejected(path)
  }
  writeFileSync(path, '\ufeff' + JSON.stringify({ cases: [example({})] }))
  assert.equal(run('--strict', path).status, 0)
})

test('object tag metadata and unsupported step formats cannot silently disappear', () => {
  for (const steps_type of [0, false, 'future']) {
    const row = project({ steps_type, tags: [{ title: 'smoke', color: 'private', id: 52 }] })
    assert.equal(row.status, 'unsupported')
    assert.deepEqual(row.projection.tags, ['smoke'])
    assert.deepEqual(row.fields.filter(field => field.status === 'unsupported').map(field => field.source),
      ['tags[0].color', 'tags[0].id', 'steps_type'])
    assert.doesNotMatch(JSON.stringify(row), /private|future/)
  }
})

test('the CLI reports the package version without a source export', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const result = run('--version')
  assert.equal(result.status, 0)
  assert.equal(result.stderr, '')
  assert.equal(result.stdout.trim(), manifest.version)
  assert.equal(run('--version', fixture).status, 2)
})
