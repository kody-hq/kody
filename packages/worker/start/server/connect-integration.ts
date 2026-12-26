import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { normalizeProviderKey } from '@kody-internal/shared/url-hosts.ts'

const scope = z.object({ orgSlug: z.string().optional() })
export const readConnectIntegration = createServerFn({ method: 'GET' })
	.validator(
		scope.extend({ name: z.string().min(1), app: z.string().optional() }),
	)
	.handler(async ({ data }) => {
		const { withWebsiteRead } = await import('./mutation-context.ts')
		return withWebsiteRead(
			{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
			async ({ env, user }) => {
				const { loadAccountIntegrationByName } =
					await import('../../src/app/account-integrations-data.ts')
				return {
					integration: await loadAccountIntegrationByName(
						env,
						user,
						data.name,
						{ appSlug: data.app },
					),
				}
			},
		)
	})

// Keep submission identifiers out of URLs and caches. The authenticated
// workspace and person, never browser-supplied IDs, select the receipt.
export const checkConnectSubmission = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z.string().min(1),
			attemptId: z.uuid(),
			name: z.string().min(1).max(512),
			platformAppSlug: z.string().min(1).max(512),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteRead } = await import('./mutation-context.ts')
		return withWebsiteRead(
			{ scope: { orgSlug: data.orgSlug } },
			async ({ env, user }) => {
				const { readBrowserCompletion } =
					await import('../../src/integrations/browser-completion.ts')
				return {
					saved: await readBrowserCompletion(env.APP_DB, {
						orgId: user.request.org.id,
						actorId: user.mcpUser.userId,
						name: normalizeProviderKey(data.name),
						platformAppSlug: normalizeProviderKey(data.platformAppSlug),
						attemptId: data.attemptId,
					}),
				}
			},
		)
	})

export const readConnectChooser = createServerFn({ method: 'GET' })
	.validator(scope)
	.handler(async ({ data }) => {
		const { withWebsiteRead } = await import('./mutation-context.ts')
		return withWebsiteRead(
			{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
			async ({ env, user }) => {
				const [{ loadConnectOauthChooser }, { loadResourceListScope }] =
					await Promise.all([
						import('../../src/app/connect-oauth-chooser.ts'),
						import('../../src/authorization/authorize.ts'),
					])
				return loadConnectOauthChooser({
					env,
					userId: user.request.org.id,
					listScope: await loadResourceListScope(
						{ env, request: user.request },
						'integration:read',
						'credential',
					),
				})
			},
		)
	})
