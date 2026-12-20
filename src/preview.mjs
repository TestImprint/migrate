// A planning projection only. No API clients, credentials or write paths.
export class PreviewError extends Error {}

function requireShape(condition, message) {
  if (!condition) throw new PreviewError(message)
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : ''
const idOf = value => Number.isSafeInteger(value) && value > 0 && value <= 2147483647 ? value : null
const empty = value => value == null || value === '' ||
  (typeof value === 'object' && Object.keys(value).length === 0)
const counts = () => ({ preserved: 0, changed: 0, skipped: 0, unsupported: 0 })

// Never key records by title. Suite and case IDs have separate namespaces.
function inventory(input) {
  requireShape(isObject(input) && ('suites' in input || 'cases' in input),
    'Expected a Qase JSON object with suites or cases arrays.')
  const items = []
  const ids = { suite: new Map(), case: new Map() }
  function collect(container, owner, prefix, depth) {
    requireShape(depth <= 64, 'The source exceeds 64 nested suite levels.')
    for (const kind of ['suite', 'case']) {
      const key = kind + 's'
      if (!Object.hasOwn(container, key)) continue
      const list = container[key]
      requireShape(Array.isArray(list), 'Expected an array at ' + prefix + '.' + key + '.')
      for (const [i, value] of list.entries()) {
        requireShape(items.length < 1000, 'Preview at most 1,000 suites and cases at a time.')
        const raw = isObject(value) ? value : {}
        const sourcePath = prefix + '.' + key + '[' + i + ']'
        const id = idOf(raw.id)
        const ref = kind === 'suite' ? 'parent_id' : 'suite_id'
        const parentId = owner ? owner.id : idOf(raw[ref])
        const title = text(raw.title)
        const item = { kind, raw, sourcePath, id, parentId, ref, owner }
        if (!id) item.issue = 'Missing or invalid positive integer ID'
        else if (!title || title.length > 200 || /[\p{Cc}\uFFFE\uFFFF]/u.test(title)) {
          item.issue = 'Missing or invalid title'
        } else if (raw[ref] != null && !idOf(raw[ref])) {
          item.issue = 'Invalid suite reference'
        } else if (owner && Object.hasOwn(raw, ref) && raw[ref] !== parentId) {
          item.issue = 'Explicit suite reference conflicts with nesting'
        }
        items.push(item)
        if (id && ids[kind].has(id)) {
          item.issue = 'Duplicate ' + kind + ' ID'
          ids[kind].get(id).issue = item.issue
        } else if (id) ids[kind].set(id, item)
        if (kind === 'suite') collect(raw, item, sourcePath, depth + 1)
      }
    }
  }
  collect(input, null, '$', 0)

  // Resolve after collection so a parent may come after its children.
  for (const item of items) {
    if (item.issue) continue
    let node = item
    const seen = new Set()
    while (node) {
      if (node.issue) { item.issue = 'Parent suite was skipped'; break }
      if (seen.has(node)) { item.issue = 'Suite cycle'; break }
      if (node.kind === 'suite') seen.add(node)
      if (seen.size > 12) { item.issue = 'More than 12 suite levels'; break }
      if (node.owner) node = node.owner
      else if (node.parentId !== null) {
        node = ids.suite.get(node.parentId)
        if (!node) item.issue = 'Missing parent suite'
      } else break
    }
  }
  return items
}

const lossNotes = new Map([
  ['attachments', 'Keep files in the source. Attachment references are omitted.'],
  ['custom_fields', 'Review custom field mappings in the source.'],
  ['preconditions', 'Review prerequisites separately.'],
  ['postconditions', 'Review cleanup separately.'],
  ['shared', 'Shared-step links are lost.'],
  ['shared_step_hash', 'Shared-step links are lost.'],
  ['shared_step_nested_hash', 'Shared-step links are lost.']
])

function unmapped(record, known, add, prefix = '') {
  for (const [i, [key, value]] of Object.entries(record).entries()) {
    if (known.includes(key) || empty(value)) continue
    // Avoid leaking arbitrary field names, nested metadata, file names or URLs.
    const name = /^[a-zA-Z_][a-zA-Z0-9_]{0,47}$/.test(key) ? key : '<field ' + (i + 1) + '>'
    const count = Array.isArray(value) ? value.length : isObject(value) ? Object.keys(value).length : 1
    add(prefix + name, 'unsupported', null, lossNotes.get(key) || 'No target field.', count)
  }
}

function projectSteps(value, add) {
  const steps = []
  const order = []
  let visited = 0
  function visit(siblings, path, depth) {
    if (siblings == null || (Array.isArray(siblings) && !siblings.length)) return
    if (!Array.isArray(siblings)) {
      add(path, 'unsupported', null, 'Expected an array of steps.')
      return
    }
    visited += siblings.length
    requireShape(visited <= 1000 && depth <= 20, 'A case exceeds 1,000 steps or 20 nested step levels.')
    const sorted = siblings.map((step, index) => ({ step, index }))
    const positioned = siblings.every(step => Number.isSafeInteger(step?.position))
    if (positioned) sorted.sort((a, b) => a.step.position - b.step.position)
    if (depth) add(path, 'changed', 'steps', 'Nested steps become a flat sequence.')
    for (const [i, { step, index }] of sorted.entries()) {
      const source = path + '[' + index + ']'
      if (!isObject(step)) { add(source, 'skipped', null, 'Invalid step.'); continue }
      const target = 'steps[' + steps.length + ']'
      const action = text(step.action)
      const fallback = action ? '' : text(step.value)
      const data = text(step.data)
      const expected = text(step.expected_result)
      const instruction = [action || fallback, data && 'Data: ' + data].filter(Boolean).join('\n')
      const visible = Boolean(instruction || expected)
      const valid = visible && instruction.length <= 16384 && expected.length <= 16384
      if (!valid) add(source, 'skipped', null, visible ? 'Step exceeds text limits.' : 'No visible step text.')
      else {
        if (idOf(step.id)) add(source + '.id', 'preserved', 'stepOrder[' + order.length + '].sourceId')
        order.push({ source, ...(idOf(step.id) ? { sourceId: step.id } : {}) })
        steps.push({ instruction: instruction || 'Verify the expected result', expectedResult: expected || null })
        if (!instruction) add(source, 'changed', target + '.instruction', 'An expected-only step needs a default instruction.')
        if (step.position != null) {
          const moved = !positioned || i !== index
          add(source + '.position', moved ? 'changed' : 'preserved', target,
            !positioned ? 'Incomplete positions. Kept array order.' : moved ? 'Sorted by step position.' : undefined)
        }
        for (const [field, clean] of [['action', action], ['value', fallback], ['data', data], ['expected_result', expected]]) {
          if (!clean) continue
          const changed = field === 'value' || field === 'data' || clean !== step[field]
          add(source + '.' + field, changed ? 'changed' : 'preserved',
            target + (field === 'expected_result' ? '.expectedResult' : '.instruction'),
            field === 'data' ? 'Folded into the instruction.' : field === 'value' ? 'Used as the instruction.' : changed ? 'Normalized whitespace.' : undefined)
        }
      }
      const handled = ['steps', 'position']
      if (idOf(step.id) && valid) handled.push('id')
      if (action) handled.push('action')
      if (fallback) handled.push('value')
      if (data) handled.push('data')
      if (expected) handled.push('expected_result')
      unmapped(step, handled, add, source + '.')
      visit(step.steps, source + '.steps', depth + 1)
    }
  }
  visit(value, 'steps', 0)
  return { steps, order }
}

const options = {
  priority: new Map(['low', 'medium', 'high', 'critical'].map(v => [v, v])),
  status: new Map([['active', 'active'], ['actual', 'active'], ['draft', 'draft'],
    ['archived', 'archived'], ['deprecated', 'archived']])
}

function projectCase(raw, draft, add) {
  for (const field of ['priority', 'status']) {
    if (empty(raw[field])) continue
    const mapped = options[field].get(text(raw[field]).toLowerCase())
    if (!mapped) add(field, 'unsupported', null, 'Unrecognized option. Verify workspace settings.')
    else {
      draft[field] = mapped
      add(field, mapped === raw[field] ? 'preserved' : 'changed', field,
        mapped === raw[field] ? undefined : 'Mapped to ' + mapped + '.')
    }
  }
  const tags = new Set()
  if (Array.isArray(raw.tags)) {
    for (const [i, item] of raw.tags.entries()) {
      const name = text(isObject(item) ? item.title : item)
      const field = 'tags[' + i + ']'
      if (isObject(item)) unmapped(item, ['title'], add, field + '.')
      if (!name || name.length > 200 || tags.size >= 100) add(field, 'skipped', null, 'Invalid tag or tag limit exceeded.')
      else if (tags.has(name)) add(field, 'skipped', null, 'Repeated tag.')
      else {
        tags.add(name)
        add(field, name === item ? 'preserved' : 'changed', 'tags', name === item ? undefined : 'Kept the normalized tag title.')
      }
    }
  } else if (raw.tags != null) add('tags', 'unsupported', null, 'Expected an array of tags.')
  draft.tags = [...tags]
  if (!empty(raw.steps_type)) {
    if (raw.steps_type === 'classic') add('steps_type', 'preserved', 'steps')
    else if (raw.steps_type === 'gherkin') add('steps_type', 'changed', 'steps', 'Only plain step text is projected.')
    else add('steps_type', 'unsupported', null, 'Unknown step format. Verify the projected text.')
  }
  const { steps, order } = projectSteps(raw.steps, add)
  draft.steps = steps
  return order
}

export function preview(input, { details = false } = {}) {
  const items = inventory(input)
  const summary = { suites: 0, cases: 0, projectedSteps: 0, records: counts(), fields: counts() }
  const rootFields = []
  let fieldCount = 0
  function recordInto(fields) {
    return (source, status, target, reason, count) => {
      requireShape(++fieldCount <= 50000, 'Preview exceeds 50,000 field entries. Use a smaller export.')
      fields.push({ source, status, target, ...(reason && { reason }), ...(count && { count }) })
      summary.fields[status]++
    }
  }
  unmapped(input, ['suites', 'cases'], recordInto(rootFields))
  const records = items.map(item => {
    const { sourcePath, id, kind, parentId, ref, raw, issue } = item
    summary[kind + 's']++
    const fields = []
    const row = { kind, sourcePath, sourceId: id, parentId, status: 'preserved', fields }
    if (issue) {
      row.status = 'skipped'
      row.reason = issue
    } else {
      const add = recordInto(fields)
      const draft = { description: null }
      add('id', 'preserved', 'sourceId')
      if (parentId !== null) add(item.owner ? '(nesting)' : ref, 'preserved', 'parentId')
      for (const key of ['title', 'description']) {
        if (empty(raw[key])) continue
        const clean = text(raw[key])
        if (!clean || clean.length > 65536) add(key, 'unsupported', null, 'Invalid text or length.')
        else {
          draft[key] = clean
          add(key, clean === raw[key] ? 'preserved' : 'changed', key,
            clean === raw[key] ? undefined : 'Normalized whitespace.')
        }
      }
      const known = ['id', 'title', 'description', ref]
      if (kind === 'case') {
        row.stepOrder = projectCase(raw, draft, add)
        summary.projectedSteps += row.stepOrder.length
        known.push('tags', 'priority', 'status', 'steps_type', 'steps')
      } else known.push('suites', 'cases')
      unmapped(raw, known, add)
      if (fields.some(f => f.status === 'unsupported')) row.status = 'unsupported'
      else if (fields.some(f => f.status !== 'preserved')) row.status = 'changed'
      if (details) row.projection = draft
    }
    summary.records[row.status]++
    return row
  })
  return { format: 'testimprint-qase-preview/v1', summary, rootFields, records }
}
