import { z } from 'zod'

export const workspaceDirectoryMediaType = 'application/vnd.kody.directory'

export function isWorkspaceContainer(mediaType: string) {
	return (
		mediaType === workspaceDirectoryMediaType ||
		mediaType === workspacePageMediaType
	)
}

export const workspacePageMediaType = 'application/vnd.kody.page+json'
const pageTextKinds = [
	'paragraph',
	'heading',
	'bullet',
	'numbered',
	'task',
	'quote',
	'callout',
	'code',
	'mermaid',
] as const
/**
 * Editor limit for new or expanded page table rows. Existing oversized tables
 * may remain; the page schema accepts larger dimensions.
 */
export const workspaceTableMaxRows = 100
/**
 * Editor limit for new or expanded page table columns. Existing oversized
 * tables may remain; the page schema accepts larger dimensions.
 */
export const workspaceTableMaxColumns = 30

const uuidError = (issue: z.core.$ZodRawIssue) =>
	issue.input === undefined ? 'Required: a UUID.' : 'Use a UUID string.'
const blockId = z.string({ error: uuidError }).uuid({ error: uuidError })
const pageBlockShapes = [
	{
		id: blockId,
		kind: z.enum(pageTextKinds),
		text: z.string(),
		checked: z.boolean().optional(),
	},
	{ id: blockId, kind: z.literal('file'), fileId: blockId },
	{
		id: blockId,
		kind: z.literal('collapse'),
		title: z.string(),
		text: z.string(),
	},
	{ id: blockId, kind: z.literal('contents') },
	{
		id: blockId,
		kind: z.literal('link'),
		title: z.string(),
		text: z.string(),
	},
	{
		id: blockId,
		kind: z.literal('table'),
		rows: z
			.array(z.array(z.string()).min(1))
			.min(1)
			.refine((rows) => rows.every((row) => row.length === rows[0]?.length), {
				message: 'Every table row needs the same number of cells.',
			}),
	},
] as const
type ObjectsFor<
	Shapes extends ReadonlyArray<z.ZodRawShape>,
	Config extends z.core.$ZodObjectConfig,
> = {
	-readonly [Index in keyof Shapes]: Shapes[Index] extends z.ZodRawShape
		? z.ZodObject<Shapes[Index], Config>
		: never
}
/** One object schema per shape, keeping each tuple member's type. */
function objectsFor<const Shapes extends ReadonlyArray<z.ZodRawShape>>(
	shapes: Shapes,
) {
	return shapes.map((shape) => z.object(shape)) as ObjectsFor<
		Shapes,
		z.core.$strip
	>
}
const pageBlockSchema = z.discriminatedUnion(
	'kind',
	objectsFor(pageBlockShapes),
)
const pageSchema = z
	.object({
		version: z.literal(1),
		blocks: z
			.array(pageBlockSchema)
			.max(250, { error: () => 'A page holds at most 250 blocks.' }),
	})
	.refine(
		({ blocks }) => new Set(blocks.map(({ id }) => id)).size === blocks.length,
	)

export type PageBlock = z.infer<typeof pageBlockSchema>

export function readWorkspacePage(content: string) {
	try {
		const result = pageSchema.safeParse(JSON.parse(content))
		return result.success ? result.data : null
	} catch {
		return null
	}
}

export function writeWorkspacePage(blocks: Array<PageBlock>) {
	return JSON.stringify({ version: 1, blocks })
}

/** Field names of a shape; optional fields end with `?`. */
function shapeFields(shape: z.ZodRawShape) {
	return Object.entries(shape).map(([name, field]) =>
		z.safeParse(field, undefined).success ? name + '?' : name,
	)
}

function shapeKinds(shape: { kind: z.ZodType }) {
	const { kind } = shape
	if (kind instanceof z.ZodEnum) return kind.options.join('|')
	if (kind instanceof z.ZodLiteral) return String(kind.value)
	throw new Error('Page shapes use an enum or literal kind.')
}

/** `kind {field, optional?}` per shape, read from the schema. */
function describeShapes(shapes: ReadonlyArray<{ kind: z.ZodType }>) {
	return shapes
		.map(
			(shape) =>
				`${shapeKinds(shape)} {${shapeFields(shape as z.ZodRawShape).join(', ')}}`,
		)
		.join('; ')
}

