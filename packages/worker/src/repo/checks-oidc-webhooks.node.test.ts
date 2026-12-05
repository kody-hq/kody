import { expect, test, vi } from 'vitest'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { withRequiredPackageDocs } from './checks-test-docs.ts'
import { createSnapshotFilesWorkspace, runRepoChecks } from './checks.ts'
import type * as PublishedSource from './published-source.ts'

const mockModule = vi.hoisted(() => ({
	loadPublishedEntityManifest: vi.fn(),
}))

vi.mock('./published-source.ts', async (importOriginal) => ({
	...(await importOriginal<typeof PublishedSource>()),
	loadPublishedEntityManifest: mockModule.loadPublishedEntityManifest,
}))

vi.mock('#worker/worker-bundler-modules.ts', async (importOriginal) => ({
	...(await importOriginal<
		typeof import('#worker/worker-bundler-modules.ts')
	>()),
	importWorkerBundler: async () => ({
		async createFileSystemSnapshot(
			entries: AsyncIterable<readonly [string, string]>,
		) {
			const files = new Map<string, string>()
			for await (const [path, content] of entries) files.set(path, content)
			return { read: (path: string) => files.get(path) ?? null }
		},
	}),
}))

function packageFiles(content: string) {
	const files = new Map([
		['package.json', content],
		['src/index.ts', 'export const ready = true\n'],
	])
	withRequiredPackageDocs(files)
	return Object.fromEntries(files)
}

async function runChecks(
	files: Record<string, string>,
	context: {
		env?: Env
		baseUrl?: string
		userId?: string
		sourceId?: string
	} = {},
) {
	return {
		result: await runRepoChecks({
			workspace: createSnapshotFilesWorkspace(files),
			manifestPath: 'package.json',
			sourceRoot: '/',
			deferBundleCheckToRebuild: true,
			typecheckRanOffWorker: true,
			...context,
		}),
	}
}

function findCheck(
	result: Awaited<ReturnType<typeof runRepoChecks>>,
	kind: string,
) {
	return result.results.find((check) => check.kind === kind)
}

const oidcVerification = {
	type: 'oidc-jwt',
	issuer: 'https://idp.acme.dev',
	jwksUrl: 'https://idp.acme.dev/jwks',
	audience: 'https://hooks.example.com/acme-pubsub-push',
}
const senderPinHelp =
	'Pin the claim that identifies the token sender. Prefer verification.sub: OIDC Core requires sub in every ID token. The email claim is optional in OIDC, but pinning verification.email also satisfies this check. See https://kody.codes/docs/credentials#webhook-verification.'

function oidcManifest(
	verification: Record<string, unknown>,
	name = 'pubsub-push',
) {
	return JSON.stringify({
		name: '@acme/push',
		exports: { '.': './src/index.ts' },
		kody: {
			description: 'OIDC push receiver',
			webhooks: [{ name, export: '.', verification }],
		},
	})
}

test('rejects a new oidc-jwt webhook without a sender pin and links to pinning instructions', async () => {
	const { result } = await runChecks(
		packageFiles(oidcManifest(oidcVerification)),
	)
	expect(result.ok).toBe(false)
	expect(findCheck(result, 'manifest')?.message).toContain(senderPinHelp)
})

test('warns on unchanged published unpinned oidc-jwt verification but rejects a new webhook or changed verification', async () => {
	const content = oidcManifest(oidcVerification)
	mockModule.loadPublishedEntityManifest.mockResolvedValueOnce({
		manifest: parseAuthoredPackageJson({ content, mode: 'published' }),
	})
	const source = {
		env: {} as Env,
		baseUrl: 'https://kody.dev',
		userId: 'acme-owner',
		sourceId: 'source-push',
	}
	const { result } = await runChecks(packageFiles(content), source)
	expect(result.ok).toBe(true)
	expect(findCheck(result, 'manifest')).toEqual({
		kind: 'manifest',
		ok: true,
		message: `Validated package.json.\nWarning: Existing oidc-jwt webhooks "pubsub-push" have no sender pin and keep running. ${senderPinHelp}`,
	})
	expect(mockModule.loadPublishedEntityManifest).toHaveBeenCalledWith({
		env: source.env,
		userId: source.userId,
		sourceId: source.sourceId,
	})
	for (const candidate of [
		oidcManifest(oidcVerification, 'new-push'),
		oidcManifest({
			...oidcVerification,
			audience: 'https://hooks.example.com/other',
		}),
	]) {
		mockModule.loadPublishedEntityManifest.mockResolvedValueOnce({
			manifest: parseAuthoredPackageJson({ content, mode: 'published' }),
		})
		const { result } = await runChecks(packageFiles(candidate), source)
		expect(result.ok).toBe(false)
		expect(findCheck(result, 'manifest')?.message).toContain(senderPinHelp)
	}
})

test.each([
	{ pin: 'sub', sub: 'Acme:Push' },
	{ pin: 'email', email: 'push-sender@acme.dev' },
])(
	'accepts an oidc-jwt webhook without a warning when $pin is pinned',
	async ({ pin: _pin, ...senderPin }) => {
		const { result } = await runChecks(
			packageFiles(oidcManifest({ ...oidcVerification, ...senderPin })),
		)
		expect(result.ok).toBe(true)
		expect(findCheck(result, 'manifest')?.message).toBe(
			'Validated package.json.',
		)
	},
)
