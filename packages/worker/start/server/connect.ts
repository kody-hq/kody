import type { AccountSecretsLoaderData } from '#universal/loader-data.ts'
import type { z } from 'zod'
import { createServerFn, createServerOnlyFn } from '@tanstack/react-start'
import { redirect, notFound } from '@tanstack/react-router'
import {
	connectSecretsSchema,
	connectOauthSchema,
	connectWebhookSchema,
	connectWebhookDecisionSchema,
} from '../connect-input.ts'
import { routes } from '#universal/routes.ts'
/** `/connect/secrets` reads come from `/@{slug}/-/connect/secrets`, the org in the path. */
function pagePath(path: string, orgSlug: string | undefined) {
	return path === '/connect/secrets' && orgSlug
		? routes.orgConnectSecrets.href({ orgSlug })
		: path
}
async function context(
	path:
		| '/connect/secrets'
		| '/connect/oauth'
		| '/connect/webhook-apply'
		| '/connect/secret-set',
	input: { orgSlug?: string; search: Array<[string, string]> },
) {
	const { withWebsiteRead, WebsiteAuthenticationError } =
		await import('./mutation-context.ts')
	const { loadDocumentHead } = await import('./document-head.ts')
	const search = new URLSearchParams(input.search).toString()
	const href = pagePath(path, input.orgSlug) + (search ? `?${search}` : '')
	try {
		return await withWebsiteRead(
			{ scope: input.orgSlug ? { orgSlug: input.orgSlug } : undefined },
			async ({ env: bindings, request, user }) => ({
				bindings,
				request,
				user,
				loadDocumentHead,
				search: search ? `?${search}` : '',
			}),
		)
	} catch (error) {
		if (error instanceof WebsiteAuthenticationError)
			throw redirect({
				href: `/login?redirectTo=${encodeURIComponent(href)}`,
				statusCode: 302,
			})
		if (error instanceof Error && error.message === 'Organization not found.')
			throw notFound()
		throw error
	}
}
export const readConnectSecrets = createServerOnlyFn(
	async function readConnectSecrets(
		path: '/connect/secrets' | '/connect/secret-set',
		data: z.infer<typeof connectSecretsSchema>,
	) {
		const { bindings, user, loadDocumentHead, search } = await context(
			path,
			data,
		)
		const [
			{ loadAccountSecretsSelection, approvalSecretsMissingErrors },
			{ loadPlacementApproval },
			{ findApprovalSecretsInOtherOrgs },
			{ normalizeBulkPackageSecretApprovalNames },
		] = await Promise.all([
			import('../../src/app/account-secrets-data.ts'),
			import('../../src/app/credential-placement-approval.ts'),
			import('../../src/app/secret-approval-other-orgs.ts'),
			import('../../src/mcp/secrets/package-approval-url.ts'),
		])
		const [selection, placement] = await Promise.all([
			loadAccountSecretsSelection({
				env: bindings,
				user,
				selectedSecretId: data.selectedSecretId,
				approval: data.approval,
				hostApprovalSearch:
					path === '/connect/secrets' &&
					data.orgSlug &&
					data.placement.length === 0 &&
					!data.placementCredentialId
						? search
						: undefined,
			}),
			path !== '/connect/secrets'
				? null
				: loadPlacementApproval({
						env: bindings,
						user,
						names: data.approval.names,
						parts: data.placement,
						credentialId: data.placementCredentialId ?? null,
						target: data.approval,
					}),
		])
		const approvalOrgSlug = user.request?.org.slug ?? null
		const approvalNames = normalizeBulkPackageSecretApprovalNames(
			data.approval.names.flatMap((value) => value.split(',')),
		)
		const scopedNames = new Set(
			selection.scopedHostApprovalLinks?.map(({ name }) => name),
		)
		const fallbackNames = approvalNames.filter((name) => !scopedNames.has(name))
		const missingUserSecrets =
			path === '/connect/secrets' &&
			data.approval.scope === 'user' &&
			fallbackNames.length > 0 &&
			selection.approvalError &&
			approvalSecretsMissingErrors.has(selection.approvalError)
		const [approvalOtherOrgs, oauthHostApproval] = missingUserSecrets
			? await Promise.all([
					findApprovalSecretsInOtherOrgs({
						env: bindings,
						user,
						names: fallbackNames,
					}),
					data.approval.hosts.length > 0 &&
					!placement &&
					!data.approval.packageId
						? import('../../src/app/oauth-host-approval-targets.ts').then(
								({ findOAuthHostApprovalTargets }) =>
									findOAuthHostApprovalTargets({
										env: bindings,
										request: user.request,
										names: fallbackNames,
									}),
							)
						: null,
				])
			: [[], null]
		const scoped: AccountSecretsLoaderData = {
			...selection,
			approvalOrg: approvalOrgSlug
				? { slug: approvalOrgSlug, fromLink: Boolean(data.orgSlug) }
				: null,
			approvalOtherOrgs,
			oauthHostApprovalTargets: oauthHostApproval?.targets,
			oauthHostApprovalUnmatchedNames: oauthHostApproval?.unmatchedNames,
		}
		const payload: AccountSecretsLoaderData = placement
			? { ...scoped, ...placement }
			: scoped
		return {
			payload,
			head: loadDocumentHead(
				path === '/connect/secrets' ? 'connectSecrets' : 'connectSecretSet',
				pagePath(path, data.orgSlug),
				{ accountSecrets: payload },
				search,
			),
		}
	},
)
export const loadConnectSecrets = createServerFn({ method: 'GET' })
	.validator(connectSecretsSchema)
	.handler(({ data }) => readConnectSecrets('/connect/secrets', data))
