import type * as AccessCompileModule from '#worker/authorization/access-compile.ts'
import { orgPermissions } from '@kody-internal/shared/org-permissions.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { packageRunResultKey } from '#worker/repo/package-run-staging-keys.ts'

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
const workflowId = 'dynwf-check-1'
const progress = {
	phase: 'artifact_build',
	message: 'Built 2 of 3 artifact chunks.',
	done: 2,
	total: 3,
}

/** An API token of an Owner, narrowed to package scopes: no `job:read`. */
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
	run: Record<string, unknown> | null
	stored?: Record<string, unknown>
	workflowId?: string
}) {
	for (const mock of Object.values(mockModule)) mock.mockReset()
	mockModule.compileAccessForRequest.mockResolvedValue({
		orgId: ownerUserId,
		epoch: 0,
		isOwner: true,
		orgPermissions: new Set(orgPermissions),
		resourcePermissions: new Map(),
	})
	mockModule.resolvePackageOwnerContext.mockResolvedValue({ ownerUserId })
	mockModule.getPackageRunForUser.mockResolvedValue(input.run)
	const get = vi.fn(async (key: string) =>
		input.stored &&
		key === packageRunResultKey(ownerUserId, input.workflowId ?? workflowId)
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

	await expect(
		workflowListCapability.handler({ workflow_id: workflowId }, ctx),
	).rejects.toBeInstanceOf(AuthorizationError)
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

test('a package-scoped token can poll the winning reconcile workflow until it completes', async () => {
	const deduped = {
		status: 'deduped',
		winning_workflow_id: 'dynwf-reconcile-winner',
	}
	const workflowId = deduped.winning_workflow_id
	const callerContext = packageScopedToken()
	const running = setup({ run: { status: 'running' }, workflowId })
	await expect(
		packageRunResultCapability.handler(
			{ workflow_id: workflowId },
			{ env: running, callerContext },
		),
	).resolves.toMatchObject({
		available: false,
		status: 'running',
		result: null,
	})
	const stored = {
		kind: 'packagePublishReconciledPush',
		result: { status: 'published', commit: 'commit-new' },
	}
	const complete = setup({ run: { status: 'complete' }, stored, workflowId })
	await expect(
		packageRunResultCapability.handler(
			{ workflow_id: workflowId },
			{ env: complete, callerContext },
		),
	).resolves.toEqual({
		available: true,
		status: 'complete',
		...stored,
		progress: null,
		last_error: null,
		retryable: false,
		retry_hint: null,
	})
})

test('a run id that is not a check or publish run answers nothing even with a stored blob', async () => {
	const env = setup({
		run: null,
		stored: { kind: 'packagePublishReconciledPush' },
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
