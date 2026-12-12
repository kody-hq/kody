import {
	applyD1Migrations,
	runInDurableObject,
	type D1Migration,
} from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import {
	personIdFromStored,
	personalOrgId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { McpCallerError } from '#mcp/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { runBundledModuleWithRegistry } from '#mcp/run-kody-registry.ts'
import { buildKodyModuleBundle } from '#worker/package-runtime/module-graph.ts'
import {
	activateStaticPreview,
	getStaticPackageDeployment,
	reservePackagePreview,
} from '#worker/package-previews/repo.ts'
import { sha256Hex } from '#worker/publish-offload/module-hashes.ts'
import { publishBuildDocumentKey } from '#worker/publish-offload/store.ts'
import { getEntitySourceByEntity } from '#worker/repo/entity-sources.ts'
import type { RepoSession } from '#worker/repo/repo-session-do.ts'
import type { RepoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import { createArtifactsMswHandlers } from '#worker/test-support/artifacts-msw-handlers.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import { createMswWorkerServer } from '#worker/test-support/msw-worker-server.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { seedAccount } from '#worker/test-support/workers-seed.ts'
import {
	packagePreviewCreateCapability,
	packagePreviewPromoteCapability,
} from './previews.ts'
import { savePackageCapability } from './save-package.ts'

const username = 'snapshot-tester'
const packageName = `@${username}/palette`
const baseUrl = 'https://test.kody.dev'

function paletteFiles(importPath: string) {
	return [
		{
			path: 'package.json',
			content: JSON.stringify({
				name: packageName,
				exports: { '.': './palette.js' },
				kody: { id: 'palette', description: 'Reads a default color.' },
			}),
		},
		{ path: 'README.md', content: '# Palette\n\n## Intent\n\nRead a color.' },
		{ path: 'AGENTS.md', content: '# Agents\n\nCall the root export.' },
		{
			path: 'palette.js',
			content: `import { color } from '${importPath}'\nexport default async () => color\n`,
		},
	]
}

async function gitBootstrapSaveFixture() {
	silenceIncidentalRuntimeWarnings()
	const bindings = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
		TEST_AUDIT_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(env.APP_DB, bindings.TEST_MIGRATIONS)
	await applyD1Migrations(env.AUDIT_DB, bindings.TEST_AUDIT_MIGRATIONS)
	const email = `${username}@example.com`
	const stableUserId = testStableUserIdFromEmail(email)
	await seedAccount({ db: env.APP_DB, email, username, stableUserId })
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl,
		user: {
			userId: personIdFromStored(stableUserId),
			email,
			displayName: username,
		},
	})
	const apiBaseUrl = 'https://artifacts.invalid'
	const accountId = 'bootstrap-tests'
	const testEnv = {
		...env,
		CLOUDFLARE_ACCOUNT_ID: accountId,
		CLOUDFLARE_API_TOKEN: 'artifacts-test-token',
		CLOUDFLARE_API_BASE_URL: apiBaseUrl,
	}
	return {
		testEnv,
		callerContext,
		handlers: createArtifactsMswHandlers({ accountId, apiBaseUrl }),
	}
}

test(
	'packageSave reports a platform failure reading AGENTS.md during Git staging',
	{ timeout: 120_000 },
	async () => {
		const { testEnv, callerContext, handlers } = await gitBootstrapSaveFixture()
		using _artifacts = createMswWorkerServer(handlers)
		const storageError = 'Workspace storage failed while reading AGENTS.md'
		const faultingEnv = {
			...testEnv,
			REPO_SESSION: {
				idFromName: (name: string) => env.REPO_SESSION.idFromName(name),
				get(id: DurableObjectId) {
					const stub = env.REPO_SESSION.get(id)
					return {
						bootstrapSource: (
							input: Parameters<RepoSessionRpc['bootstrapSource']>[0],
						) =>
							runInDurableObject(
								stub,
								async (instance: InstanceType<typeof RepoSession>) => {
									const read = instance.fileSystem.readFileBytes.bind(
										instance.fileSystem,
									)
									const spy = vi
										.spyOn(instance.fileSystem, 'readFileBytes')
										.mockImplementation((path) => {
											if (path === '/session/AGENTS.md')
												throw new Error(storageError)
											return read(path)
										})
									try {
										return await instance.bootstrapSource(
											input as Parameters<typeof instance.bootstrapSource>[0],
										)
									} finally {
										spy.mockRestore()
									}
								},
							),
						discardSession: (
							input: Parameters<RepoSessionRpc['discardSession']>[0],
						) => (stub as unknown as RepoSessionRpc).discardSession(input),
					}
				},
			} as Env['REPO_SESSION'],
		}
		const files = [
			...paletteFiles('./colors.js'),
			{ path: 'colors.js', content: "export const color = 'indigo'\n" },
		]
		const save = (files: ReturnType<typeof paletteFiles>) =>
			savePackageCapability.handler(
				{ files, package_id: crypto.randomUUID() },
				{ env: faultingEnv, callerContext },
			)
		const error = await save(files).catch((error: unknown) => error)
		expect(error).not.toBeInstanceOf(McpCallerError)
		expect(error).toMatchObject({ message: storageError })

		const missingDoc = save(files.filter(({ path }) => path !== 'AGENTS.md'))
		await expect(missingDoc).rejects.toBeInstanceOf(McpCallerError)
		await expect(missingDoc).rejects.toThrow('AGENTS.md is missing or empty')
	},
)

