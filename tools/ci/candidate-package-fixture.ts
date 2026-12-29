import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { loginToApp } from '../mcp-oauth-client.ts'
import { mintCliToken } from '../preview-rehearsal/cli-token.ts'
import { openRehearsalSession } from '../preview-rehearsal/kody-session.ts'
import { measureRelease } from './release-timing.ts'
import { deploymentProbeResult } from './deploy-package-probe.ts'
import { waitForCandidateOrigin } from './worker-release-health.ts'

const org = 'deploy-probe'
const importer = 'probe-importer'
const dependency = 'probe-dependency'

export function candidatePackageFiles(leaf: string, source: string) {
	return [
		{
			path: 'package.json',
			content: JSON.stringify({
				name: `@${org}/${leaf}`,
				version: '1.0.0',
				description: 'Synthetic deployment probe',
				private: true,
				kody: {
					description: 'Synthetic deployment probe',
					...(leaf === importer
						? { dependencies: { [`@${org}/${dependency}`]: '*' } }
						: {}),
				},
				exports: {
					'.': './index.ts',
					...(leaf === dependency ? { './broken': './broken.ts' } : {}),
				},
			}),
		},
		{
			path: 'README.md',
			content:
				'# Synthetic deployment probe\n\n## Intent\n\nVerify saved-package imports during an isolated deployment.\n',
		},
		{
			path: 'AGENTS.md',
			content:
				'# Deployment probe\n\nImport the default export and verify the deployment probe sentinel.\n',
		},
		{ path: 'index.ts', content: source },
		...(leaf === dependency
			? [
					{
						path: 'broken.ts',
						content:
							'export default () => { throw new Error("Synthetic dependency failure") }',
					},
				]
			: []),
	]
}

export async function seedCandidateProbe(input: {
	origin: string
	api: string
	config: string
	broken: boolean
	expectedCommit: string | null
}) {
	const { expectedCommit } = input
	if (expectedCommit !== null)
		await measureRelease('origin-ready', () =>
			waitForCandidateOrigin({ url: input.origin, expectedCommit }),
		)
	const credentials = {
		email: 'release-probe@example.com',
		username: 'release-probe',
		password: randomBytes(32).toString('hex'),
	}
	try {
		await measureRelease('fixture', () =>
			execFileSync(
				process.execPath,
				[
					'tools/seed-test-data.ts',
					'--remote',
					'--env',
					'preview',
					'--config',
					input.config,
					'--no-admin',
					'--email',
					credentials.email,
					'--username',
					credentials.username,
					'--password',
					credentials.password,
					'--member-email',
					'release-probe-member@example.com',
					'--team-org',
					org,
				],
				{ stdio: 'ignore' },
			),
		)
		const cookieHeader = await measureRelease('sign-in', () =>
			loginToApp(input.origin, credentials),
		)
		const session = await measureRelease('connect-mcp', () =>
			openRehearsalSession(input.origin, credentials, {
				orgSlug: org,
				cookieHeader,
			}),
		)
		try {
			const { packages } = (await measureRelease('list', () =>
				session.api('packageList'),
			)) as {
				packages: Array<{ name: string; package_id: string }>
			}
			for (const [leaf, source] of [
				[
					dependency,
					`export default () => ${JSON.stringify(deploymentProbeResult)}`,
				],
				[
					importer,
					`import dependency from 'kody:@${org}/${dependency}${input.broken ? '/broken' : ''}'; export default () => dependency()`,
				],
			] as const) {
				const existing = packages.find(
					(entry) => entry.name === `@${org}/${leaf}`,
				)
				await measureRelease(
					leaf === dependency ? 'save-dependency' : 'save-importer',
					async () => {
						const saved = (await session.api('packageSave', {
							files: candidatePackageFiles(leaf, source),
							...(existing
								? {
										package_id: existing.package_id,
										confirm_destructive_overwrite: true,
									}
								: {}),
						})) as { package_id?: string } | null
						if (!saved?.package_id)
							throw new Error('Package save returned no ID.')
					},
				)
			}
			return {
				mcpOrigin: input.origin,
				apiOrigin: input.api,
				apiOrg: org,
				mcpToken: session.accessToken,
				apiToken: await measureRelease('mint', () =>
					mintCliToken(
						session,
						{ api: input.api },
						'Deployment rehearsal',
						{ lifetime: 'short' },
						['org:execute', 'package:read', 'package:execute'],
					),
				),
				packageImport: `kody:@${org}/${importer}`,
			}
		} finally {
			await measureRelease('close', () => session.close())
		}
	} catch {
		throw new Error('Could not seed isolated deployment probe fixtures.')
	}
}