/**
 * `/connect/secrets` without an org in its path: send the viewer to
 * `/@{slug}/-/connect/secrets` when the owning org is clear (the `org` param,
 * the one org holding the named secrets, or the viewer's current org), and
 * return the orgs to choose from when several hold them.
 * Remove when: legacy `/connect/secrets` hits stay at zero.
 */
export const resolveLegacyConnectSecrets = createServerFn({ method: 'GET' })
	.validator(connectSecretsSchema)
	.handler(async ({ data }) => {
		const search = new URLSearchParams(data.search)
		search.delete('org')
		const target = (
			orgSlug: string,
			disposition: string,
			names?: ReadonlyArray<string>,
		) => {
			console.info('legacy_connect_secrets_hit', { disposition })
			// Bulk approval refuses the whole request if one name lacks Write.
			if (names) {
				search.delete('name')
				search.delete('names')
				if (names.length === 1) search.set('name', names[0]!)
				else search.set('names', names.join(','))
			}
			const query = search.toString()
			return redirect({
				href: `${routes.orgConnectSecrets.href({ orgSlug })}${query ? `?${query}` : ''}`,
				statusCode: 302,
				headers: { 'Cache-Control': 'private, no-store' },
			})
		}
		if (data.orgSlug) throw target(data.orgSlug, 'org_param')
		const { bindings, user, loadDocumentHead } = await context(
			'/connect/secrets',
			{ search: data.search },
		)
		const currentOrgSlug = user.request?.org.slug || user.username
		if (data.approval.scope !== 'user')
			throw target(currentOrgSlug, 'current_org')
		const [
			{ findApprovalSecretOwnerOrgs },
			{ normalizeBulkPackageSecretApprovalNames },
		] = await Promise.all([
			import('../../src/app/secret-approval-other-orgs.ts'),
			import('../../src/mcp/secrets/package-approval-url.ts'),
		])
		const owners = await findApprovalSecretOwnerOrgs({
			env: bindings,
			user,
			names: normalizeBulkPackageSecretApprovalNames(
				data.approval.names.flatMap((value) => value.split(',')),
			),
		})
		if (owners.length === 1)
			throw target(owners[0]!.slug, 'owner_org', owners[0]!.names)
		if (owners.length === 0) throw target(currentOrgSlug, 'current_org')
		console.info('legacy_connect_secrets_hit', { disposition: 'chooser' })
		return {
			orgs: owners,
			preselected: owners.some((org) => org.slug === currentOrgSlug)
				? currentOrgSlug
				: owners[0]!.slug,
			head: loadDocumentHead('connectSecrets', '/connect/secrets'),
		}
	})
