import { McpCallerError } from '#worker/errors/caller-error.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import {
	buildAccountSecretId,
	parseAccountSecretId,
	parseAccountSecretPath,
} from '@kody-internal/shared/account-secret-route.ts'
import type { AccountSecretsLoaderData } from '#universal/loader-data.ts'
import type { CredentialFillPlacementView } from '#universal/credential-fill-placement.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import type { StorageContext } from '#worker/storage-context.ts'
import {
	listPackageSecretsByPackageIds,
	listSecrets,
	resolveSecret,
} from '#worker/secrets/service.ts'
import type { SecretScope } from '#worker/secrets/types.ts'
import type { RejectedApprovalHost } from '#universal/approval-host-shape.ts'
import { classifyBulkApprovalHosts } from '#worker/secrets/host-approval.ts'
import { normalizeBulkPackageSecretApprovalNames } from '#worker/secrets/package-approval-url.ts'
import { listSavedPackagesByUserId } from '#worker/package-registry/repo.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { authorizeSecret } from '#mcp/capabilities/secrets/authorize-secret.ts'
import { findScopedHostApprovalLinks } from '#app/secret-approval-scopes.ts'

const noListedSecretsFound = 'None of the listed secrets were found.'
const secretNotFound = 'Secret not found.'
/** Approval errors that mean the named secrets are not in the resolved org. */
export const approvalSecretsMissingErrors: ReadonlySet<string> = new Set([
	noListedSecretsFound,
	secretNotFound,
])

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

type AccountEditableSecretScope = Extract<SecretScope, 'package' | 'user'>

type SavedPackageOption = {
	id: string
	title: string
	updatedAt: string
}

type SavedPackageSummary = {
	id: string
	kodyId: string
	name: string
	updatedAt: string
}

type AccountSecretListItem = {
	id: string
	name: string
	scope: AccountEditableSecretScope
	description: string
	packageId: string | null
	packageTitle: string | null
	allowedHosts: Array<string>
	allowedPackages: Array<string>
	createdAt: string
	updatedAt: string
	expiresAt: string | null
	ttlMs: number | null
	/** Null means anywhere. */
	placement: CredentialFillPlacementView | null
	/** True when Disconnect cleared the value; the row and placement remain. */
	disconnected: boolean
}

type SecretApprovalView = {
	name: string
	names: Array<string>
	scope: SecretScope
	storageBoundary?: { id: string; title: string | null }
	requestedHost: string
	requestedHosts: Array<string>
	rejectedHosts: Array<RejectedApprovalHost>
	requestedPackageId: string | null
	currentAllowedHosts: Array<string>
	currentAllowedPackages: Array<string>
}

const secretsBasePath = '/account/secrets'

export function readAccountSecretsSelectedSecretId(requestUrl: string) {
	const url = new URL(requestUrl, 'http://localhost')
	const fromPath = readSelectedSecretIdFromPath(url.pathname)
	if (fromPath) return fromPath
	const fromQuery = url.searchParams.get('selected')
	return fromQuery?.trim() ? fromQuery.trim() : null
}

function readSelectedSecretIdFromPath(pathname: string) {
	if (pathname === `${secretsBasePath}/new`) return null
	if (pathname === `${secretsBasePath}/approve`) return null
	const parsedPath = parseAccountSecretPath(pathname)
	if (parsedPath) return parsedPath.id
	return null
}

