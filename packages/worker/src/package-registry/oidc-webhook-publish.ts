import { loadPublishedEntityManifest } from '#worker/repo/published-source.ts'
import { isPackageSourceNotPublishedError } from '#worker/repo/source-not-published-error.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	hasOidcWebhookSenderPin,
	oidcWebhookSenderPinMessage,
	packageWebhookOidcJwtPublishVerificationSchema,
	type AuthoredPackageJson,
} from './types.ts'

function unpinnedOidcWebhooks(manifest: AuthoredPackageJson | undefined) {
	return (manifest?.kody?.webhooks ?? []).flatMap(({ name, verification }) =>
		verification?.type === 'oidc-jwt' && !hasOidcWebhookSenderPin(verification)
			? [{ name, verification }]
			: [],
	)
}

export function buildOidcWebhookPublishNotice(manifest: AuthoredPackageJson) {
	const names = unpinnedOidcWebhooks(manifest).map(({ name }) => name)
	return names.length
		? `Warning: Existing oidc-jwt webhooks ${names.map((name) => JSON.stringify(name)).join(', ')} have no sender pin and keep running. ${oidcWebhookSenderPinMessage}`
		: null
}

export async function loadPublishedOidcWebhookNotice(
	input: Parameters<typeof loadPublishedEntityManifest>[0],
) {
	try {
		const { manifest } = await loadPublishedEntityManifest(input)
		return buildOidcWebhookPublishNotice(manifest)
	} catch (error) {
		reportHandledError('load-oidc-webhook-publish-notice', error)
		return null
	}
}

function findNewUnpinnedOidcWebhooks(
	manifest: AuthoredPackageJson,
	previous: AuthoredPackageJson | undefined,
) {
	const previousWebhooks = new Map(
		unpinnedOidcWebhooks(previous).map(({ name, verification }) => [
			name,
			verification,
		]),
	)
	return unpinnedOidcWebhooks(manifest).flatMap(({ name, verification }) => {
		const old = previousWebhooks.get(name)
		if (
			old?.issuer === verification.issuer &&
			old.jwksUrl === verification.jwksUrl &&
			old.audience === verification.audience
		) {
			return []
		}
		const result =
			packageWebhookOidcJwtPublishVerificationSchema.safeParse(verification)
		return result.success
			? []
			: result.error.issues.map(
					({ message }) => `kody.webhooks "${name}": ${message}`,
				)
	})
}

export async function checkOidcWebhookPublish(
	manifest: AuthoredPackageJson,
	context: { env?: Env; userId?: string; sourceId?: string },
) {
	const notice = buildOidcWebhookPublishNotice(manifest)
	if (!notice) return { failures: [], notice: null }
	let previous: AuthoredPackageJson | undefined
	if (context.env && context.userId && context.sourceId) {
		try {
			previous = (
				await loadPublishedEntityManifest({
					env: context.env,
					userId: context.userId,
					sourceId: context.sourceId,
				})
			).manifest
		} catch (error) {
			if (!isPackageSourceNotPublishedError(error)) throw error
		}
	}
	return { failures: findNewUnpinnedOidcWebhooks(manifest, previous), notice }
}