/** Common wrong names, keyed by lowercase letters and digits only. */
const fieldAliases: Record<string, string> = {
	op: 'kind',
	type: 'kind',
	action: 'kind',
	after: 'after_id',
	insertafter: 'after_id',
	afterblockid: 'after_id',
	id: 'block_id',
	content: 'text',
	body: 'text',
	cells: 'rows',
}
const comparableName = (name: string) =>
	name.replace(/[^a-z0-9]/gi, '').toLowerCase()

/** Names each unknown field, its right name when known, and the valid fields. */
function unknownFieldsError(noun: string, shape: z.ZodRawShape) {
	const fields = shapeFields(shape)
	const names = Object.keys(shape)
	return (issue: z.core.$ZodRawIssue) => {
		if (issue.code !== 'unrecognized_keys') return undefined
		const input = issue.input as Record<string, unknown>
		const problems = issue.keys.map((key) => {
			const wanted = comparableName(key)
			const suggestion =
				names.find((name) => comparableName(name) === wanted) ??
				names.find((name) => name === fieldAliases[wanted])
			return suggestion && input[suggestion] === undefined
				? `Use "${suggestion}" instead of "${key}".`
				: `Remove "${key}".`
		})
		return `${problems.join(' ')} Fields for the "${String(input.kind)}" ${noun}: ${fields.join(', ')}.`
	}
}

/** Lists every valid kind with its fields when `kind` is missing or wrong. */
function kindError(label: string, shapes: ReadonlyArray<{ kind: z.ZodType }>) {
	return (issue: z.core.$ZodRawIssue) => {
		if (issue.code !== 'invalid_union') return undefined
		const misnamed =
			issue.input && typeof issue.input === 'object'
				? Object.keys(issue.input).find(
						(key) => fieldAliases[comparableName(key)] === 'kind',
					)
				: undefined
		return `${misnamed ? `Use "kind" instead of "${misnamed}".` : `Set "kind" to a valid ${label} kind.`} Valid ${label} kinds and fields: ${describeShapes(shapes)}.`
	}
}

/** Strict object schemas whose unknown-field errors name the right fields. */
function strictObjectsFor<const Shapes extends ReadonlyArray<z.ZodRawShape>>(
	noun: string,
	shapes: Shapes,
) {
	return shapes.map((shape) =>
		z.strictObject(shape, { error: unknownFieldsError(noun, shape) }),
	) as ObjectsFor<Shapes, z.core.$strict>
}

const pagePatchBlockSchema = z
	.discriminatedUnion('kind', strictObjectsFor('block', pageBlockShapes), {
		error: kindError('block', pageBlockShapes),
	})
	.describe('A page block: its id, its kind, and the fields of that kind.')

const afterIdSchema = z
	.union([blockId, z.null()], {
		error: (issue) =>
			issue.input === undefined
				? 'Required: a block UUID, or null to place the block first.'
				: 'Use a block UUID, or null to place the block first.',
	})
	.describe('ID of the block to place this block after; null places it first.')
const pageEditShapes = [
	{
		kind: z.literal('insert'),
		after_id: afterIdSchema,
		block: pagePatchBlockSchema,
	},
	{
		kind: z.literal('replace'),
		block: pagePatchBlockSchema.describe(
			'The whole new block. Its id names the block to replace.',
		),
	},
	{
		kind: z.literal('remove'),
		block_id: blockId.describe('ID of the block to remove.'),
	},
	{
		kind: z.literal('move'),
		block_id: blockId.describe('ID of the block to move.'),
		after_id: afterIdSchema,
	},
] as const
const exampleIds = {
	first: '6f1c2a40-0000-4000-8000-000000000001',
	second: '6f1c2a40-0000-4000-8000-000000000002',
	created: '6f1c2a40-0000-4000-8000-000000000003',
}
const pagePatchExamples = [
	[
		{
			kind: 'insert',
			after_id: exampleIds.first,
			block: { id: exampleIds.created, kind: 'paragraph', text: 'New idea' },
		},
	],
	[
		{
			kind: 'replace',
			block: {
				id: exampleIds.second,
				kind: 'table',
				rows: [
					['Scene', 'Owner'],
					['Opening', 'Writer A'],
				],
			},
		},
	],
	[{ kind: 'move', block_id: exampleIds.second, after_id: null }],
	[{ kind: 'remove', block_id: exampleIds.first }],
]
const pageEditSchema = z.discriminatedUnion(
	'kind',
	strictObjectsFor('operation', pageEditShapes),
	{ error: kindError('operation', pageEditShapes) },
)
export const pagePatchSchema = z.object({
	file_id: blockId,
	write_id: blockId.describe(
		'New UUID per batch. Reuse it only to retry the identical request.',
	),
	base_revision_id: blockId.describe(
		'fileGet headVersion, or revisionId when headVersion is absent.',
	),
	operations: z
		.array(pageEditSchema)
		.min(1)
		.max(100)
		.describe('1 to 100 edits, applied in order as one atomic batch.')
		.meta({ examples: pagePatchExamples }),
})