test(
	'concurrent package saves stage their own RepoSession files',
	{ timeout: 120_000 },
	async () => {
		const { testEnv, callerContext, handlers } = await gitBootstrapSaveFixture()
		using _artifacts = createMswWorkerServer(handlers)
		const outcomes = await Promise.allSettled(
			Array.from({ length: 8 }, (_, i) =>
				savePackageCapability.handler(
					{
						files: paletteFiles(`./missing-${i}.js`),
						package_id: crypto.randomUUID(),
					},
					{ env: testEnv, callerContext },
				),
			),
		)
		expect(outcomes).toEqual(
			Array.from({ length: 8 }, (_, i) => ({
				status: 'rejected',
				reason: expect.objectContaining({
					name: 'McpCallerError',
					message: expect.stringContaining(`./missing-${i}.js`),
				}),
			})),
		)
	},
)

test(
	'promotes a standalone preview once through normal package creation',
	{ timeout: 120_000 },
	async () => {
		const { testEnv, callerContext } = await gitBootstrapSaveFixture()
		const apiBaseUrl = 'http://127.0.0.1:1'
		const accountId = 'preview-promotion-tests'
		using _artifacts = createMswWorkerServer(
			createArtifactsMswHandlers({ accountId, apiBaseUrl }),
		)
		const ctx = {
			callerContext,
			env: {
				...testEnv,
				CLOUDFLARE_ACCOUNT_ID: accountId,
				CLOUDFLARE_API_BASE_URL: apiBaseUrl,
				CLOUDFLARE_API_SOURCE_SNAPSHOTS: 'true',
			},
		}
		const personId = callerContext.user!.userId
		const orgId = personalOrgId(personId)
		const db = env.APP_DB
		const id = crypto.randomUUID().replaceAll('-', '').slice(0, 24)
		const buildId = crypto.randomUUID()
		const name = 'first-preview'
		await reservePackagePreview({
			db,
			id,
			orgId,
			creatorUserId: personId,
			source: null,
			destinationLeaf: name,
			hostLabel: `p-${id}--first-preview--snapshot-tester`,
			kind: 'static',
		})
		const document = JSON.stringify({
			purpose: 'direct_assets',
			version: 1,
			files: [{ path: 'index.html', size: 0, chunks: [] }],
		})
		const digest = await sha256Hex(document)
		const now = new Date().toISOString()
		const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString()
		await db
			.prepare(`
		INSERT INTO publish_builds (
			id, package_id, source_id, owner_user_id, requester_user_id, org_id,
			status, purpose, document_sha256, origin, ticket_sha256, commit_sha,
			created_at, updated_at, expires_at
		)
		VALUES (?, ?, ?, ?, ?, ?, 'sealed', 'direct_assets', ?, 'cli', 'ticket', '', ?, ?, ?)
	`)
			.bind(buildId, id, id, orgId, personId, orgId, digest, now, now, expires)
			.run()
		await env.REPO_SESSION_BLOBS.put(
			publishBuildDocumentKey(buildId, digest),
			document,
		)
		expect(
			await activateStaticPreview({
				db,
				previewId: id,
				buildId,
				orgId,
				requesterUserId: personId,
			}),
		).not.toBeNull()
		const promote = () =>
			packagePreviewPromoteCapability.handler({ preview_id: id }, ctx)
		const published = await promote()
		expect(published).toMatchObject({
			deployment_digest: digest,
			url: expect.stringContaining(`/packages/${name}/open`),
		})
		const source = await getEntitySourceByEntity(db, {
			userId: orgId,
			entityKind: 'package',
			entityId: published.package_id,
		})
		expect(source?.serving_commit).toBeTruthy()
		expect(
			await getStaticPackageDeployment({
				db,
				orgId,
				packageId: published.package_id,
				sourceId: source!.id,
			}),
		).toEqual({ build_id: buildId, deployment_digest: digest })
		await expect(promote()).rejects.toThrow('already exists')
		expect(
			await packagePreviewCreateCapability.handler({ from: name }, ctx),
		).toMatchObject({
			preview: { kind: 'static', source_package_id: published.package_id },
			upload: { build_id: expect.any(String) },
		})

		const fullStackName = 'full-stack-app'
		const fullStack = await savePackageCapability.handler(
			{
				files: [
					...paletteFiles('./colors.js').filter(
						(file) => file.path !== 'package.json',
					),
					{
						path: 'package.json',
						content: JSON.stringify({
							name: `@${username}/${fullStackName}`,
							exports: { '.': './palette.js' },
							kody: {
								description: 'Serves an app response.',
								app: { entry: './app.js' },
							},
						}),
					},
					{ path: 'colors.js', content: "export const color = 'indigo'\n" },
					{
						path: 'app.js',
						content: "export default () => new Response('Hello')\n",
					},
				],
			},
			ctx,
		)
		await expect(
			packagePreviewCreateCapability.handler({ from: fullStackName }, ctx),
		).rejects.toThrow('Full-stack package app previews are not supported yet')
		expect(
			await db
				.prepare('SELECT id FROM package_previews WHERE source_package_id = ?')
				.bind(fullStack.package_id)
				.first(),
		).toBeNull()
	},
)

