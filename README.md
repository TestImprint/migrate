# TestImprint migration preview

Find the cases that need attention before you move a Qase repository to [TestImprint](https://testimprint.com). Run the preview against a local JSON export to see the suite hierarchy, step order and a field-by-field account of what would change.

This read-only tool runs with Node.js 22 or later. It has no dependencies, login, network calls or import command. The preview leaves the export and both workspaces untouched.

## Upgrade from 0.1.0

The 1.0.0-rc.1 candidate covers offline Qase JSON assessment. The command options, exit codes and `testimprint-qase-preview/v1` output remain compatible. Additional tag metadata and unfamiliar step formats now appear as unsupported fields, so check the new totals before relying on a previous strict-mode result. The projected data is for review only.

From a candidate checkout, confirm the version with `node preview.mjs --version`. To use a local package file instead, run `npm install --ignore-scripts ./testimprint-migrate-1.0.0-rc.1.tgz` in a separate project and invoke `node_modules/.bin/testimprint-migrate` in place of `node preview.mjs`. This needs no registry release of the tool.

## Try a checkout migration

```sh
git clone --branch v1.0.0-rc.1 --depth 1 https://github.com/TestImprint/migrate.git
cd migrate
node preview.mjs fixtures/checkout.json
```

The [synthetic export](fixtures/checkout.json) contains two nested suites. Two cases share the title “Calculate shipping” and check opposite sides of a $50 threshold. The preview keeps both by source ID.

```text
Qase → TestImprint  ·  Offline preview
2 suites · 4 cases · 4 projected steps
Records  3 preserved · 1 changed · 1 skipped · 1 unsupported
Fields   28 preserved · 4 changed · 0 skipped · 4 unsupported
```

- Case **#1** needs a step reorder. The preview puts the $50 subtotal before the totals check.
- Case **#2** has an attachment and a custom field. Its steps still appear in the projection.
- Case **#9** has a blank title. Correct it in Qase and export again.

Inspect the projected case text with the synthetic sample.

```sh
node preview.mjs --json --details fixtures/checkout.json
```

## Review your own export

1. In the Qase repository, [export test cases as JSON](https://docs.qase.io/en/articles/5563717-export-test-cases). Use the complete project or a suite with its parents. Keep a backup outside the checkout.
2. Run the first command below. Match each flagged record to its source ID and JSON path.
3. Review unmapped fields and missing relationships before considering any import. Run the preview again after corrections.

```sh
node preview.mjs /path/to/export.json
node preview.mjs --json /path/to/export.json > review.json
node preview.mjs --strict /path/to/export.json
```

Use a **different file** for redirected output. The shell truncates the output file before the program starts. Keep exports and reports out of source control.

| Option | Behavior |
| --- | --- |
| Default | Prints record IDs, paths, counts and fields needing attention. |
| `--json` | Includes all assessed fields, target paths, reasons, step order and summary counts. |
| `--json --details` | Also includes projected titles, descriptions, tags, priority, status and step text where available. Use only in a private environment. |
| `--strict` | Returns exit code 1 if any field or record changes, gets skipped or lacks a mapping. Works with either output format. |

A completed preview returns 0 unless strict mode flags a difference. Invalid arguments, unreadable files, invalid JSON and structural limit errors return 2 with a diagnostic on stderr. The tool never writes a partial report on these errors.

### Read the counts

Each suite and case is counted once. The first matching rule wins.

| Record outcome | Meaning |
| --- | --- |
| Skipped | An invalid title, ID or parent relationship prevents projection. Descendants of a skipped suite are skipped as well. |
| Unsupported | One or more fields have no safe mapping. The other fields remain in the preview. |
| Changed | A transformation is needed or a field such as a duplicate tag was skipped. |
| Preserved | All assessed fields can be represented without changing their meaning. |

Field counts are separate. Each entry in `rootFields` and each record’s `fields` counts once, including hierarchy links and individual step fields. An unsupported collection is one field. Its `count` shows how many immediate entries it holds. Empty optional values are ignored. Skipped records include a reason in place of a field analysis.

## Mapping rules

The preview accepts a JSON object with a `cases` or `suites` array, or both. Suites can contain nested `suites` and `cases` arrays. It also recognizes flat numeric `parent_id` and `suite_id` references within the same export. API pagination envelopes, CSV, XML and execution history are outside this preview.

| Qase data | Preview behavior |
| --- | --- |
| IDs and hierarchy | Positive integer IDs up to 2,147,483,647 are preserved as source references. Cases and suites have separate ID spaces. Cycles, duplicate IDs within a kind, missing parents and conflicting references are flagged. |
| Titles and descriptions | Trim surrounding whitespace and normalize line endings. Titles must contain 1–200 characters without control characters. Descriptions above 65,536 characters are flagged. |
| Status and priority | Map `actual` to `active` and `deprecated` to `archived`. Recognize active, draft, archived and critical, high, medium, low. Flag other labels and numeric codes for review because workspace definitions can vary. |
| Tags | Use tag strings or their `title`. Flag extra tag fields. Deduplicate and flag invalid or excess entries. The preview accepts up to 100 tags of up to 200 characters each. |
| Step order | Sort siblings by numeric `position` when all have integer positions. Keep input order for ties or incomplete positions. Project nested steps in depth-first order, recording each original path. |
| Step text | Use `action` or the Gherkin `value` and append `data` to the instruction. Preserve `expected_result` separately. Expected-only steps receive a default instruction. Flag blank steps and text above 16,384 characters per output field. |
| Rich fields | Flag attachments, custom fields, preconditions, postconditions, shared links, parameters, severity and other unmapped fields. The tool neither downloads attachments nor includes their metadata values. |

The machine-readable format is `testimprint-qase-preview/v1`. It describes a proposed mapping. A real destination can have additional limits, permissions and workspace-specific settings. Cloud writes and migration resume are outside this release.

### Privacy and limits

The default report and plain JSON omit case and suite text. They still include source IDs, paths and field names. Treat all reports as private. Detailed previews can contain credentials, links or customer data embedded in source text. The tool does not evaluate Markdown or retrieve linked resources.

Use a regular local UTF-8 file up to 8 MiB with up to 1,000 suites and cases combined. Split larger exports by suite. Hierarchies beyond 12 suite levels are flagged. For safety the parser rejects exports beyond 64 nested suites, 1,000 steps per case, 20 nested step levels or 50,000 field entries. Character limits use JavaScript string lengths.

## Tests and support

```sh
npm test
```

CI runs the synthetic fixture and regression tests on Ubuntu, macOS and Windows using Node.js 22 and 24. Check the JSON format identifier before consuming reports in automation.

[Report a problem](https://github.com/TestImprint/migrate/issues) with the tool version, Node.js version and a minimal synthetic example. Keep real exports, reports and account details private. For help with a private assessment, contact [TestImprint support](mailto:support@testimprint.com).

[MIT license](LICENSE) · [TestImprint developer tools](https://github.com/TestImprint)
