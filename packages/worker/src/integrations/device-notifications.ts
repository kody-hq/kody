import { parseJsonStringArray } from '@kody-internal/shared/json-parsing.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	deliverDeviceNotification,
	deviceGrantBinding,
	pendingDeviceNotifications,
	readDeviceCompletion,
	type DeviceGrantIdentity,
	type DeviceNotification,
} from './device-completion.ts'
import {
	dispatchIntegrationAuthSucceededSubscriptionEvents,
	type IntegrationAuthConnection,
} from './package-subscriptions.ts'

/** Look up the original credential, even if the sealed session is gone. */
async function notifyDeviceSignIn(env: Env, event: DeviceNotification) {
	const row = await env.APP_DB.prepare(
		`SELECT user_id, name, app_slug, platform_app_slug, oauth_grant_version,
			scopes_json, account_label, description, provider, connected_at, token_refreshed_at
		FROM user_integrations WHERE id=? AND deleted_at IS NULL AND deleting_at IS NULL
			AND auth_failed_at IS NULL AND access_token_encrypted IS NOT NULL`,
	)
		.bind(event.credentialId)
		.first<
			DeviceGrantIdentity &
				Pick<
					IntegrationAuthConnection,
					| 'account_label'
					| 'description'
					| 'provider'
					| 'connected_at'
					| 'token_refreshed_at'
				>
		>()
	if (!row || (await deviceGrantBinding(row)) !== event.binding) return
	await dispatchIntegrationAuthSucceededSubscriptionEvents({
		env,
		userId: row.user_id,
		eventId: event.eventId,
		occurredAt: event.occurredAt,
		credentialId: event.credentialId,
		source: 'oauth_connect',
		retryIncomplete: true,
		integration: {
			name: row.name,
			lane: row.platform_app_slug ? 'platform' : 'user',
			account_label: row.account_label,
			description: row.description,
			provider: row.platform_app_slug ? row.provider : null,
			platform_app_slug: row.platform_app_slug,
			scopes: parseJsonStringArray(row.scopes_json),
			connected_at: row.connected_at,
			token_refreshed_at: row.token_refreshed_at,
		},
	})
}

/** Delivery can fail independently of the receipt returned to the caller. */
export async function resumeDeviceNotification(env: Env, key: string) {
	try {
		const outcome = await readDeviceCompletion(env.APP_DB, key)
		if (!outcome?.notification) return
		await deliverDeviceNotification(env.APP_DB, key, outcome, (event) =>
			notifyDeviceSignIn(env, event),
		)
	} catch (error) {
		reportHandledError('integration-device-notification', error)
	}
}

/** Recover interrupted or failed sends without needing a second client poll. */
export async function drainDeviceNotifications(env: Env) {
	const keys = await pendingDeviceNotifications(env.APP_DB)
	for (const key of keys) await resumeDeviceNotification(env, key)
}
