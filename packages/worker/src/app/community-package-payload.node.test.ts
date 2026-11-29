import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { readmeForPackagePage } from './community-package-payload.ts'

const mocks = vi.hoisted(() => ({ readme: vi.fn(), highlight: vi.fn() }))
vi.mock('#app/package-files-data.ts', () => ({
	loadOwnerPackageReadme: mocks.readme,
	loadPackagePageHasAgentsDocs: vi.fn(),
	resolvePackagePageReadmeImageBaseHref: vi.fn(),
}))
vi.mock('#app/highlight-code.ts', () => ({
	highlightMarkdownFences: mocks.highlight,
}))
const input = {
	env: {} as Env,
	request: new Request('https://example.com/@owner/plain-repo'),
	listingReadme: null,
	ownerSourceId: 'source',
	ownerUserId: 'owner',
	viewerIsOwner: false,
	isPrivate: false,
}
beforeEach(() => {
	vi.clearAllMocks()
	mocks.readme.mockReturnValue(
		Effect.succeed({ content: '# HEAD README', commit: 'head' }),
	)
	mocks.highlight.mockReturnValue(Effect.succeed([]))
})
test('public guests receive plain repository README and its actual commit', async () => {
	expect(await runEdge(readmeForPackagePage(input))).toEqual({
		readmeContent: '# HEAD README',
		readmeCommit: 'head',
		readmeFences: [],
	})
	expect(mocks.readme).toHaveBeenCalledOnce()
})
test('private repository fallback requires the owner', async () => {
	expect(
		await runEdge(readmeForPackagePage({ ...input, isPrivate: true })),
	).toEqual({
		readmeContent: null,
		readmeCommit: null,
		readmeFences: [],
	})
	expect(mocks.readme).not.toHaveBeenCalled()
	await runEdge(
		readmeForPackagePage({ ...input, isPrivate: true, viewerIsOwner: true }),
	)
	expect(mocks.readme).toHaveBeenCalledOnce()
})