/** Operation and block kinds with their required and optional fields. */
export const pagePatchShapeSummary = `Operations: ${describeShapes(pageEditShapes)}. Blocks: ${describeShapes(pageBlockShapes)}.`

/** Patch failure with a zero-based operation index, or null for a page-level error. */
export class PagePatchError extends Error {
	readonly operationIndex: number | null
	constructor(operationIndex: number | null, message: string) {
		super(
			operationIndex === null
				? message
				: `operations[${operationIndex}]: ${message}`,
		)
		this.name = 'PagePatchError'
		this.operationIndex = operationIndex
	}
}

/** Apply parsed operations in order and return validated page JSON, or throw PagePatchError. */
export function patchWorkspacePage(
	content: string,
	operations: z.infer<typeof pagePatchSchema>['operations'],
) {
	const page = readWorkspacePage(content)
	if (!page) throw new PagePatchError(null, 'Invalid workspace page contents.')
	const blocks = [...page.blocks]
	const destinationAfter = (index: number, afterId: string | null) => {
		if (afterId === null) return 0
		const after = blocks.findIndex((block) => block.id === afterId)
		if (after < 0)
			throw new PagePatchError(
				index,
				`No block has after_id ${afterId}. Use an id from the current page, or null to place the block first.`,
			)
		return after + 1
	}
	for (const [index, operation] of operations.entries()) {
		if (operation.kind === 'insert') {
			if (blocks.some((block) => block.id === operation.block.id))
				throw new PagePatchError(
					index,
					`A block with id ${operation.block.id} already exists. Use a new UUID for an inserted block, or replace to change it.`,
				)
			blocks.splice(
				destinationAfter(index, operation.after_id),
				0,
				operation.block,
			)
			continue
		}
		const id =
			operation.kind === 'replace' ? operation.block.id : operation.block_id
		const current = blocks.findIndex((block) => block.id === id)
		if (current < 0)
			throw new PagePatchError(
				index,
				`No block has id ${id}. Use an id from the current page.`,
			)
		if (operation.kind === 'replace') {
			blocks[current] = operation.block
			continue
		}
		const [moving] = blocks.splice(current, 1)
		if (operation.kind === 'remove') continue
		if (operation.after_id === id)
			throw new PagePatchError(
				index,
				'Set after_id to a different block, or null to move the block first.',
			)
		blocks.splice(destinationAfter(index, operation.after_id), 0, moving!)
	}
	const result = pageSchema.safeParse({ version: 1, blocks })
	if (!result.success)
		throw new PagePatchError(
			null,
			`The edited page is invalid. ${z.prettifyError(result.error)}`,
		)
	return JSON.stringify(result.data)
}

