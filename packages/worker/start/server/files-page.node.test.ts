import { beforeEach, expect, test, vi } from 'vitest'

const state = vi.hoisted(() => ({
	list: vi.fn(),
	getFile: vi.fn(),
	enabled: true,
}))
vi.mock('@tanstack/react-start', () => ({
	createServerFn: () => ({
		validator: (schema: { parse: (input: unknown) => unknown }) => ({
			handler:
				(handler: (input: { data: unknown }) => unknown) =>
				async ({ data }: { data: unknown }) =>
					handler({ data: schema.parse(data) }),
		}),
	}),
}))
vi.mock('./collection-context.ts', () => ({
	loadScopedCollection: async () => ({
		bindings: {},
		request: new Request('http://localhost/'),
		user: {
			request: {
				actor: { userId: 'person' },
				org: { id: 'org_acme', slug: 'acme' },
			},
			mcpUser: { userId: 'person' },
		},
	}),
}))
vi.mock('./mutation-context.ts', () => ({
	withWebsiteRead: (_: unknown, run: (context: unknown) => unknown) =>
		run({
			env: {},
			request: new Request('http://localhost/'),
			user: {
				request: { org: { id: 'org_acme', slug: 'acme' } },
				mcpUser: { userId: 'person' },
			},
		}),
}))
vi.mock('../../src/files/feature.ts', () => ({
	fileCollaborationEnabled: async () => state.enabled,
	filesWorkspaceOverride: () => undefined,
}))
vi.mock('../../src/authorization/authorize.ts', () => ({
	isAuthorizedOwner: async () => false,
}))
vi.mock('../../src/mcp/capabilities/registry.ts', () => ({
	getStaticRegistry: async () => ({ capabilityMap: { fileList: 'fileList' } }),
}))
vi.mock('../../src/app/website-capability.ts', () => ({
	callCapabilityAsWebsite: (
		_input: unknown,
		_capability: unknown,
		args: unknown,
	) => state.list(args),
	websiteCapabilityContext: () => 'context',
}))
vi.mock('../../src/files/service.ts', () => ({ getFile: state.getFile }))

import { fileDocumentHead } from '#universal/document-head.ts'
import { loadFilesPage, readFilePreview } from './files.ts'

type Input = {
	orgSlug: string
	fileId?: string
	includeTrash?: true
	knownList?: string
}
const load = loadFilesPage as unknown as (input: {
	data: Input
}) => Promise<Record<string, unknown>>

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const access = { comment: true, write: true, delete: true, manage_access: true }
function file(n: number, change: Record<string, unknown> = {}) {
	return {
		id: id(n),
		name: `Note ${n}.md`,
		mediaType: 'text/markdown',
		metadataVersion: 1,
		revisionId: id(100_000 + n),
		createdAt: '2026-12-01T00:00:00.000Z',
		updatedAt: '2026-12-01T00:00:00.000Z',
		revisions: [],
		access,
		...change,
	}
}
const storage = { includedBytes: 1024, usedBytes: 10, external: false }
function listed(files: Array<ReturnType<typeof file>>) {
	return {
		files,
		context: [],
		nextCursor: null,
		can_create: true,
		writes_enabled: true,
		storage,
	}
}
const opened = (n: number) => ({
	file: { ...file(n), content: 'Opened text', access: undefined },
	access,
})
const bytes = (value: unknown) => JSON.stringify(value).length
const workspace = Array.from({ length: 2000 }, (_, n) => file(n))

beforeEach(() => {
	state.enabled = true
	state.list.mockReset().mockResolvedValue(listed(workspace))
	state.getFile.mockReset().mockImplementation(async (_, n) => ({
		...opened(Number(String(n).slice(-12))),
	}))
})

test('an open that names the list it holds gets the file without the list', async () => {
	const first = await load({ data: { orgSlug: 'acme', fileId: id(1) } })
	expect(first).toMatchObject({ listOmitted: false })
	expect(first.files).toHaveLength(2000)
	expect(bytes(first)).toBeGreaterThan(400_000)

	const next = await load({
		data: {
			orgSlug: 'acme',
			fileId: id(2),
			knownList: first.listVersion as string,
		},
	})
	expect(next).toMatchObject({
		enabled: true,
		files: [],
		trashed: [],
		listOmitted: true,
		listVersion: first.listVersion,
		selected: { file: { id: id(2), content: 'Opened text' }, access },
		can_create: true,
		writes_enabled: true,
		storage,
		canManageStorage: false,
		personId: 'person',
		orgSlug: 'acme',
		head: fileDocumentHead('Note 2.md', 'Files'),
	})
	// The whole answer for one open in a 2,000 file workspace.
	expect(bytes(next)).toBeLessThan(1500)
	// The list is still built for the reader before its version is compared.
	expect(state.list).toHaveBeenCalledTimes(2)
})

