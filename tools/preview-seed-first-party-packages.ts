/**
 * Installs real first-party packages into the preview seed account so search
 * ranking can be checked on a PR preview (label
 * `preview-seed:first-party-packages`). Sources come from the public package
 * git routes on kody.codes, are renamed into the seed user's scope, and are
 * saved through `packageSave` like any other package. Re-running updates them
 * in place.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isExecutedDirectly } from './node-runtime.ts'
import { callCapability } from './preview-rehearsal/cli-token.ts'
import { openRehearsalSession } from './preview-rehearsal/kody-session.ts'

/** First-party integration packages installed into the preview seed account so search ranking and fresh-account `packageSave` publish checks cover all of them. */
export const previewFirstPartyPackages = [
	'cloudflare',
	'github',
	'stripe',
	'notion',
	'postmark',
	'jira',
	'telegram',
	'dropbox',
	'doppler',
	'slack',
	'linear',
	'sentry',
	'resend',
	'discord',
	'vercel',
	'fly',
	'x',
] as const

export const previewFirstPartySourceOrigin = 'https://kody.codes'
export const previewSeedScope = 'user-me'

export type PreviewPackageFile = { path: string; content: string }

/**
 * Text files of a `@kody/<name>` checkout with the package's own name moved
 * to `@<scope>/<name>`. Binary files are dropped (`packageSave` takes text).
 */
export function scopePreviewFirstPartyFiles(input: {
	name: string
	scope: string
	files: ReadonlyArray<{ path: string; content: Buffer }>
}): Array<PreviewPackageFile> {
	const ownName = new RegExp(`@kody/${input.name}(?![\\w-])`, 'g')
	return input.files
		.filter((file) => !file.content.includes(0))
		.map((file) => ({
			path: file.path,
			content: file.content
				.toString('utf8')
				.replace(ownName, `@${input.scope}/${input.name}`),
		}))
}

export function readPreviewSeedOrigin(value: string | undefined) {
	const origin = (value ?? '').replace(/\/+$/, '')
	const { protocol, hostname } = new URL(origin || 'https://invalid')
	if (
		protocol !== 'https:' ||
		!/^kody-[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(hostname)
	) {
		throw new Error(
			`PREVIEW_ORIGIN must be an https kody preview on workers.dev (got ${JSON.stringify(origin)}). Production is never allowed.`,
		)
	}
	return origin
}

function readCheckout(name: string) {
	const dir = mkdtempSync(join(tmpdir(), `kody-first-party-${name}-`))
	try {
		execFileSync(
			'git',
			[
				'clone',
				'--quiet',
				`${previewFirstPartySourceOrigin}/@kody/${name}.git`,
				dir,
			],
			{ stdio: ['ignore', 'ignore', 'inherit'] },
		)
		const commit = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], {
			encoding: 'utf8',
		}).trim()
		const paths = execFileSync('git', ['-C', dir, 'ls-files', '-z'], {
			encoding: 'utf8',
		})
			.split('\0')
			.filter(Boolean)
		const files = paths.map((path) => ({
			path,
			content: readFileSync(join(dir, path)),
		}))
		return { commit, files }
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

export type PreviewFirstPartyCheckout = {
	commit: string
	files: ReadonlyArray<{ path: string; content: Buffer }>
}

export async function installPreviewFirstPartyPackages(input: {
	packages: ReadonlyArray<string>
	scope: string
	existingPackages: ReadonlyArray<{ package_id: string; name: string }>
	readPackageCheckout: (name: string) => PreviewFirstPartyCheckout
	savePackage: (args: Record<string, unknown>) => Promise<unknown>
	log?: (message: string) => void
}) {
	const failures: Array<{ name: string; message: string }> = []
	for (const name of input.packages) {
		const scopedName = `@${input.scope}/${name}`
		try {
			const { commit, files } = input.readPackageCheckout(name)
			const existing = input.existingPackages.find(
				(entry) => entry.name === scopedName,
			)
			// The `api` tool, not `execute`: saving a large package can outlast
			// the execute sandbox time limit.
			const saved = (await input.savePackage({
				files: scopePreviewFirstPartyFiles({
					name,
					scope: input.scope,
					files,
				}),
				// The upstream manifests are public (`private: false`), as in production.
				confirm_private_visibility_change: true,
				...(existing
					? {
							package_id: existing.package_id,
							confirm_destructive_overwrite: true,
						}
					: {}),
			})) as { package_id?: unknown } | null
			if (typeof saved?.package_id !== 'string') {
				throw new Error(
					`packageSave for ${scopedName} did not finish: ${JSON.stringify(saved)}`,
				)
			}
			input.log?.(
				`${existing ? 'Updated' : 'Installed'} ${scopedName} from @kody/${name} at ${commit.slice(0, 12)}`,
			)
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			failures.push({ name: scopedName, message })
			input.log?.(`Failed ${scopedName}: ${message}`)
		}
	}
	if (failures.length > 0) {
		const summary = failures
			.map((failure) => `- ${failure.name}: ${failure.message}`)
			.join('\n')
		throw new Error(
			`Failed to save ${failures.length} of ${input.packages.length} first-party packages:\n${summary}`,
		)
	}
}

async function main() {
	const origin = readPreviewSeedOrigin(process.env.PREVIEW_ORIGIN)
	const session = await openRehearsalSession(
		origin,
		{
			email: 'me@kentcdodds.com',
			username: previewSeedScope,
			password: 'ilikecode',
		},
		{ orgSlug: previewSeedScope },
	)
	const { packages } = await callCapability<{
		packages: Array<{ package_id: string; name: string }>
	}>(session, 'packageList')
	await installPreviewFirstPartyPackages({
		packages: previewFirstPartyPackages,
		scope: previewSeedScope,
		existingPackages: packages,
		readPackageCheckout: readCheckout,
		savePackage: (args) => session.api('packageSave', args),
		log: (message) => console.error(message),
	})
}

if (isExecutedDirectly(import.meta.url)) {
	await main()
}