export const loadConnectWebhookApply = createServerFn({ method: 'GET' })
	.validator(connectWebhookSchema)
	.handler(async ({ data }) => {
		const { bindings, user, loadDocumentHead, search } = await context(
			'/connect/webhook-apply',
			data,
		)
		const { loadConnectWebhookApplyData } =
			await import('../../src/app/connect-webhook-apply-data.ts')
		const payload = await loadConnectWebhookApplyData({
			env: bindings,
			user,
			handle: data.handle,
			fingerprint: data.fingerprint,
		})
		return {
			payload,
			head: loadDocumentHead(
				'connectWebhookApply',
				'/connect/webhook-apply',
				{ connectWebhookApply: payload },
				search,
			),
		}
	})
export const loadConnectOauth = createServerFn({ method: 'GET' })
	.validator((input: z.input<typeof connectOauthSchema>) => {
		const result = connectOauthSchema.safeParse(input)
		if (!result.success) {
			if (result.error.issues.some((issue) => issue.path[0] === 'orgSlug'))
				throw notFound()
			throw result.error
		}
		return result.data
	})
	.handler(async ({ data }) => {
		const { loadConnectOauthLoaderData } =
			await import('../../src/app/handlers/connect-oauth.ts')
		if (!data.provider?.trim() && (data.code || data.error)) {
			if (data.orgSlug) {
				const { verifySession } = await import('./shell.ts')
				await verifySession({ data: { orgSlug: data.orgSlug } })
			}

			const [
				{ getRequest, setResponseHeader },
				{ env },
				{ getEnv },
				{ loadDocumentHead },
			] = await Promise.all([
				import('@tanstack/react-start/server'),
				import('cloudflare:workers'),
				import('#app/env.ts'),
				import('./document-head.ts'),
			])
			setResponseHeader('Cache-Control', 'private, no-store')
			const payload = await loadConnectOauthLoaderData(
				getEnv(env),
				getRequest(),
				data,
			)
			const search = new URLSearchParams(data.search).toString()
			return {
				payload,
				head: loadDocumentHead(
					'connectOauth',
					'/connect/oauth',
					{ connectOauth: payload },
					search ? `?${search}` : '',
				),
			}
		}
		const { bindings, request, user, loadDocumentHead, search } = await context(
			'/connect/oauth',
			data,
		)
		const payload = await loadConnectOauthLoaderData(
			bindings,
			request,
			data,
			user,
		)
		if ('pinnedReconnectHref' in payload && payload.pinnedReconnectHref) {
			throw redirect({ href: payload.pinnedReconnectHref, statusCode: 302 })
		}
		return {
			payload,
			head: loadDocumentHead(
				'connectOauth',
				'/connect/oauth',
				{ connectOauth: payload },
				search,
			),
		}
	})

export const approveWebhookApply = createServerFn({ method: 'POST' })
	.validator(connectWebhookDecisionSchema)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { approveConnectWebhookApply } =
			await import('../../src/app/connect-webhook-apply-data.ts')
		const { orgSlug, handle, fingerprint } = data
		return withWebsiteMutation(
			{ scope: orgSlug ? { orgSlug } : undefined },
			async ({ env, user }) =>
				approveConnectWebhookApply({ env, user, handle, fingerprint }),
		)
	})
export const rejectWebhookApply = createServerFn({ method: 'POST' })
	.validator(connectWebhookDecisionSchema)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { rejectConnectWebhookApply } =
			await import('../../src/app/connect-webhook-apply-data.ts')
		const { orgSlug, handle, fingerprint } = data
		return withWebsiteMutation(
			{ scope: orgSlug ? { orgSlug } : undefined },
			async ({ env, user }) =>
				rejectConnectWebhookApply({ env, user, handle, fingerprint }),
		)
	})
