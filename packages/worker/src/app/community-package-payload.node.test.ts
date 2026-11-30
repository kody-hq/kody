import { beforeEach, expect, test, vi } from 'vitest'
import {
	loadPublicSecurityAudit,
	readmeForPackagePage,
} from './community-package-payload.ts'

const mocks = vi.hoisted(() => ({
	readme: vi.fn(),
	highlight: vi.fn(),
	savedPackage: vi.fn(),
	publicAudit: vi.fn(),
}))
vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: mocks.savedPackage,
}))
vi.mock('#worker/package-capabilities/security-audit-state.ts', () => ({
	loadPublicPackageSecurityAudit: mocks.publicAudit,
}))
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
	mocks.readme.mockResolvedValue({ content: '# HEAD README', commit: 'head' })
	mocks.highlight.mockResolvedValue([])
})
test('public guests receive plain repository README and its actual commit', async () => {
	expect(await readmeForPackagePage(input)).toEqual({
		readmeContent: '# HEAD README',
		readmeCommit: 'head',
		readmeFences: [],
	})
	expect(mocks.readme).toHaveBeenCalledOnce()
})
test('private repository fallback requires the owner', async () => {
	expect(await readmeForPackagePage({ ...input, isPrivate: true })).toEqual({
		readmeContent: null,
		readmeCommit: null,
		readmeFences: [],
	})
	expect(mocks.readme).not.toHaveBeenCalled()
	await readmeForPackagePage({ ...input, isPrivate: true, viewerIsOwner: true })
	expect(mocks.readme).toHaveBeenCalledOnce()
})
test('the public payload carries the audit only through the internet-visible gate', async () => {
	const env = { APP_DB: {} } as Env
	expect(
		await loadPublicSecurityAudit(env, {
			ownerUserId: 'owner',
			packageId: null,
		}),
	).toBeNull()
	expect(mocks.savedPackage).not.toHaveBeenCalled()

	mocks.savedPackage.mockResolvedValueOnce(null)
	expect(
		await loadPublicSecurityAudit(env, {
			ownerUserId: 'owner',
			packageId: 'p',
		}),
	).toBeNull()
	expect(mocks.publicAudit).not.toHaveBeenCalled()

	const savedPackage = { id: 'p', isInternetVisible: true }
	mocks.savedPackage.mockResolvedValueOnce(savedPackage)
	mocks.publicAudit.mockResolvedValueOnce({ verdict: 'pass' })
	expect(
		await loadPublicSecurityAudit(env, {
			ownerUserId: 'owner',
			packageId: 'p',
		}),
	).toEqual({ verdict: 'pass' })
	expect(mocks.savedPackage).toHaveBeenLastCalledWith(env.APP_DB, {
		userId: 'owner',
		packageId: 'p',
	})
	expect(mocks.publicAudit).toHaveBeenCalledWith(env.APP_DB, savedPackage)
})
