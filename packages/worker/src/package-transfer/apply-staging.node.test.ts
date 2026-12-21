import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { adminOrgTransferApplyStatusCapability } from '#worker/mcp/capabilities/admin/admin-org-transfer-apply-status.ts'
import {
	buildPublishedCredentialNeedsKvKey,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import type { stagePackageTransferCommit } from '#worker/repo/published-source-sync.ts'
import { RemoteRefNotConfirmedError } from '#worker/repo/remote-ref-not-confirmed-error.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import {
	fakeStep,
	seedCredential,
} from '#worker/test-support/credential-transfer.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import {
	dst,
	env as cryptoEnv,
	now,
	pkgA,
	pkgB,
	src,
} from '#worker/test-support/org-transfer.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import {
	orgTransferApplyInstanceId,
	runOrgTransferApply,
	runPackageTransferDryRunJob,
} from './apply-workflow.ts'

const git = vi.hoisted(() => ({
	verify: vi.fn(),
	reconcile: vi.fn(),
	stage: vi.fn<typeof stagePackageTransferCommit>(),
}))
vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({ listJobsForUser: async () => [] }),
}))
vi.mock('#worker/org-transfer/storage-copy.ts', async (importOriginal) => ({
	...(await importOriginal<object>()),
	isOwnerStorageEmpty: async () => true,
}))
vi.mock('#worker/mcp-client/hub-transfer.ts', () => ({
	mcpClientHubTransferStub: () => ({
		listServerIdsForTransfer: async () => [],
	}),
}))
vi.mock(
	'#worker/repo/isolated-artifact-rebuild.ts',
	async (importOriginal) => ({
		...(await importOriginal<object>()),
		isolatedArtifactRebuildStagingTtlSeconds: 600,
		createIsolatedArtifactRebuildRunner: () => ({
			stage: async () => 'test-staging-key',
			discard: async () => {},
			buildCheck: vi.fn(),
		}),
	}),
)
vi.mock(
	import('#worker/repo/published-source-sync.ts'),
	async (importOriginal) => ({
		...(await importOriginal()),
		verifyStagedPackageTransferCommit: git.verify,
		reconcileStagedPackageTransferBranch: git.reconcile,
		stagePackageTransferCommit: git.stage,
	}),
)
vi.mock(
	'#worker/package-capabilities/compute-package-capability-set.ts',
	() => ({
		computePackageCapabilitySet: async () => ({
			capabilitySet: { fingerprint: 'fixture-capabilities', entries: [] },
			dependencySnapshot: { root: { kodyId: 'alpha' } },
		}),
	}),
)

