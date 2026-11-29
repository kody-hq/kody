// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { loadWritableAccountSavedPackage } from '#app/account-package-write-access.ts'
import { adoptAccountPackageFork } from '#app/account-package-adopt.ts'
import {
	approveAccountPackageCapabilities,
	approveAccountPackageCapabilitiesAndGoPublic,
	approveAccountPackageCredentialNeeds,
	approveAccountPackageWentPublic,
	setAccountPackageInternetVisible,
} from '#app/account-package-capability-approval.ts'
import { deleteAccountPackage } from '#app/account-package-delete.ts'
import {
	approveAccountPackagePublish,
	lockAccountPackage,
	unlockAccountPackage,
} from '#app/account-package-publish-lock.ts'
import { setAccountPackageVisibility } from '#app/account-package-visibility.ts'
import { loadAccountPackagesData } from '#app/account-packages-data.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { loadResolvedRequestAuth } from '#app/request-auth-cache.ts'
import { readTrimmedStringOrEmpty } from '#app/request-body.ts'
import {
	packageMutationResult,
	type PackageMutationResult,
} from '#app/package-mutation-result.ts'
import { CommunityActionError } from '#worker/community/errors.ts'
import { absorbCommunityForkUpstream } from '#worker/community/service.ts'
import { jsonResponse } from '#worker/json-response.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'

/**
 * Compatibility HTTP adapter for retained Start client assets that still POST
 * action bodies to `/account/packages.json`. New website UI uses typed Start
 * server functions; this keeps the same auth and action behavior for the
 * asset-retention window.
 * Remove when: the client asset-retention window has passed for assets that POST to `/account/packages.json`.
 */
export function createAccountPackagesApiHandler(env: Env) {
	return ({ request }: { request: Request }) =>
		runEdge(
			Effect.gen(function* () {
				const user = yield* readAuthenticatedAppUser(request, env)
				if (!user) {
					return jsonResponse(
						{ ok: false as const, error: 'Unauthorized.' as const },
						401,
					)
				}

				if (request.method === 'GET' || request.method === 'HEAD') {
					const data = yield* loadAccountPackagesData({ env, request, user })
					return jsonResponse(data)
				}

				if (request.method !== 'POST') {
					return jsonResponse(
						{ ok: false as const, error: 'Method not allowed.' as const },
						{
							status: 405 as const,
							headers: { Allow: 'GET, HEAD, POST' },
						},
					)
				}

				const auth = yield* loadResolvedRequestAuth(request, env)
				if (auth.user?.accountDeleting) {
					return jsonResponse(
						{
							ok: false as const,
							error: 'Account deletion is in progress.' as const,
						},
						409,
					)
				}

				return yield* withAccountWriteLease({
							db: env.APP_DB,
							stableUserId: personalOrgIdForPerson(user.mcpUser),
							holder: 'website:account-packages-json',
							env,
							write: () =>
								runEdge(
									Effect.gen(function* () {
										const body = yield* outbound(
											'account-packages.createAccountPackagesApiHandler.json',
											() => request.json(),
											{ timeout: 5_000 },
										)
											.pipe(Effect.mapError(outboundCause))
											.pipe(Effect.catch(() => Effect.succeed(null)))
										if (
											!body ||
											typeof body !== 'object' ||
											Array.isArray(body)
										) {
											return jsonResponse(
												{
													ok: false as const,
													error: 'Invalid request body.' as const,
												},
												400,
											)
										}

										const result = yield* dispatchAccountPackageAction({
											env,
											request,
											user,
											body,
										})
										return jsonResponse(result.data, result.status)
									}),
								),
						})
			}),
		)
}

