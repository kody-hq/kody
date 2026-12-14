import { renderTransactionalEmail } from '#app/email/template.ts'
import { resolveTransactionalEmailConfig } from '#worker/email/sender-config.ts'
import * as Sentry from '@sentry/cloudflare'
import { noticeOneOwner } from './owner-notice.ts'

export async function notifyKodyMigrationOwners(input: {
	env: Env
	baseUrl: string
	codemodId: string
	items: Array<{ userId: string; kodyId: string; packageId: string }>
}) {
	const byOwner = new Map<
		string,
		Array<{ kodyId: string; packageId: string }>
	>()
	for (const item of input.items) {
		const packages = byOwner.get(item.userId) ?? []
		packages.push({ kodyId: item.kodyId, packageId: item.packageId })
		byOwner.set(item.userId, packages)
	}
	if (byOwner.size === 0) return
	const emailConfig = resolveTransactionalEmailConfig({ env: input.env })
	if (!emailConfig || !input.env.BUNDLE_ARTIFACTS_KV) {
		Sentry.captureMessage(
			'Kody package migration owner notice is unconfigured.',
			{
				level: 'warning',
				tags: { operation: 'kody-package-codemod-owner-notice' },
			},
		)
		return
	}
	const appBaseUrl = emailConfig.appBaseUrl || input.baseUrl
	for (const [ownerId, packages] of byOwner) {
		try {
			await noticeOneOwner({
				env: input.env,
				kv: input.env.BUNDLE_ARTIFACTS_KV,
				emailConfig,
				noticeId: `codemod-${input.codemodId}`,
				ownerId,
				buildEmail: () =>
					renderTransactionalEmail({
						appBaseUrl,
						subject: 'A Kody migration is ready for review',
						preheader:
							packages.length === 1
								? `Review the migration for ${packages[0]!.kodyId}.`
								: `Review migrations for ${packages.length} packages.`,
						heading: 'A Kody migration is ready for review',
						body: [
							`Kody prepared a platform migration for ${packages.length === 1 ? 'your package' : 'your packages'}.`,
							...packages.map(
								(pkg) =>
									`${pkg.kodyId}: ${new URL(`/account/packages/${encodeURIComponent(pkg.packageId)}`, appBaseUrl).toString()}`,
							),
							'Review each package merge request and merge or reject the migration.',
						],
						action: {
							label: 'Review your packages',
							url: new URL('/account/packages', appBaseUrl).toString(),
						},
						footnote:
							"You're receiving this because you own a Kody package with a platform migration.",
					}),
				dryRun: false,
				onPreview: () => {},
			})
		} catch (error) {
			Sentry.captureException(error, {
				tags: { operation: 'kody-package-codemod-owner-notice' },
				extra: { codemodId: input.codemodId, ownerId },
			})
		}
	}
}