export async function loadAccountSecretsSelection(input: {
	env: Env
	user: AuthenticatedUser
	selectedSecretId: string | null
	approval: {
		hosts: Array<string>
		names: Array<string>
		packageId?: string
		scope: 'user' | 'package' | 'session'
		storagePackageId?: string
		sessionId?: string
	}
	packageOptions?: Array<SavedPackageOption>
	savedPackages?: Array<SavedPackageSummary>
	hostApprovalSearch?: string
}): Promise<AccountSecretsLoaderData> {
	const requestedApprovalHosts = classifyBulkApprovalHosts(
		input.approval.hosts.flatMap((value) => value.split(',')),
	)
	const rejectedApprovalHosts = requestedApprovalHosts.rejected
	const requestedPackageId = input.approval.packageId?.trim() || null
	const requestedSecretNames = normalizeBulkPackageSecretApprovalNames(
		input.approval.names.flatMap((value) => value.split(',')),
	)
	const requestedHostScope = input.approval.scope
	const requestedHostStorageContext: StorageContext | null =
		requestedHostScope === 'package' && input.approval.storagePackageId?.trim()
			? {
					packageId: input.approval.storagePackageId.trim(),
					sessionId: null,
					appId: null,
				}
			: requestedHostScope === 'session' && input.approval.sessionId?.trim()
				? {
						sessionId: input.approval.sessionId.trim(),
						packageId: null,
						appId: null,
					}
				: null
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const savedPackages = Promise.resolve(
		input.savedPackages ??
			listSavedPackagesByUserId(input.env.APP_DB, { userId }),
	)
	const packageOptionsRead = savedPackages.then(
		(packages) => input.packageOptions ?? toPackageOptions(packages),
	)
	const hasApprovalTarget = Boolean(
		requestedApprovalHosts.valid.length > 0 ||
		rejectedApprovalHosts.length > 0 ||
		requestedPackageId,
	)
	const hasApprovalSubject = Boolean(
		input.selectedSecretId || requestedSecretNames.length > 0,
	)
	const [
		{ secrets, selectedSecret },
		{ approval, approvalError },
		packages,
		packageOptions,
	] = await Promise.all([
		(async () => {
			const secrets = await listAccountSecrets({
				env: input.env,
				user: input.user,
				packageOptions: packageOptionsRead,
			})
			const selectedSecret =
				secrets.find((secret) => secret.id === input.selectedSecretId) ?? null
			return { secrets, selectedSecret }
		})(),
		hasApprovalSubject && hasApprovalTarget
			? savedPackages
					.then((packages) =>
						resolveSecretApprovalView({
							env: input.env,
							userId,
							secretId: input.selectedSecretId ?? null,
							requestedHosts: requestedApprovalHosts.valid,
							rejectedHosts: rejectedApprovalHosts,
							requestedPackageId,
							requestedSecretNames,
							requestedHostScope,
							requestedHostStorageContext,
							savedPackageTitles: new Map(
								packages.map((entry) => [entry.id, entry.name]),
							),
						}),
					)
					.then((approval) => ({ approval, approvalError: null }))
					.catch((error: unknown) => {
						reportHandledError(
							'load-account-secrets-approval-request-read',
							error,
						)
						return {
							approval: null,
							approvalError:
								error instanceof Error
									? error.message
									: 'Unable to read approval request.',
						}
					})
			: { approval: null, approvalError: null },
		savedPackages,
		packageOptionsRead,
	])

	const scopedHostApprovalLinks =
		input.hostApprovalSearch &&
		requestedHostScope === 'user' &&
		!input.selectedSecretId &&
		!requestedPackageId &&
		approvalError === noListedSecretsFound &&
		(requestedApprovalHosts.valid.length > 0 ||
			rejectedApprovalHosts.length > 0) &&
		!new URLSearchParams(input.hostApprovalSearch).has('scope')
			? await findScopedHostApprovalLinks({
					env: input.env,
					user: input.user,
					names: requestedSecretNames,
					packages,
					search: new URLSearchParams(input.hostApprovalSearch),
				})
			: []

	return {
		ok: true,
		email: input.user.email,
		packageOptions,
		packages: Array.from(toAllowedPackageLookup(packages).values()).map(
			(packageEntry) => ({
				id: packageEntry.packageId,
				kodyId: packageEntry.kodyId,
				name: packageEntry.name,
			}),
		),
		secrets,
		selectedSecret,
		approval,
		approvalError,
		...(scopedHostApprovalLinks.length > 0 && { scopedHostApprovalLinks }),
	}
}

async function listAccountSecrets(input: {
	env: Env
	user: AuthenticatedUser
	packageOptions: Array<SavedPackageOption> | Promise<Array<SavedPackageOption>>
}) {
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const packageOptionsRead = Promise.resolve(input.packageOptions)
	const [userSecrets, packageSecrets, packageOptions] = await Promise.all([
		listSecrets({ env: input.env, userId, scope: 'user' }),
		packageOptionsRead.then((options) =>
			listPackageSecretsByPackageIds({
				env: input.env,
				userId,
				packageIds: options.map((option) => option.id),
			}),
		),
		packageOptionsRead,
	])
	const packageTitles = new Map(
		packageOptions.map((option) => [option.id, option.title]),
	)

	return [
		...userSecrets.map((secret) =>
			toAccountSecretListItem(secret, packageTitles),
		),
		...Array.from(packageSecrets.values())
			.flat()
			.map((secret) => toAccountSecretListItem(secret, packageTitles)),
	].sort((left, right) => {
		return (
			left.name.localeCompare(right.name) ||
			left.scope.localeCompare(right.scope) ||
			(left.packageTitle ?? '').localeCompare(right.packageTitle ?? '')
		)
	})
}

