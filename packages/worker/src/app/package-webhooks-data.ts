import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	listWebhooksForUser,
	type ListedWebhook,
} from '#worker/webhooks/service.ts'
import { boundOrgSlugForUrls } from '#universal/community-links.ts'
import type {
	AccountWebhooksLoaderData,
	PackageWebhookListItem,
	PackageWebhooksLoaderData,
} from '#universal/loader-data.ts'

export type WebhooksUser = Pick<
	AuthenticatedAppUser,
	'username' | 'mcpUser' | 'request'
>

/** Row id shared by the list payloads and the `revealed` entry. */
export function packageWebhookItemId(input: {
	packageKodyId: string
	name: string
	endpointId?: string | null
}) {
	return input.endpointId
		? `${input.packageKodyId}/${input.name}/${input.endpointId}`
		: `${input.packageKodyId}/${input.name}`
}

function toPackageWebhookListItem(
	webhook: ListedWebhook,
): PackageWebhookListItem {
	return {
		id: packageWebhookItemId(webhook),
		packageId: webhook.packageId,
		packageKodyId: webhook.packageKodyId,
		packageName: webhook.packageName,
		name: webhook.name,
		exportName: webhook.exportName,
		description: webhook.description,
		responseMode: webhook.responseMode,
		inputMode: webhook.inputMode,
		rateLimitPerMinute: webhook.rateLimitPerMinute,
		verification: webhook.verification,
		replay: webhook.replay,
		challenge: webhook.challenge,
		minted: webhook.minted,
		endpointId: webhook.endpointId,
		instanceLabel: webhook.instanceLabel,
		handle: webhook.handle,
		urlHost: webhook.urlHost,
		approved: webhook.approved,
		approvalUrl: webhook.approvalUrl,
		urlRecoverable: webhook.urlRecoverable,
		createdAt: webhook.createdAt,
		rotatedAt: webhook.rotatedAt,
		previousUrlActiveUntil: webhook.previousUrlActiveUntil,
	}
}

/**
 * Declared webhooks joined with minted URL state for the signed-in owner,
 * optionally narrowed to one package. The credential URL is deliberately
 * absent; only the package webhooks API's `reveal` intent hands it out.
 */
const listWebhookItems = Effect.fn('package-webhooks-data.listWebhookItems')(
	function* (input: {
		env: Env
		requestUrl: string | URL
		user: WebhooksUser
		kodyId?: string
	}) {
		const baseUrl = getAppBaseUrl({
			env: input.env,
			requestUrl: input.requestUrl,
		})
		const { webhooks, orphanedEndpoints } = yield* legacy(
			'service.listWebhooksForUser',
			() =>
				listWebhooksForUser({
					env: input.env,
					request: input.user.request,
					baseUrl,
					userId: ownerIdFromCaller({
						request: input.user.request,
						user: input.user.mcpUser,
					}),
					kodyId: input.kodyId,
				}),
		)
		return {
			webhooks: webhooks.map(toPackageWebhookListItem),
			orphanedEndpoints: orphanedEndpoints.map((endpoint) => ({
				endpointId: endpoint.endpointId,
				name: endpoint.name,
				instanceLabel: endpoint.instanceLabel,
				handle: endpoint.handle,
				approved: endpoint.approved,
				createdAt: endpoint.createdAt,
			})),
		}
	},
)

/** `/account/webhooks.json`: every package's declared webhooks. */
export const loadAccountWebhooksData = Effect.fn(
	'package-webhooks-data.loadAccountWebhooksData',
)(function* (input: {
	env: Env
	requestUrl: string | URL
	user: WebhooksUser
}): Effect.fn.Return<AccountWebhooksLoaderData, unknown> {
	return {
		ok: true,
		username: boundOrgSlugForUrls(input.user),
		webhooks: (yield* listWebhookItems(input)).webhooks,
	}
})

/** `/profiles/:username/packages/:kodyId/webhooks.json`: one package. */
export const loadPackageWebhooksData = Effect.fn(
	'package-webhooks-data.loadPackageWebhooksData',
)(function* (input: {
	env: Env
	requestUrl: string | URL
	user: WebhooksUser
	kodyId: string
}): Effect.fn.Return<PackageWebhooksLoaderData, unknown> {
	return {
		ok: true,
		username: boundOrgSlugForUrls(input.user),
		kodyId: input.kodyId,
		...(yield* listWebhookItems(input)),
	}
})
