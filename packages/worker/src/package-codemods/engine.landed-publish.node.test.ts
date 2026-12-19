import { expect, test } from 'vitest'
import { writePublishedPublishChecksVersion } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { explicitWebhookUrlSecretVerificationCodemodId } from './codemods/0012-explicit-webhook-url-secret-verification.ts'
import {
	ambientFiles,
	cleanFiles,
	codemodId,
	createEnv,
	getMocks,
	loadedSource,
	mockSinglePackage,
	savedPackage,
	setupMocks,
	step,
} from './engine.node.test-support.ts'

const mocks = getMocks()
const branch = `kody/codemod-${codemodId}`

function landOnFirstPublishThenReset(
	pkg: ReturnType<typeof savedPackage>,
	publishedAttempt = 0,
) {
	mockSinglePackage(pkg)
	const before = loadedSource({
		files: ambientFiles(),
		publishedCommit: 'commit-before',
		repoId: `repo-${pkg.kodyId}`,
		sourceId: pkg.sourceId,
		userId: pkg.userId,
	})
	let published = {
		...before,
		source: { ...before.source, published_attempt: 0 },
	}
	mocks.loadPackageSourceBySourceId.mockImplementation(async () => published)
	mocks.publishFromExternalRef.mockImplementationOnce(async () => {
		const branchWrite = mocks.writePackageCodemodBranch.mock.calls[0]?.[0] as
			| { files: Record<string, string> }
			| undefined
		published = {
			...before,
			files: branchWrite?.files ?? before.files,
			source: {
				...before.source,
				published_commit: 'commit-landed',
				published_attempt: publishedAttempt,
			},
		}
		throw new Error('Durable Object exceeded its CPU time limit and was reset.')
	})
	return before
}

test('a publish that lands and then errors is finished for the landed commit', async () => {
	setupMocks()
	const { env } = createEnv()
	const pkg = savedPackage('pkg-landed-unsealed')
	const before = landOnFirstPublishThenReset(pkg)
	mocks.publishFromExternalRef.mockResolvedValueOnce({
		status: 'already_published',
		published_commit: 'commit-landed',
		checks_rerun: true,
	})

	const result = await step(env, {
		mode: 'apply',
		filters: { packageIds: [pkg.id] },
	})

	expect(result.items[0]).toMatchObject({
		status: 'applied',
		afterCommit: 'commit-landed',
		error: null,
	})
	expect(mocks.publishFromExternalRef).toHaveBeenCalledTimes(2)
	expect(mocks.publishFromExternalRef.mock.calls[1]?.[0]).toMatchObject({
		sourceId: before.source.id,
		userId: pkg.userId,
		newCommit: 'commit-landed',
		expectedHead: 'commit-landed',
		branch,
		credentialNeedsApproved: true,
	})
})

test('a seal for an earlier attempt cannot skip a landed codemod recovery', async () => {
	setupMocks()
	const { env } = createEnv()
	const pkg = savedPackage('pkg-landed-old-seal')
	const before = landOnFirstPublishThenReset(pkg, 3)
	await writePublishedPublishChecksVersion({
		env,
		sourceId: before.source.id,
		publishedCommit: 'commit-landed',
		publishedAttempt: 1,
	})
	mocks.publishFromExternalRef.mockResolvedValueOnce({
		status: 'already_published',
		published_commit: 'commit-landed',
		checks_rerun: true,
	})
	await step(env, { mode: 'apply', filters: { packageIds: [pkg.id] } })
	expect(mocks.publishFromExternalRef).toHaveBeenCalledTimes(2)
	expect(mocks.publishFromExternalRef.mock.calls[1]?.[0]).toMatchObject({
		newCommit: 'commit-landed',
		expectedPublishedCommit: 'commit-landed',
	})
})

test('a landed publish that already sealed is not published again', async () => {
	setupMocks()
	const { env } = createEnv()
	const pkg = savedPackage('pkg-landed-sealed')
	const before = landOnFirstPublishThenReset(pkg)
	await writePublishedPublishChecksVersion({
		env,
		sourceId: before.source.id,
		publishedCommit: 'commit-landed',
	})

	const result = await step(env, {
		mode: 'apply',
		filters: { packageIds: [pkg.id] },
	})

	expect(result.items[0]).toMatchObject({
		status: 'applied',
		afterCommit: 'commit-landed',
		error: null,
	})
	expect(mocks.publishFromExternalRef).toHaveBeenCalledOnce()
})

test('a landed publish whose finish fails stays applied and names the failure', async () => {
	setupMocks()
	const { env } = createEnv()
	const pkg = savedPackage('pkg-landed-finish-fails')
	landOnFirstPublishThenReset(pkg)
	mocks.publishFromExternalRef.mockRejectedValueOnce(
		new Error('Repo session is unavailable.'),
	)

	const result = await step(env, {
		mode: 'apply',
		filters: { packageIds: [pkg.id] },
	})

	expect(result.items[0]).toMatchObject({
		status: 'applied',
		afterCommit: 'commit-landed',
	})
	expect(result.items[0]?.error).toMatch(
		/live at commit-landed, but finishing its publish failed: Repo session is unavailable\./,
	)
})