const dispatchAccountPackageAction = Effect.fn(
	'account-packages.dispatchAccountPackageAction',
)(function* (input: {
	env: Env
	request: Request
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	body: object
}): Effect.fn.Return<PackageMutationResult, unknown> {
	const action = readTrimmedStringOrEmpty(input.body, 'action')
	const packageId = readTrimmedStringOrEmpty(input.body, 'packageId')
	const context = {
		env: input.env,
		request: input.request,
		user: input.user,
		packageId,
	}

	switch (action) {
		case 'lock':
			return yield* lockAccountPackage(context)
		case 'unlock':
			return yield* unlockAccountPackage(context)
		case 'approve-publish':
			return yield* approveAccountPackagePublish({
						...context,
						commit: readTrimmedStringOrEmpty(input.body, 'commit'),
					})
		case 'set-visibility': {
			const visibility = readTrimmedStringOrEmpty(input.body, 'visibility')
			if (visibility !== 'public' && visibility !== 'private') {
				return packageMutationResult(
					{
						ok: false as const,
						error: 'Visibility must be public or private.' as const,
					},
					400,
				)
			}
			return yield* setAccountPackageVisibility({
						...context,
						visibility,
						confirmName: readTrimmedStringOrEmpty(input.body, 'confirmName'),
					})
		}
		case 'set-internet-visible':
			return yield* setAccountPackageInternetVisible({
						...context,
						internetVisible:
							'internetVisible' in input.body &&
							input.body.internetVisible === true,
						confirmName: readTrimmedStringOrEmpty(input.body, 'confirmName'),
					})
		case 'approve-capabilities':
			return yield* approveAccountPackageCapabilities({
						...context,
						fingerprint: readTrimmedStringOrEmpty(input.body, 'fingerprint'),
					})
		case 'approve-capabilities-and-go-public':
			return yield* approveAccountPackageCapabilitiesAndGoPublic({
						...context,
						fingerprint: readTrimmedStringOrEmpty(input.body, 'fingerprint'),
						requestId: readTrimmedStringOrEmpty(input.body, 'requestId'),
					})
		case 'approve-credential-needs':
			return yield* approveAccountPackageCredentialNeeds({
						...context,
						requestId: readTrimmedStringOrEmpty(input.body, 'requestId'),
					})
		case 'approve-went-public':
			return yield* approveAccountPackageWentPublic({
						...context,
						requestId: readTrimmedStringOrEmpty(input.body, 'requestId'),
					})
		case 'delete':
			return yield* deleteAccountPackage({
						env: input.env,
						user: input.user,
						packageId,
						confirmName: readTrimmedStringOrEmpty(input.body, 'confirmName'),
					})
		case 'adopt-community-fork':
			return yield* adoptAccountPackageFork({
						...context,
						reviewNote: readTrimmedStringOrEmpty(input.body, 'reviewNote'),
					})
		case 'absorb-listing': {
			if (!packageId) {
				return packageMutationResult(
					{ ok: false as const, error: 'Package id is required.' as const },
					400,
				)
			}
			const resolved = yield* loadWritableAccountSavedPackage({
						env: input.env,
						user: input.user,
						packageId,
						permission: 'package:write',
					})
			if (!resolved.ok) {
				return packageMutationResult(
					{ ok: false as const, error: 'Package not found.' as const },
					404,
				)
			}
			const outcome1 = yield* Effect.gen(function* () {
				yield* absorbCommunityForkUpstream({
							env: input.env,
							userId: resolved.package.ownerUserId,
							packageId,
							reader: input.user.mcpUser,
						})
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						if (Cause.hasInterrupts(cause))
							return yield* Effect.failCause(cause)
						const error = Cause.squash(cause)
						if (error instanceof CommunityActionError) {
							return {
								value: packageMutationResult(
									{ ok: false as const, error: error.message },
									400,
								),
							}
						}
						return yield* Effect.fail(error)
					}),
				),
			)
			if (outcome1) return outcome1.value
			return packageMutationResult({ ok: true as const, packageId })
		}
		default:
			return packageMutationResult(
				{ ok: false as const, error: 'Invalid action.' as const },
				400,
			)
	}
})