test(
	'packageSave refuses dangling imports without moving either publish pointer',
	{ timeout: 120_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const bindings = env as Env & {
			TEST_MIGRATIONS: Array<D1Migration>
			TEST_AUDIT_MIGRATIONS: Array<D1Migration>
		}
		await applyD1Migrations(env.APP_DB, bindings.TEST_MIGRATIONS)
		await applyD1Migrations(env.AUDIT_DB, bindings.TEST_AUDIT_MIGRATIONS)
		const email = `${username}@example.com`
		const stableUserId = testStableUserIdFromEmail(email)
		await seedAccount({ db: env.APP_DB, email, username, stableUserId })
		const personId = personIdFromStored(stableUserId)
		const userId = personalOrgId(personId)
		const callerContext = createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl,
			user: { userId: personId, email, displayName: username },
		})
		const apiBaseUrl = 'http://127.0.0.1:1'
		const accountId = 'snapshot-tests'
		using _artifacts = createMswWorkerServer(
			createArtifactsMswHandlers({ accountId, apiBaseUrl }),
		)
		const testEnv = {
			...env,
			CLOUDFLARE_ACCOUNT_ID: accountId,
			CLOUDFLARE_API_TOKEN: 'artifacts-test-token',
			CLOUDFLARE_API_BASE_URL: apiBaseUrl,
			CLOUDFLARE_API_SOURCE_SNAPSHOTS: 'true',
		}
		const ctx = { env: testEnv, callerContext }
		const save = (args: Parameters<typeof savePackageCapability.handler>[0]) =>
			savePackageCapability.handler(args, ctx)
		const readSource = (entityId: string) =>
			getEntitySourceByEntity(env.APP_DB, {
				userId,
				entityKind: 'package',
				entityId,
			})
		const expectBundleRejection = async (
			saveAttempt: ReturnType<typeof save>,
			path: string,
		) => {
			await expect(saveAttempt).rejects.toBeInstanceOf(McpCallerError)
			await expect(saveAttempt).rejects.toThrow(
				`publish:bundle: Package bundle target(s) import relative module(s) missing from the publish snapshot: "${path}" in "palette.js". Add the file(s), fix the import path(s), or check .kodyignore, then publish again.`,
			)
		}

		const brokenId = crypto.randomUUID()
		const initialFiles = paletteFiles('./colors.js')
		await expectBundleRejection(
			save({ package_id: brokenId, files: initialFiles }),
			'./colors.js',
		)
		expect(await readSource(brokenId)).toMatchObject({
			published_commit: null,
			serving_commit: null,
		})

		const saved = await save({
			files: [
				...initialFiles,
				{ path: 'colors.js', content: "export const color = 'indigo'\n" },
			],
		})
		expect(saved.status).toBe('published')
		const before = await readSource(saved.package_id)
		expect(before?.published_commit).toEqual(expect.any(String))
		expect(before?.serving_commit).toBe(before?.published_commit)

		await expectBundleRejection(
			save({
				package_id: saved.package_id,
				files: paletteFiles('./theme.js'),
				confirm_destructive_overwrite: true,
			}),
			'./theme.js',
		)
		expect(await readSource(saved.package_id)).toMatchObject({
			published_commit: before?.published_commit,
			serving_commit: before?.serving_commit,
		})

		const bundle = await buildKodyModuleBundle({
			env: testEnv,
			baseUrl,
			userId,
			entryPoint: 'entry.js',
			sourceFiles: {
				'entry.js': `import readColor from 'kody:${packageName}'\nexport default async () => readColor()\n`,
			},
		})
		const run = await runBundledModuleWithRegistry(
			testEnv,
			callerContext,
			bundle,
		)
		expect(run.error).toBeUndefined()
		expect(run.result).toBe('indigo')
	},
)
