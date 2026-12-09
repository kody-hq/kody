import { z } from 'zod'
import { expect, test } from 'vitest'
import { pagePatchSchema, pagePatchShapeSummary } from './workspace-page.ts'

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`

function patchErrors(operations: Array<unknown>) {
	const result = pagePatchSchema.safeParse({
		file_id: id(1),
		write_id: id(2),
		base_revision_id: id(3),
		operations,
	})
	if (result.success) throw new Error('Expected the patch to be rejected.')
	return z.prettifyError(result.error)
}

test('a misnamed operation kind lists every operation kind and its fields', () => {
	const message = patchErrors([
		{
			op: 'insert',
			after_id: null,
			block: { id: id(4), kind: 'paragraph', text: 'Hi' },
		},
	])
	expect(message).toContain('Use "kind" instead of "op".')
	expect(message).toContain(
		'insert {kind, after_id, block}; replace {kind, block}; remove {kind, block_id}; move {kind, block_id, after_id}',
	)
	expect(message).toContain('at operations[0].kind')
	expect(patchErrors([{ type: 'remove', block_id: id(4) }])).toContain(
		'Use "kind" instead of "type".',
	)
})

test('misnamed operation fields name the right field at the operation path', () => {
	const insert = patchErrors([
		{
			kind: 'insert',
			insertAfter: null,
			block: { id: id(4), kind: 'paragraph', text: 'Hi' },
		},
	])
	expect(insert).toContain(
		'Use "after_id" instead of "insertAfter". Fields for the "insert" operation: kind, after_id, block.',
	)
	expect(insert).toContain('at operations[0]')
	expect(insert).toContain(
		'Required: a block UUID, or null to place the block first.',
	)
	const move = patchErrors([
		{ kind: 'remove', block_id: id(4) },
		{ kind: 'move', blockId: id(4), after: null },
	])
	expect(move).toContain(
		'Use "block_id" instead of "blockId". Use "after_id" instead of "after".',
	)
	expect(move).toContain('at operations[1]')
})

test('block errors list valid block kinds, or the fields of the given kind', () => {
	const kind = patchErrors([
		{
			kind: 'insert',
			after_id: null,
			block: { id: id(4), kind: 'text', text: 'Hi' },
		},
	])
	expect(kind).toContain('Set "kind" to a valid block kind.')
	expect(kind).toContain('table {id, kind, rows}')
	expect(kind).toContain('collapse {id, kind, title, text, marks?}')
	expect(kind).toContain('at operations[0].block.kind')
	expect(
		patchErrors([
			{
				kind: 'replace',
				block: { id: id(4), kind: 'collapse', title: 'More', content: 'Body' },
			},
		]),
	).toContain(
		'Use "text" instead of "content". Fields for the "collapse" block: id, kind, title, text, marks?.',
	)
	expect(
		patchErrors([
			{
				kind: 'insert',
				after_id: null,
				block: { id: id(4), kind: 'file', file_id: id(5) },
			},
		]),
	).toContain('Use "fileId" instead of "file_id".')
	expect(
		patchErrors([
			{
				kind: 'insert',
				after_id: null,
				block: { id: id(4), kind: 'table', rows: [['A'], ['B', 'C']] },
			},
		]),
	).toContain('Every table row needs the same number of cells.')
})

test('the shape summary and examples come from the patch schema', () => {
	expect(pagePatchShapeSummary).toContain(
		'Operations: insert {kind, after_id, block};',
	)
	expect(pagePatchShapeSummary).toContain(
		'paragraph|heading|bullet|ordered|numbered|task|quote|callout|code|mermaid {id, kind, text, marks?, checked?, listDepth?}',
	)
	const operations = z.toJSONSchema(pagePatchSchema).properties?.operations
	const examples = (operations as { examples?: Array<Array<{ kind: string }>> })
		.examples
	expect(examples?.map((example) => example[0]?.kind)).toEqual([
		'insert',
		'replace',
		'move',
		'remove',
	])
	for (const example of examples ?? [])
		expect(
			pagePatchSchema.safeParse({
				file_id: id(1),
				write_id: id(2),
				base_revision_id: id(3),
				operations: example,
			}).success,
		).toBe(true)
})
