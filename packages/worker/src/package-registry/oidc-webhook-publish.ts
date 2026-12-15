import { loadPublishedEntityManifest } from '#worker/repo/published-source.ts'
import { isPackageSourceNotPublishedError } from '#worker/repo/source-not-published-error.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	hasOidcWebhookSenderPin,
	oidcWebhookSenderPinMessage,
	getPackageWebhookOidcJwtPublishVerificationSchema,
	type AuthoredPackageJson,
} from './types.ts'

function unpinnedOidcWebhooks(manifest: AuthoredPackageJson | undefined) {
	return (manifest?.kody?.webhooks ?? []).flatMap(({ name, verification }) =>
		verification?.type === 'oidc-jwt' && !hasOidcWebhookSenderPin(verification)
			? [{ name, verification }]
			: [],
	)
}

export function buildOidcWebhookPublishNotice(
	manifest: AuthoredPackageJson,
	previous?: AuthoredPackageJson,
) {
	const previousWebhooks = previous && unpinnedOidcWebhooksByName(previous)
	const names = unpinnedOidcWebhooks(manifest)
		.filter(
			({ name, verification }) =>
				!previousWebhooks ||
				sameUnpinnedVerification(previousWebhooks.get(name), verification),
		)
		.map(({ name }) => name)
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

function unpinnedOidcWebhooksByName(manifest: AuthoredPackageJson | undefined) {
	return new Map(
		unpinnedOidcWebhooks(manifest).map(({ name, verification }) => [
			name,
			verification,
		]),
	)
}

type UnpinnedVerification = ReturnType<
	typeof unpinnedOidcWebhooks
>[number]['verification']

function sameUnpinnedVerification(
	old: UnpinnedVerification | undefined,
	verification: UnpinnedVerification,
) {
	return (
		old?.issuer === verification.issuer &&
		old.jwksUrl === verification.jwksUrl &&
		old.audience === verification.audience
	)
}

function findNewUnpinnedOidcWebhooks(
	manifest: AuthoredPackageJson,
	previous: AuthoredPackageJson | undefined,
) {
	const previousWebhooks = unpinnedOidcWebhooksByName(previous)
	return unpinnedOidcWebhooks(manifest).flatMap(({ name, verification }) => {
		if (sameUnpinnedVerification(previousWebhooks.get(name), verification)) {
			return []
		}
		const result =
			getPackageWebhookOidcJwtPublishVerificationSchema().safeParse(
				verification,
			)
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