type ResolvedSecretApproval =
	| {
			kind: 'host'
			name: string
			scope: SecretScope
			requestedHost: string
			rejectedHosts: Array<RejectedApprovalHost>
			storageContext: StorageContext | null
	  }
	| {
			kind: 'host_bulk'
			names: Array<string>
			hosts: Array<string>
			rejectedHosts: Array<RejectedApprovalHost>
			scope: SecretScope
			storageContext: StorageContext | null
	  }
	| {
			kind: 'package'
			name: string
			scope: SecretScope
			packageId: string
			storageContext: StorageContext | null
	  }
	| {
			kind: 'package_bulk'
			names: Array<string>
			scope: 'user'
			packageId: string
			storageContext: StorageContext | null
	  }

function resolveApprovalRequest(input: {
	secretId: string | null
	requestedHosts: Array<string>
	rejectedHosts?: Array<RejectedApprovalHost>
	requestedPackageId: string | null
	requestedSecretNames?: Array<string>
	requestedHostScope?: SecretScope
	requestedHostStorageContext?: StorageContext | null
}): ResolvedSecretApproval {
	const requestedSecretNames = normalizeBulkPackageSecretApprovalNames(
		input.requestedSecretNames ?? [],
	)
	const classified = classifyBulkApprovalHosts(input.requestedHosts)
	const requestedHosts = classified.valid
	const rejectedHosts = input.rejectedHosts ?? classified.rejected
	if (
		(requestedHosts.length > 0 || rejectedHosts.length > 0) &&
		input.requestedPackageId
	) {
		throw new Error('Approval request contains both host and package.')
	}
	if (requestedSecretNames.length > 0) {
		if (input.secretId) {
			throw new Error(
				'Approval request cannot combine selected secret and names list.',
			)
		}
		if (input.requestedPackageId) {
			return {
				kind: 'package_bulk',
				names: requestedSecretNames,
				scope: 'user',
				packageId: input.requestedPackageId,
				storageContext: null,
			}
		}
		if (requestedHosts.length === 0 && rejectedHosts.length === 0) {
			throw new Error('Bulk secret approval requires a package_id or hosts.')
		}
		return {
			kind: 'host_bulk',
			names: requestedSecretNames,
			hosts: requestedHosts,
			rejectedHosts,
			scope: input.requestedHostScope ?? 'user',
			storageContext: input.requestedHostStorageContext ?? null,
		}
	}
	const parsed = input.secretId ? parseAccountSecretId(input.secretId) : null
	if (!parsed) {
		throw new Error('Invalid approval request.')
	}
	const storageContext = getSecretContextForAccountSecret(parsed)
	if (input.requestedPackageId) {
		if (parsed.scope !== 'user') {
			throw new Error('Only user secrets support package approvals.')
		}
		return {
			kind: 'package',
			name: parsed.name,
			scope: parsed.scope,
			packageId: input.requestedPackageId,
			storageContext,
		}
	}
	if (requestedHosts.length === 1 && rejectedHosts.length === 0) {
		const requestedHost = requestedHosts[0]
		if (!requestedHost) {
			throw new Error('Invalid approval request host.')
		}
		return {
			kind: 'host',
			name: parsed.name,
			scope: parsed.scope,
			requestedHost,
			rejectedHosts,
			storageContext,
		}
	}
	if (requestedHosts.length > 0 || rejectedHosts.length > 0) {
		return {
			kind: 'host_bulk',
			names: [parsed.name],
			hosts: requestedHosts,
			rejectedHosts,
			scope: parsed.scope,
			storageContext,
		}
	}
	throw new Error('Approval request is missing a host or package.')
}