test('without a known list the answer is the one sent before this change', async () => {
	state.list.mockResolvedValue(
		listed([file(1), file(2, { trashedAt: '2026-12-02T00:00:00.000Z' })]),
	)
	const page = await load({
		data: { orgSlug: 'acme', fileId: id(1), includeTrash: true },
	})
	const { batchVersion, listVersion, listOmitted, ...sentBefore } = page
	expect(batchVersion).toBe(listVersion)
	expect(listVersion).toMatch(/^[0-9a-f]{64}$/)
	expect(listOmitted).toBe(false)
	expect(sentBefore).toEqual({
		nextCursor: null,
		enabled: true,
		can_create: true,
		writes_enabled: true,
		storage,
		canManageStorage: false,
		personId: 'person',
		collaborationEnabled: true,
		files: [file(1)],
		trashed: [file(2, { trashedAt: '2026-12-02T00:00:00.000Z' })],
		embeds: [],
		selected: {
			file: {
				...file(1),
				content: 'Opened text',
				access: undefined,
			},
			access,
		},
		orgSlug: 'acme',
		head: fileDocumentHead('Note 1.md', 'Files'),
	})
	expect(state.list).toHaveBeenCalledWith({
		include_trash: true,
		focus_id: id(1),
	})
})

test.each([
	['a new file', [...workspace, file(2000)]],
	['a rename', workspace.with(7, file(7, { name: 'Renamed.md' }))],
	['a move', workspace.with(7, file(7, { parentId: id(9) }))],
	['a file sent to Trash', workspace.toSpliced(7, 1)],
	[
		'a lost permission',
		workspace.with(7, file(7, { access: { ...access, write: false } })),
	],
])('%s since the known list sends the whole list again', async (_, after) => {
	const before = await load({ data: { orgSlug: 'acme' } })
	state.list.mockResolvedValue(listed(after))
	const page = await load({
		data: {
			orgSlug: 'acme',
			fileId: id(1),
			knownList: before.listVersion as string,
		},
	})
	expect(page.listOmitted).toBe(false)
	expect(page.files).toEqual(after)
	expect(page.listVersion).not.toBe(before.listVersion)
})

test('a restored file sends both lists again', async () => {
	const trashedAt = '2026-12-02T00:00:00.000Z'
	state.list.mockResolvedValue(listed([file(1), file(2, { trashedAt })]))
	const before = await load({ data: { orgSlug: 'acme', includeTrash: true } })
	expect(before.trashed).toEqual([file(2, { trashedAt })])
	state.list.mockResolvedValue(listed([file(1), file(2)]))
	const page = await load({
		data: {
			orgSlug: 'acme',
			includeTrash: true,
			knownList: before.listVersion as string,
		},
	})
	expect(page).toMatchObject({
		listOmitted: false,
		files: [file(1), file(2)],
		trashed: [],
	})
})

test('opening a file through the page read does not list the reader as a viewer', async () => {
	await load({ data: { orgSlug: 'acme', fileId: id(3) } })
	// Vitest gives one of two overlapping imports of a mocked module the real
	// one, so the context may be either.
	expect(state.getFile).toHaveBeenCalledWith(
		expect.anything(),
		id(3),
		undefined,
		{
			streamBinary: true,
			noteView: false,
		},
	)
})

test('a preview shown inside a page still lists the reader as a viewer', async () => {
	const preview = readFilePreview as unknown as (input: {
		data: { orgSlug: string; fileId: string }
	}) => Promise<unknown>
	await preview({ data: { orgSlug: 'acme', fileId: id(3) } })
	expect(state.getFile).toHaveBeenCalledWith(
		expect.anything(),
		id(3),
		undefined,
		{
			streamBinary: true,
			noteView: true,
		},
	)
})

test.each([
	'File not found.',
	'File access was revoked.',
	'The file store did not answer.',
])(
	'a file that cannot be opened ends the same way whether or not a list is named: %s',
	async (message) => {
		const { listVersion } = await load({ data: { orgSlug: 'acme' } })
		state.getFile.mockRejectedValue(new Error(message))
		const outcome = (knownList?: string) =>
			load({ data: { orgSlug: 'acme', fileId: id(1), knownList } }).then(
				({ files, trashed, listOmitted, ...page }) => ({ page }),
				(error: Error) => ({ failed: error.message }),
			)
		const unnamed = await outcome()
		expect(await outcome(listVersion as string)).toEqual(unnamed)
		// Today each of these fails the read with the service's own message.
		if ('failed' in unnamed) expect(unnamed.failed).toBe(message)
		else expect(unnamed.page.selected).toBeNull()
	},
)

test('a known list is only ever a list version', async () => {
	await expect(
		load({ data: { orgSlug: 'acme', knownList: 'everything' } }),
	).rejects.toThrow(/knownList/)
	// Any other version gets the whole list.
	const page = await load({
		data: { orgSlug: 'acme', knownList: 'a'.repeat(64) },
	})
	expect(page.files).toHaveLength(2000)
})

test('Files that are off answer as before, whatever list is named', async () => {
	state.enabled = false
	expect(
		await load({ data: { orgSlug: 'acme', knownList: 'a'.repeat(64) } }),
	).toEqual({ enabled: false, head: fileDocumentHead(undefined, 'Files') })
})