test.each([
	{ tip: 'commit-live', finishes: true },
	{ tip: 'commit-other', finishes: false },
])(
	'a later apply finishes an unsealed live codemod commit (branch tip $tip)',
	async ({ tip, finishes }) => {
		setupMocks()
		const { env } = createEnv()
		const pkg = savedPackage(`pkg-late-${tip}`)
		mocks.listSavedPackagesByUserId.mockResolvedValue([pkg])
		const live = loadedSource({
			files: cleanFiles(),
			publishedCommit: 'commit-live',
			repoId: `repo-late-${tip}`,
			sourceId: pkg.sourceId,
			userId: pkg.userId,
		})
		mocks.loadPackageSourceBySourceId.mockResolvedValue(live)
		mocks.resolveArtifactSourceBranchTip.mockResolvedValue(tip)
		mocks.publishFromExternalRef.mockResolvedValueOnce({
			status: 'already_published',
			published_commit: 'commit-live',
			checks_rerun: true,
		})

		const result = await step(env, {
			mode: 'apply',
			filters: { packageIds: [pkg.id] },
		})

		expect(result.items[0]).toMatchObject({ status: 'clean', error: null })
		expect(mocks.resolveArtifactSourceBranchTip).toHaveBeenCalledWith(
			env,
			live.source.repo_id,
			branch,
		)
		if (finishes) {
			expect(mocks.publishFromExternalRef).toHaveBeenCalledOnce()
			expect(mocks.publishFromExternalRef.mock.calls[0]?.[0]).toMatchObject({
				newCommit: 'commit-live',
				expectedHead: 'commit-live',
				branch,
			})
		} else {
			expect(mocks.publishFromExternalRef).not.toHaveBeenCalled()
		}
	},
)

test('a later apply leaves a sealed live codemod commit alone', async () => {
	setupMocks()
	const { env } = createEnv()
	const pkg = savedPackage('pkg-late-sealed')
	mocks.listSavedPackagesByUserId.mockResolvedValue([pkg])
	const live = loadedSource({
		files: cleanFiles(),
		publishedCommit: 'commit-live',
		repoId: 'repo-late-sealed',
		sourceId: pkg.sourceId,
		userId: pkg.userId,
	})
	mocks.loadPackageSourceBySourceId.mockResolvedValue(live)
	mocks.resolveArtifactSourceBranchTip.mockResolvedValue('commit-live')
	await writePublishedPublishChecksVersion({
		env,
		sourceId: live.source.id,
		publishedCommit: 'commit-live',
	})

	const result = await step(env, {
		mode: 'apply',
		filters: { packageIds: [pkg.id] },
	})

	expect(result.items[0]).toMatchObject({ status: 'clean', error: null })
	expect(mocks.resolveArtifactSourceBranchTip).not.toHaveBeenCalled()
	expect(mocks.publishFromExternalRef).not.toHaveBeenCalled()
})

test('a later apply finishes an unsealed live codemod commit that left manual findings', async () => {
	setupMocks()
	const { env } = createEnv()
	const pkg = savedPackage('pkg-late-manual', {
		kodyId: 'webhook-pkg',
		sourceId: 'source-late-manual',
	})
	mocks.listSavedPackagesByUserId.mockResolvedValue([pkg])
	const live = loadedSource({
		files: {
			'package.json': `${JSON.stringify(
				{
					name: '@user/webhook-pkg',
					exports: { '.': './index.ts' },
					kody: {
						id: 'webhook-pkg',
						description: 'Webhook package with no verification declared.',
						webhooks: [{ path: '/hooks/demo' }],
					},
				},
				null,
				'\t',
			)}\n`,
			'index.ts': 'export {}\n',
		},
		publishedCommit: 'commit-live',
		repoId: 'repo-late-manual',
		sourceId: pkg.sourceId,
		userId: pkg.userId,
	})
	mocks.loadPackageSourceBySourceId.mockResolvedValue(live)
	mocks.resolveArtifactSourceBranchTip.mockResolvedValue('commit-live')
	mocks.publishFromExternalRef.mockResolvedValueOnce({
		status: 'already_published',
		published_commit: 'commit-live',
		checks_rerun: true,
	})

	const result = await step(env, {
		mode: 'apply',
		codemodId: explicitWebhookUrlSecretVerificationCodemodId,
	})

	expect(result.items[0]).toMatchObject({ status: 'needs_manual', error: null })
	expect(mocks.publishFromExternalRef).toHaveBeenCalledOnce()
	expect(mocks.publishFromExternalRef.mock.calls[0]?.[0]).toMatchObject({
		newCommit: 'commit-live',
		branch: `kody/codemod-${explicitWebhookUrlSecretVerificationCodemodId}`,
	})
})
