import { createServerFn, createServerOnlyFn } from '@tanstack/react-start'
import { z } from 'zod'
import { routes } from '#universal/routes.ts'

const orgSlug = z.string().regex(/^[a-zA-Z0-9_-]+$/)

const extensionContext = createServerOnlyFn(async (slug: string) => {
	const [{ loadScopedCollection }, { websiteCapabilityContext }] =
		await Promise.all([
			import('./collection-context.ts'),
			import('#app/website-capability.ts'),
		])
	const {
		bindings: env,
		user,
		request,
	} = await loadScopedCollection({
		orgSlug: slug,
		section: 'integrations',
		returnTo: routes.orgIntegrations.href({ orgSlug: slug }),
	})
	return websiteCapabilityContext({ env, user, request })
})

export const loadDeviceExtensions = createServerFn({ method: 'GET' })
	.validator(
		z.object({ orgSlug, cursor: z.string().min(1).max(1024).optional() }),
	)
	.handler(async ({ data }) => {
		const { deviceExtensionListCapability } =
			await import('#mcp/capabilities/execution-contexts/device-extensions.ts')
		const { extensions, machines, nextCursor } =
			await deviceExtensionListCapability.handler(
				{ cursor: data.cursor },
				await extensionContext(data.orgSlug),
			)
		return {
			extensions: extensions.map(
				({ id, name, description, platform, keywords }) => ({
					id,
					name,
					description,
					platform,
					keywords,
				}),
			),
			machines,
			nextCursor,
		}
	})

// The website can only check access. Neither the action nor the command
// input is supplied by the browser, and no conversation data is returned.
export const checkDeviceExtension = createServerFn({ method: 'POST' })
	.validator(
		z
			.object({
				orgSlug,
				extension: z.string().min(1).max(80),
				context: z.string().min(1).max(255),
			})
			.strict(),
	)
	.handler(async ({ data }) => {
		const { deviceExtensionCallCapability } =
			await import('#mcp/capabilities/execution-contexts/device-extensions.ts')
		const status = await deviceExtensionCallCapability.handler(
			{ extension: data.extension, context: data.context, action: 'status' },
			await extensionContext(data.orgSlug),
		)
		return z
			.object({
				checks: z.array(z.object({ label: z.string(), value: z.string() })),
				nextSteps: z.array(z.string()),
			})
			.parse(status)
	})
