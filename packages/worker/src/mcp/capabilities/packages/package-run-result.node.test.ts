import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import type * as AccessCompileModule from '#worker/authorization/access-compile.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { packageRunResultKey } from '#worker/repo/package-check-upload.ts'

const mockModule = vi.hoisted(() => ({
	compileAccessForRequest: vi.fn(),
	resolvePackageOwnerContext: vi.fn(),
	getPackageRunForUser: vi.fn(),
	listWorkflowRunPageForUser: vi.fn(),
}))

vi.mock('#worker/authorization/access-compile.ts', async (importOriginal) => ({
	...(await importOriginal<typeof AccessCompileModule>()),
	compileAccessForRequest: (...args: Array<unknown>) =>
		mockModule.compileAccessForRequest(...args),
}))

vi.mock('#worker/package-registry/package-owner.ts', () => ({
	resolvePackageOwnerContext: (...args: Array<unknown>) =>
		mockModule.resolvePackageOwnerContext(...args),
}))

vi.mock('#worker/package-runtime/package-workflows.ts', () => ({
	getPackageRunForUser: (...args: Array<unknown>) =>
		mockModule.getPackageRunForUser(...args),
	listWorkflowRunPageForUser: (...args: Array<unknown>) =>
		mockModule.listWorkflowRunPageForUser(...args),
}))

const { packageRunResultCapability } = await import('./package-run-result.ts')
const { workflowListCapability } =
	await import('#mcp/capabilities/jobs/workflow-list.ts')

const ownerUserId = ownerIdFromStored('user-1')
const packageId = 'package-1'
const workflowId = 'dynwf-check-1'
const progress = {
	phase: 'artifact_build',
	message: 'Built 2 of 3 artifact chunks.',
	done: 2,
	total: 3,
}

/** An API token narrowed to package scopes: no `job:read`. */
function packageScopedToken() {
	return createMcpCallerContext({
		source: { kind: 'api-token', tokenId: 'token-1' },
		scopes: ['package:read', 'package:write', 'package:publish'],
		baseUrl: 'https://kody.test',
		user: {
			userId: personIdFromStored('user-1'),
			email: 'user-1@example.com',
			displayName: 'user-1',
		},
	})
}

function setup(input: {
	packageId?: string | null
	run: Record<string, unknown> | null
	stored?: Record<string, unknown>
}) {
	for (const mock of Object.values(mockModule)) mock.mockReset()
	mockModule.compileAccessForRequest.mockResolvedValue({
		orgId: ownerUserId,
		epoch: 0,
		isOwner: false,
		orgPermissions: new Set(),
		resourcePermissions: new Map<string, Set<OrgPermission>>([
			[`package:${packageId}`, new Set(['package:read'])],
			['job:job-1', new Set(['job:read'])],
		]),
	})
	mockModule.resolvePackageOwnerContext.mockResolvedValue({ ownerUserId })
	mockModule.getPackageRunForUser.mockImplementation(
		async ({ canRead }: { canRead: (packageId: string | null) => boolean }) =>
			canRead(input.packageId === undefined ? packageId : input.packageId)
				? input.run
				: null,
	)
	const get = vi.fn(async (key: string) =>
		input.stored && key === packageRunResultKey(ownerUserId, workflowId)
			? { json: async () => input.stored }
			: null,
	)
	return { APP_DB: {}, REPO_SESSION_BLOBS: { get } } as unknown as Env
}

test('a token with package scopes only follows a run with packageRunResult, which workflowRunList refuses it', async () => {
	const env = setup({
		run: { status: 'running', progress, lastError: null },
	})
	const ctx = { env, callerContext: packageScopedToken() }

	const list = workflowListCapability.handler({ workflow_id: workflowId }, ctx)
	await expect(list).rejects.toBeInstanceOf(AuthorizationError)
	await expect(list).rejects.toMatchObject({
		code: 'credential_scope',
		permission: 'job:read',
		resource: null,
	})
	expect(mockModule.listWorkflowRunPageForUser).not.toHaveBeenCalled()

	await expect(
		packageRunResultCapability.handler({ workflow_id: workflowId }, ctx),
	).resolves.toEqual({
		available: false,
		kind: null,
		result: null,
		status: 'running',
		progress,
		last_error: null,
		retryable: false,
		retry_hint: null,
	})
	expect(mockModule.getPackageRunForUser).toHaveBeenCalledWith(
		expect.objectContaining({ userId: ownerUserId, id: workflowId }),
	)
})

test('a finished run answers with its status and stored result together', async () => {
	const env = setup({
		run: {
			status: 'errored',
			progress: null,
			lastError: 'packagePublishExternalPush returned checks_failed',
		},
		stored: {
			kind: 'packagePublishExternalPush',
			result: { status: 'checks_failed' },
		},
	})
	await expect(
		packageRunResultCapability.handler(
			{ workflow_id: workflowId },
			{ env, callerContext: packageScopedToken() },
		),
	).resolves.toEqual({
		available: true,
		kind: 'packagePublishExternalPush',
		result: { status: 'checks_failed' },
		status: 'errored',
		progress: null,
		last_error: 'packagePublishExternalPush returned checks_failed',
		retryable: false,
		retry_hint: null,
	})
})

test('a run id that is not a check or publish run answers nothing', async () => {
	const env = setup({ run: null })
	await expect(
		packageRunResultCapability.handler(
			{ workflow_id: workflowId },
			{ env, callerContext: packageScopedToken() },
		),
	).resolves.toEqual({
		available: false,
		kind: null,
		result: null,
		status: null,
		progress: null,
		last_error: null,
		retryable: false,
		retry_hint: null,
	})
})

test('a run Kody failed answers with its reason and how to retry', async () => {
	const env = setup({
		run: {
			status: 'errored',
			progress: null,
			lastError:
				"Kody's workflow engine stopped the run: Dynamic callable workflow payload has no request lineage.",
			retryHint: 'Safe to retry: run the same publish again.',
		},
	})
	await expect(
		packageRunResultCapability.handler(
			{ workflow_id: workflowId },
			{ env, callerContext: packageScopedToken() },
		),
	).resolves.toEqual({
		available: false,
		kind: null,
		result: null,
		status: 'errored',
		progress: null,
		last_error:
			"Kody's workflow engine stopped the run: Dynamic callable workflow payload has no request lineage.",
		retryable: true,
		retry_hint: 'Safe to retry: run the same publish again.',
	})
})

test.each(['other-package', null])(
	'a package grant cannot follow a run outside its package (target %s)',
	async (target) => {
		const env = setup({
			packageId: target,
			run: { status: 'errored', progress, lastError: 'internal details' },
			stored: {
				kind: 'packagePublishExternalPush',
				result: { name: 'private package' },
			},
		})
		await expect(
			packageRunResultCapability.handler(
				{ workflow_id: workflowId },
				{ env, callerContext: packageScopedToken() },
			),
		).resolves.toEqual({
			available: false,
			kind: null,
			result: null,
			status: null,
			progress: null,
			last_error: null,
			retryable: false,
			retry_hint: null,
		})
		expect(env.REPO_SESSION_BLOBS.get).not.toHaveBeenCalled()
	},
)
