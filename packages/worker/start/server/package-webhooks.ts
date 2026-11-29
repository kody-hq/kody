import type { PackageWebhooksDenied } from '#universal/loader-data.ts'
import { packageWebhookApprovalHref } from '../package-webhook-approval.ts'
import {
	packageWebhookEndpointInput,
	packageWebhookInput,
} from '#universal/package-access-mutations.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
export const loadPackageWebhooks = createServerFn({ method: 'GET' })
	.validator((input: { username: string; kodyId: string }) => {
		if (
			!input ||
			typeof input.username !== 'string' ||
			typeof input.kodyId !== 'string' ||
			!input.username ||
			!input.kodyId
		)
			throw notFound()
		return { username: input.username, kodyId: input.kodyId }
	})
	.handler(async ({ data }) => {
		const [
			{ env },
			{ getRequest, setResponseHeader },
			{ getEnv },
			{ setAuthSessionSecret },
			{ readPackageWebhooksData },
		] = await Promise.all([
			import('cloudflare:workers'),
			import('@tanstack/react-start/server'),
			import('../../src/app/env.ts'),
			import('../../src/app/auth-session.ts'),
			import('../../src/app/handlers/package-webhooks.ts'),
		])
		const bindings = getEnv(env)
		setAuthSessionSecret(bindings.COOKIE_SECRET)
		setResponseHeader('Cache-Control', 'no-store')
		const original = getRequest()
		const result = await readPackageWebhooksData(original, data, bindings)

		if (result.status === 401) throw redirect({ href: '/login' })
		if (result.status === 404) throw notFound()
		if (result.status === 403)
			return { ok: false, error: result.error } satisfies PackageWebhooksDenied
		const payload = result.data
		return {
			...payload,
			webhooks: payload.webhooks.map((webhook) => ({
				...webhook,
				approvalUrl: packageWebhookApprovalHref({
					username: payload.username,
					kodyId: payload.kodyId,
					webhookName: webhook.name,
					approvalUrl: webhook.approvalUrl,
					endpointId: webhook.endpointId,
				}),
			})),
		}
	})

export const mintPackageWebhook = createServerFn({ method: 'POST' })
	.validator(packageWebhookInput)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { mintPackageWebhook } =
			await import('../../src/app/handlers/package-webhooks.ts')
		return withWebsiteMutation(
			{},
			async ({ request, env }) =>
				(
					await mintPackageWebhook({
						request,
						env,
						params: { username: data.username, kodyId: data.kodyId },
						webhookName: data.webhookName,
						endpointId: data.endpointId,
						createInstance: data.createInstance,
						instanceLabel: data.instanceLabel,
					})
				).data,
		)
	})
export const rotatePackageWebhook = createServerFn({ method: 'POST' })
	.validator(packageWebhookInput)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { rotatePackageWebhook } =
			await import('../../src/app/handlers/package-webhooks.ts')
		return withWebsiteMutation(
			{},
			async ({ request, env }) =>
				(
					await rotatePackageWebhook({
						request,
						env,
						params: { username: data.username, kodyId: data.kodyId },
						webhookName: data.webhookName,
						endpointId: data.endpointId,
						createInstance: data.createInstance,
						instanceLabel: data.instanceLabel,
					})
				).data,
		)
	})
export const revealPackageWebhook = createServerFn({ method: 'POST' })
	.validator(packageWebhookInput)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { revealPackageWebhook } =
			await import('../../src/app/handlers/package-webhooks.ts')
		return withWebsiteMutation(
			{},
			async ({ request, env }) =>
				(
					await revealPackageWebhook({
						request,
						env,
						params: { username: data.username, kodyId: data.kodyId },
						webhookName: data.webhookName,
						endpointId: data.endpointId,
						createInstance: data.createInstance,
						instanceLabel: data.instanceLabel,
					})
				).data,
		)
	})
export const removeOrphanedPackageWebhookEndpoint = createServerFn({
	method: 'POST',
})
	.validator(packageWebhookEndpointInput)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { removeOrphanedPackageWebhookEndpoint } =
			await import('../../src/app/handlers/package-webhooks.ts')
		return withWebsiteMutation(
			{},
			async ({ request, env }) =>
				(
					await removeOrphanedPackageWebhookEndpoint({
						request,
						env,
						params: { username: data.username, kodyId: data.kodyId },
						endpointId: data.endpointId,
					})
				).data,
		)
	})