test.each([
	'clean',
	'expired staging journal',
	'release verification failed',
	'staged Git ref unavailable',
] as const)('combined reviewed workflow apply: %s', async (scenario) => {
	const { db, sqlite, credentialId } = await seedCredential()
	const { kv } = createMemoryKvNamespace()
	const instanceId = orgTransferApplyInstanceId()
	let output: Awaited<ReturnType<typeof runOrgTransferApply>> | undefined
	let targetCursor = { page: 0, next: null as string | null }
	const env = {
		...cryptoEnv,
		...createInMemoryUserMeterEnv().env,
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		BUNDLE_ARTIFACTS_KV: kv,
		OPERATOR_BACKUPS: {
			put: async () => {},
			head: async () => ({ size: 0 }),
		},
		STORAGE_RUNNER: {
			idFromName: (name: string) => name,
			get: () => ({
				countSqlRows: async () => ({}),
				holdForOrgTransfer: async () => targetCursor,
				verifyOrgTransferHold: async () => targetCursor,
				readOrgTransferPage: async ({
					request,
				}: {
					request: { kind: string }
				}) =>
					request.kind === 'kv'
						? { kind: 'kv', entries: [], next: null }
						: { kind: 'schema', objects: [] },
				writeOrgTransferPage: async ({ page, next }: typeof targetCursor) =>
					(targetCursor = { page: page + 1, next }),
				inspectOrgTransferStorage: async () => ({
					cursor: targetCursor,
					kvEntries: 0,
					sqlRows: {},
				}),
				hashOrgTransferPage: async ({
					request,
				}: {
					request: { kind: string }
				}) => ({ kind: request.kind, hash: 'empty', tables: [], next: null }),
				finishOrgTransferHold: async () => true,
			}),
		},
		ORG_TRANSFER_WORKFLOWS: {
			get: async () => ({
				status: async () => ({ status: 'complete', output }),
			}),
		},
	} as unknown as Env
	const rewrite = { from: '@bradhave/beta', to: '@haveman/beta' }
	sqlite
		.prepare('UPDATE saved_packages SET user_id = ?, name = ? WHERE id = ?')
		.run(dst, rewrite.to, pkgB)
	sqlite
		.prepare("UPDATE entity_sources SET user_id = ? WHERE id = 'src-beta'")
		.run(dst)
	sqlite
		.prepare("UPDATE entity_sources SET manifest_path = 'package.json'")
		.run()
	sqlite.prepare('DELETE FROM user_storage_buckets').run()
	sqlite
		.prepare(`INSERT INTO enablements (
			id, org_id, package_id, trigger_kind, trigger_name, instance_id,
			enabler_user_id, state, origin, enabled_at, updated_at
		) VALUES ('disabled-cron', ?, ?, 'cron', 'daily', 'daily', 'person-brad', 'off', 'enabled', ?, ?)`)
		.run(src, pkgA, now, now)
	for (const [sourceId, name] of [
		['src-alpha', '@bradhave/alpha'],
		['src-gamma', '@bradhave/gamma'],
	] as const) {
		await writePublishedSourceSnapshot({
			env,
			source: (await getEntitySourceById(db, sourceId))!,
			files: {
				'package.json': JSON.stringify({
					name,
					version: '1.0.0',
					kody: {
						description: 'Fixture package',
						...(sourceId === 'src-alpha' && {
							dependencies: { [rewrite.from]: '*' },
						}),
					},
				}),
			},
		})
		await kv.put(
			buildPublishedCredentialNeedsKvKey({
				sourceId,
				publishedCommit: 'commit-1',
			}),
			'[]',
		)
	}
	sqlite.prepare('DELETE FROM published_bundle_artifacts').run()
	const previousStage = git.stage.getMockImplementation()
	git.stage.mockImplementation(async (request) => {
		const ref = {
			ref: `refs/kody/staged/${request.contentHash}`,
			commit: 'reviewed-commit',
			branch: 'main',
		}
		await request.beforePush?.(ref)
		return ref
	})
	try {
		const selection = {
			actor: { userId: 'person-brad', username: 'bradhave' },
			baseUrl: 'https://example.test',
			fromOrgId: src,
			toOrgId: dst,
			packageIds: [pkgA],
			credentialIds: [credentialId],
			dependencyRewrites: [rewrite],
			enablements: 'leave' as const,
		}
		const dryRunJobId = 'combined-reviewed-job'
		const reviewed = await runPackageTransferDryRunJob({
			env,
			instanceId: dryRunJobId,
			payload: { ...selection, dryRun: true },
			step: fakeStep().step,
			startedAt: Date.now(),
		})
		expect(reviewed).toMatchObject({
			outcome: 'complete',
			plan: { refusals: [], fingerprint: expect.any(String) },
			credential_use_scan: {
				source_users: [],
				blockers: [],
				next_cursor: null,
			},
		})
		expect(reviewed.plan?.sourceReferenceScan?.next_cursor).toBeNull()
		const snapshot = 'Stage package artifacts 1 snapshot'
		const apply = fakeStep({
			before(name) {
				if (name === 'apply' && scenario === 'release verification failed')
					git.verify.mockRejectedValueOnce(new Error('internal Git error'))
				if (name === snapshot && scenario === 'staged Git ref unavailable')
					git.verify.mockRejectedValueOnce(
						new RemoteRefNotConfirmedError({
							ref: 'refs/kody/staged/reviewed',
							expectedCommit: 'reviewed-commit',
							observedCommit: null,
						}),
					)
				if (name === snapshot && scenario === 'expired staging journal')
					sqlite
						.prepare(
							'UPDATE org_transfer_staging SET expires_at_ms = 0 WHERE transfer_id = ?',
						)
						.run(instanceId)
			},
		})
		output = await runOrgTransferApply({
			env,
			instanceId,
			payload: {
				...selection,
				dryRunJobId,
				expectedFingerprint: reviewed.plan!.fingerprint,
			},
			step: apply.step,
		})
		const status = await adminOrgTransferApplyStatusCapability.handler(
			{ instanceId },
			{
				env,
				callerContext: createMcpCallerContext({
					baseUrl: selection.baseUrl,
					source: { kind: 'mcp-oauth' },
					user: {
						userId: personIdFromStored(selection.actor.userId),
						username: selection.actor.username,
						email: 'admin@example.test',
						displayName: 'Admin',
						roles: ['admin'],
					},
				}),
			},
		)
		if (scenario === 'clean') {
			expect(status.result).toMatchObject({
				outcome: 'applied',
				applied: true,
				failure: null,
			})
		} else if (scenario === 'expired staging journal') {
			expect(status.result).toMatchObject({
				outcome: 'refused',
				applied: false,
				refusals: [
					{
						code: 'plan_drifted',
						message: expect.stringContaining(snapshot),
					},
				],
				failure: {
					failed_step: snapshot,
					code: 'staging_inactive',
					message: 'Staged artifact plan is no longer active.',
					recovery: expect.stringContaining(
						'Run a fresh dry run and apply promptly',
					),
				},
			})
			expect(apply.names.filter((name) => name === snapshot)).toHaveLength(4)
			expect(apply.names).not.toContain('apply')
		} else if (scenario === 'staged Git ref unavailable') {
			expect(status.result).toMatchObject({
				outcome: 'refused',
				applied: false,
				refusals: [{ code: 'plan_drifted' }],
				failure: {
					failed_step: snapshot,
					code: 'staged_git_ref_unavailable',
					message: 'The reviewed Git ref could not be verified.',
					recovery: expect.stringContaining(
						'publish or reconcile the source branch. Then run a fresh dry run.',
					),
				},
			})
		} else {
			expect(status.result).toMatchObject({
				outcome: 'refused',
				applied: false,
				refusals: [{ code: 'plan_drifted' }],
				failure: {
					failed_step: 'verify_staged_release',
					code: 'staging_checkpoint_failed',
					message: 'The staged release could not be verified.',
					recovery: expect.stringContaining('Check workflow logs'),
				},
			})
		}
		expect(apply.names).toContain(snapshot)
		const owner = scenario === 'clean' ? dst : src
		expect(
			sqlite
				.prepare('SELECT user_id FROM saved_packages WHERE id = ?')
				.get(pkgA),
		).toEqual({ user_id: owner })
		expect(
			sqlite
				.prepare(
					'SELECT b.user_id FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id WHERE e.id = ?',
				)
				.get(credentialId),
		).toEqual({ user_id: owner })
		expect(
			sqlite
				.prepare(
					"SELECT org_id, state FROM enablements WHERE id = 'disabled-cron'",
				)
				.get(),
		).toEqual({ org_id: src, state: 'off' })
	} finally {
		git.stage.mockReset()
		if (previousStage) git.stage.mockImplementation(previousStage)
	}
})