async function resolveSecretApprovalView(input: {
	env: Env
	userId: OwnerId
	secretId: string | null
	requestedHosts: Array<string>
	rejectedHosts: Array<RejectedApprovalHost>
	requestedPackageId: string | null
	requestedSecretNames: Array<string>
	requestedHostScope: SecretScope
	requestedHostStorageContext: StorageContext | null
	savedPackageTitles: Map<string, string>
}) {
	const approval = resolveApprovalRequest({
		secretId: input.secretId,
		requestedHosts: input.requestedHosts,
		rejectedHosts: input.rejectedHosts,
		requestedPackageId: input.requestedPackageId,
		requestedSecretNames: input.requestedSecretNames,
		requestedHostScope: input.requestedHostScope,
		requestedHostStorageContext: input.requestedHostStorageContext,
	})
	let storageBoundary: SecretApprovalView['storageBoundary']
	if (approval.kind === 'host' || approval.kind === 'host_bulk') {
		if (approval.scope === 'package') {
			const id = approval.storageContext?.packageId
			const title = id && input.savedPackageTitles.get(id)
			if (!id || !title)
				throw new McpCallerError('Owning package not found for approval.')
			storageBoundary = { id, title }
		} else if (approval.scope === 'session') {
			const id = approval.storageContext?.sessionId
			if (!id)
				throw new McpCallerError('Owning session not found for approval.')
			storageBoundary = { id, title: null }
		}
	}
	if (approval.kind === 'package_bulk') {
		if (!input.savedPackageTitles.has(approval.packageId)) {
			throw new McpCallerError('Package not found for approval.')
		}
		const secrets = await listSecrets({
			env: input.env,
			userId: input.userId,
			scope: 'user',
		})
		const byName = new Map(
			secrets
				.filter((secret) => secret.scope === 'user')
				.map((secret) => [secret.name, secret]),
		)
		const foundNames: Array<string> = []
		const pendingNames: Array<string> = []
		for (const name of approval.names) {
			const secret = byName.get(name)
			if (!secret) continue
			foundNames.push(name)
			if (!secret.allowedPackages.includes(approval.packageId)) {
				pendingNames.push(name)
			}
		}
		if (foundNames.length === 0) {
			throw new Error(noListedSecretsFound)
		}
		if (pendingNames.length === 0) {
			return {
				name: foundNames[0] ?? '',
				names: foundNames,
				scope: 'user',
				requestedHost: '',
				requestedHosts: [],
				rejectedHosts: [],
				requestedPackageId: approval.packageId,
				currentAllowedHosts: [],
				currentAllowedPackages: [approval.packageId],
			} satisfies SecretApprovalView
		}
		const firstPending = pendingNames[0]
		const firstSecret = firstPending ? byName.get(firstPending) : null
		return {
			name: firstPending ?? '',
			names: pendingNames,
			scope: 'user',
			requestedHost: '',
			requestedHosts: [],
			rejectedHosts: [],
			requestedPackageId: approval.packageId,
			currentAllowedHosts: firstSecret?.allowedHosts ?? [],
			currentAllowedPackages: firstSecret?.allowedPackages ?? [],
		} satisfies SecretApprovalView
	}
	if (approval.kind === 'host_bulk') {
		const secrets = await listSecrets({
			env: input.env,
			userId: input.userId,
			scope: approval.scope,
			storageContext: approval.storageContext,
		})
		const byName = new Map(
			secrets
				.filter((secret) => secret.scope === approval.scope)
				.map((secret) => [secret.name, secret]),
		)
		const foundNames: Array<string> = []
		for (const name of approval.names) {
			if (byName.has(name)) foundNames.push(name)
		}
		if (foundNames.length === 0) {
			throw new Error(noListedSecretsFound)
		}
		const firstSecret = byName.get(foundNames[0] ?? '')
		return {
			name: foundNames[0] ?? '',
			names: foundNames,
			scope: approval.scope,
			...(storageBoundary && { storageBoundary }),
			requestedHost: approval.hosts[0] ?? '',
			requestedHosts: approval.hosts,
			rejectedHosts: approval.rejectedHosts,
			requestedPackageId: null,
			currentAllowedHosts: firstSecret?.allowedHosts ?? [],
			currentAllowedPackages: firstSecret?.allowedPackages ?? [],
		} satisfies SecretApprovalView
	}
	const secrets = await listSecrets({
		env: input.env,
		userId: input.userId,
		scope: approval.scope,
		storageContext: approval.storageContext,
	})
	const secret = secrets.find(
		(item) => item.name === approval.name && item.scope === approval.scope,
	)
	if (!secret) {
		throw new McpCallerError(secretNotFound)
	}
	if (
		approval.kind === 'package' &&
		!input.savedPackageTitles.has(approval.packageId)
	) {
		throw new McpCallerError('Package not found for approval.')
	}
	return {
		name: approval.name,
		names: [approval.name],
		scope: approval.scope,
		...(storageBoundary && { storageBoundary }),
		requestedHost: approval.kind === 'host' ? approval.requestedHost : '',
		requestedHosts: approval.kind === 'host' ? [approval.requestedHost] : [],
		rejectedHosts: approval.kind === 'host' ? approval.rejectedHosts : [],
		requestedPackageId: approval.kind === 'package' ? approval.packageId : null,
		currentAllowedHosts: secret.allowedHosts,
		currentAllowedPackages: secret.allowedPackages,
	} satisfies SecretApprovalView
}

