import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import {
	personIdFromStored,
	personalOrgId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { McpCallerError } from '#mcp/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { runBundledModuleWithRegistry } from '#mcp/run-kody-registry.ts'
import { buildKodyModuleBundle } from '#worker/package-runtime/module-graph.ts'
import { getEntitySourceByEntity } from '#worker/repo/entity-sources.ts'
import { createArtifactsMswHandlers } from '#worker/test-support/artifacts-msw-handlers.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import { createMswWorkerServer } from '#worker/test-support/msw-worker-server.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { seedAccount } from '#worker/test-support/workers-seed.ts'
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
		const createCallerContext = () =>
			createMcpCallerContext({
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
		const save = (args: Parameters<typeof savePackageCapability.handler>[0]) =>
			savePackageCapability.handler(args, {
				env: testEnv,
				callerContext: createCallerContext(),
			})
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
			createCallerContext(),
			bundle,
		)
		expect(run.error).toBeUndefined()
		expect(run.result).toBe('indigo')
	},
)