function markdownText(text: string) {
	return text
		.replace(/[\\\x60*_{}[\]<>#!|]/g, '\\$&')
		.replace(/^(\s*)([-+]|\d+\.) /gm, '$1\\$2 ')
}

/** `http`/`https` URLs without userinfo. Drafts and other strings return null. */
export function workspaceLinkUrl(value: string) {
	try {
		const url = new URL(value.trim())
		if (
			['http:', 'https:'].includes(url.protocol) &&
			!url.username &&
			!url.password
		)
			return url
	} catch {
		// A draft may contain an incomplete URL.
	}
	return null
}

/** Heading blocks with non-empty text, whitespace collapsed. */
export function workspaceHeadings(blocks: Array<PageBlock>) {
	return blocks.flatMap((block) =>
		block.kind === 'heading' && block.text.trim()
			? [{ id: block.id, text: block.text.trim().replace(/\s+/g, ' ') }]
			: [],
	)
}

/** 1-based numbers for consecutive numbered blocks; 0 elsewhere. */
export function workspaceListNumbers(blocks: Array<PageBlock>) {
	let number = 0
	return blocks.map(
		(block) => (number = block.kind === 'numbered' ? number + 1 : 0),
	)
}

/**
 * A readable Markdown export. File blocks emit the caller-supplied `href`;
 * link identity and access control depend on that URL and its destination.
 * Numbered runs stay tight; tables, collapse, contents, links, callouts, and
 * Mermaid render as GitHub-flavored Markdown.
 */
export function workspacePageMarkdown(
	title: string,
	content: string,
	files: Array<{ id: string; name: string; href: string }>,
) {
	const page = readWorkspacePage(content)
	if (!page) throw new Error('Invalid workspace page contents.')
	const assets = new Map(files.map((file) => [file.id, file]))
	const headings = workspaceHeadings(page.blocks)
	const listNumbers = workspaceListNumbers(page.blocks)
	const hasContents = page.blocks.some((block) => block.kind === 'contents')
	const rendered = page.blocks.map((block, index) => {
		if (block.kind === 'contents')
			return headings
				.map(({ id, text }) => `- [${markdownText(text)}](#block-${id})`)
				.join('\n')
		if (block.kind === 'link') {
			const url = workspaceLinkUrl(block.text)
			return url
				? `[${markdownText(block.title.trim() || url.hostname).replaceAll('\n', ' ')}](<${url.href.replaceAll('>', '%3E')}>)`
				: markdownText(block.text)
		}
		if (block.kind === 'file') {
			const asset = assets.get(block.fileId)
			return asset
				? `[${markdownText(asset.name).replaceAll('\n', ' ')}](<${asset.href.replaceAll('>', '%3E')}>)`
				: 'Attachment unavailable'
		}
		if (block.kind === 'table') {
			const [header, ...rows] = block.rows
			const renderRow = (row: Array<string>) =>
				'| ' +
				row
					.map((cell) => markdownText(cell).replaceAll('\n', '<br>'))
					.join(' | ') +
				' |'
			return [
				renderRow(header!),
				renderRow(header!.map(() => '---')),
				...rows.map(renderRow),
			].join('\n')
		}
		if (block.kind === 'collapse') {
			const title =
				block.title
					.replaceAll('&', '&amp;')
					.replaceAll('<', '&lt;')
					.replaceAll('>', '&gt;')
					.replaceAll('\n', ' ') || 'Section'
			return `<details>\n<summary>${title}</summary>\n\n${markdownText(block.text)}\n\n</details>`
		}
		if (block.kind === 'code' || block.kind === 'mermaid') {
			const longest = Math.max(
				0,
				...(block.text.match(/`+/g) ?? []).map((run) => run.length),
			)
			const fence = '`'.repeat(Math.max(3, longest + 1))
			return `${fence}${block.kind === 'mermaid' ? 'mermaid' : ''}\n${block.text}\n${fence}`
		}
		const text = markdownText(block.text)
		if (block.kind === 'heading') {
			const heading = '## ' + text.replaceAll('\n', ' ')
			return hasContents
				? `<a id="block-${block.id}"></a>\n\n${heading}`
				: heading
		}
		if (block.kind === 'numbered') {
			const prefix = `${listNumbers[index]}. `
			return prefix + text.replaceAll('\n', '\n' + ' '.repeat(prefix.length))
		}
		if (block.kind === 'quote' || block.kind === 'callout')
			return (
				(block.kind === 'callout' ? '> [!NOTE]\n' : '') +
				text
					.split('\n')
					.map((line) => '> ' + line)
					.join('\n')
			)
		if (block.kind === 'bullet' || block.kind === 'task') {
			const prefix =
				block.kind === 'bullet' ? '- ' : block.checked ? '- [x] ' : '- [ ] '
			return prefix + text.replaceAll('\n', '\n' + ' '.repeat(prefix.length))
		}
		return text
	})
	return (
		'# ' +
		markdownText(title).replaceAll('\n', ' ') +
		'\n\n' +
		rendered
			.map((block, index) =>
				index === 0 ? block : (listNumbers[index]! > 1 ? '\n' : '\n\n') + block,
			)
			.join('') +
		'\n'
	)
}