export async function readAccountSecretValue(input: {
	env: Env
	user: AuthenticatedUser
	secretId: string
}) {
	const parsed = parseAccountSecretId(input.secretId)
	if (!parsed) return null
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const packageOptions = listSavedPackagesByUserId(input.env.APP_DB, {
		userId,
	}).then(toPackageOptions)
	const secrets = await listAccountSecrets({
		...input,
		packageOptions,
	})
	if (!secrets.some((secret) => secret.id === input.secretId)) return null

	const storageContext = getSecretContextForAccountSecret(parsed)
	// Listing a secret shows only metadata; its value needs Read on it.
	try {
		await authorizeSecret(
			{
				env: input.env,
				callerContext: {
					request: input.user.request,
					user: input.user.mcpUser,
				},
			},
			'secret:read',
			{ name: parsed.name, scope: parsed.scope, storageContext },
		)
	} catch (error) {
		if (error instanceof AuthorizationError) return null
		throw error
	}

	const lookup = {
		env: input.env,
		userId,
		name: parsed.name,
		scope: parsed.scope,
		includeExpired: true,
		storageContext,
	}
	const resolved = await resolveSecret(lookup)
	return resolved.found && resolved.value != null ? resolved.value : ''
}

function toAccountSecretListItem(
	secret: {
		name: string
		scope: SecretScope
		description: string
		packageId: string | null
		allowedHosts: Array<string>
		allowedPackages: Array<string>
		createdAt: string
		updatedAt: string
		expiresAt: string | null
		ttlMs: number | null
		placement?: AccountSecretListItem['placement']
		disconnected?: boolean
	},
	packageTitles: Map<string, string>,
) {
	if (secret.scope === 'session') {
		throw new Error('Session secrets are not editable from the account page.')
	}
	const scope = secret.scope === 'package' ? 'package' : 'user'

	return {
		id: buildAccountSecretId({
			name: secret.name,
			scope,
			packageId: secret.packageId,
		}),
		name: secret.name,
		scope,
		description: secret.description,
		packageId: secret.packageId,
		packageTitle: secret.packageId
			? (packageTitles.get(secret.packageId) ?? null)
			: null,
		allowedHosts: secret.allowedHosts,
		allowedPackages: secret.allowedPackages,
		createdAt: secret.createdAt,
		updatedAt: secret.updatedAt,
		expiresAt: secret.expiresAt,
		ttlMs: secret.ttlMs,
		placement: secret.placement ?? null,
		disconnected: secret.disconnected === true,
	} satisfies AccountSecretListItem
}

function toPackageOptions(
	savedPackages: Array<{
		id: string
		name: string
		updatedAt: string
	}>,
) {
	return savedPackages
		.map((savedPackage) => ({
			id: savedPackage.id,
			title: savedPackage.name,
			updatedAt: savedPackage.updatedAt,
		}))
		.sort((left, right) => {
			return (
				right.updatedAt.localeCompare(left.updatedAt) ||
				left.title.localeCompare(right.title)
			)
		})
}

function toAllowedPackageLookup(
	savedPackages: Array<{
		id: string
		kodyId: string
		name: string
	}>,
) {
	return new Map(
		savedPackages.map((savedPackage) => [
			savedPackage.id,
			{
				packageId: savedPackage.id,
				kodyId: savedPackage.kodyId,
				name: savedPackage.name,
			},
		]),
	)
}

export function getSecretContextForAccountSecret(input: {
	scope: SecretScope
	packageId: string | null
	sessionId?: string | null
}): StorageContext {
	return {
		sessionId: input.scope === 'session' ? (input.sessionId ?? null) : null,
		appId: null,
		packageId: input.scope === 'package' ? input.packageId : null,
	}
}

export { listAccountSecrets, resolveApprovalRequest, toPackageOptions }
