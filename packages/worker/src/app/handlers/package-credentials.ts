import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { loadPackageMappingScopeForViewer } from '#app/package-credentials-access.ts'
import {
	deliverPlannedEnablementToggle,
	planEnablementToggle,
	plannedEnablementToggleStatements,
} from '#worker/jobs/toggle-audit.ts'
import {
	MappingWriteRefused,
	resolveMappingChanges,
	writeMappingChanges,
} from '#worker/credentials/package-credential-mapping-changes.ts'
import {
	buildPackageCredentialsView,
	loadPackageMappingScope,
} from '#worker/credentials/package-credential-mappings.ts'
import { getEnablementById } from '#worker/enablements/repo.ts'
import {
	armCronJobsForCallerEnablementIds,
	disableEnablementForCaller,
	enableTriggerForCaller,
	isNarrowableEmailCatchAll,
	narrowEmailCatchAllForCaller,
	planTriggerEnablementForCaller,
	runNewEnablementPlans,
	TriggerEnablementError,
} from '#worker/enablements/service.ts'
import { isMcpCallerError } from '#mcp/caller-error.ts'
import { operationResult } from '../operation-result.ts'
import { packageCredentialChangesSchema } from '#universal/credential-mutations.ts'
import {
	isInboundEmailApprovalTopic,
	type CredentialMappingChange,
	type PackageCredentialsEnablementAction,
	type PackageCredentialsWriteFailure,
} from '#universal/credential-contracts.ts'

const requirePackageTriggerEnablement = Effect.fn(
	'package-credentials.requirePackageTriggerEnablement',
)(function* (input: {
	env: Env
	scope: NonNullable<
		Awaited<ReturnType<typeof loadPackageMappingScopeForViewer>>
	>
	enablementId: string
	trigger: PackageCredentialsEnablementAction['trigger']
}) {
	const actorId = input.scope.request.actor?.userId
	if (!actorId) {
		return yield* Effect.fail(
			new TriggerEnablementError(
				'trigger_unknown',
				'Only a signed-in person can change trigger enablements.',
			),
		)
	}
	const enablement = yield* legacy(
		'package-credentials.requirePackageTriggerEnablement.getEnablementById',
		() =>
			getEnablementById({
				db: input.env.APP_DB,
				orgId: input.scope.savedPackage.userId,
				id: input.enablementId,
			}),
	)
	const notFound = new TriggerEnablementError(
		'trigger_unknown',
		`Enablement "${input.enablementId}" was not found for this package trigger.`,
	)
	if (!enablement) return yield* Effect.fail(notFound)
	if (enablement.packageId !== input.scope.savedPackage.id)
		return yield* Effect.fail(notFound)
	if (enablement.triggerKind !== input.trigger.kind)
		return yield* Effect.fail(notFound)
	if (enablement.triggerName !== input.trigger.name)
		return yield* Effect.fail(notFound)
	if (String(enablement.enablerUserId) !== String(actorId))
		return yield* Effect.fail(notFound)
	return enablement
})

/** Reject malformed enablement actions before any mapping write runs. */
const validateEnablementActions = Effect.fn(
	'package-credentials.validateEnablementActions',
)(function* (input: {
	env: Env
	scope: NonNullable<
		Awaited<ReturnType<typeof loadPackageMappingScopeForViewer>>
	>
	actions: ReadonlyArray<PackageCredentialsEnablementAction>
}) {
	const actorId = input.scope.request.actor?.userId
	if (!actorId)
		return yield* Effect.fail(
			new TriggerEnablementError(
				'trigger_unknown',
				'Only a signed-in person can change trigger enablements.',
			),
		)
	for (const action of input.actions) {
		if (action.state === 'on') {
			const trigger = input.scope.triggers.find(
				(declared) =>
					declared.kind === action.trigger.kind &&
					declared.name === action.trigger.name &&
					(declared.kind !== 'webhook' ||
						!action.enablementId ||
						declared.enablements.some((row) => row.id === action.enablementId)),
			)
			if (!trigger)
				return yield* Effect.fail(
					new TriggerEnablementError(
						'trigger_unknown',
						'This package does not declare that trigger.',
					),
				)
			if (action.narrowTo) {
				if (!action.enablementId || action.createInstance) {
					return yield* Effect.fail(
						new TriggerEnablementError(
							'trigger_unknown',
							'Limiting an email rule to one sender needs its enablement id.',
						),
					)
				}
				const named = yield* requirePackageTriggerEnablement({
					env: input.env,
					scope: input.scope,
					enablementId: action.enablementId,
					trigger: action.trigger,
				})
				if (!isNarrowableEmailCatchAll(named)) {
					return yield* Effect.fail(
						new TriggerEnablementError(
							'trigger_unknown',
							'Only an email rule that runs for any authenticated sender can be limited to one sender.',
						),
					)
				}
				continue
			}
			if (
				trigger.kind === 'subscription' &&
				isInboundEmailApprovalTopic(trigger.name)
			) {
				return yield* Effect.fail(
					new TriggerEnablementError(
						'email_approval_required',
						'Inbound email requires sender-scoped approval from the package approval page.',
					),
				)
			}
			if (action.createInstance && action.enablementId) {
				return yield* Effect.fail(
					new TriggerEnablementError(
						'trigger_unknown',
						'A new instance cannot target an existing enablement id.',
					),
				)
			}
			if (trigger.kind === 'webhook') {
				if (action.createInstance)
					return yield* Effect.fail(
						new TriggerEnablementError(
							'webhook_other_enabler',
							'Each webhook URL runs as one enablement. Mint another URL for another instance.',
						),
					)
				if (!trigger.instanceId)
					return yield* Effect.fail(
						new TriggerEnablementError(
							'webhook_not_minted',
							'This webhook has no URL yet. Mint and approve it first.',
						),
					)
				if (
					trigger.enablements.some(
						(row) => String(row.enablerUserId) !== String(actorId),
					)
				) {
					return yield* Effect.fail(
						new TriggerEnablementError(
							'webhook_other_enabler',
							'This webhook is already on for another person.',
						),
					)
				}
				if (
					!trigger.enablements.some(
						(row) => String(row.enablerUserId) === String(actorId),
					)
				) {
					return yield* Effect.fail(
						new TriggerEnablementError(
							'webhook_approval_required',
							'A webhook requires approval before its first turn-on.',
						),
					)
				}
			}
		}
		if (action.state === 'off') {
			if (action.narrowTo) {
				return yield* Effect.fail(
					new TriggerEnablementError(
						'trigger_unknown',
						'A rule that is being turned off cannot also be limited to a sender.',
					),
				)
			}
			if (!action.enablementId) {
				return yield* Effect.fail(
					new TriggerEnablementError(
						'trigger_unknown',
						'Turning a trigger off needs its enablement id.',
					),
				)
			}
			yield* requirePackageTriggerEnablement({
				env: input.env,
				scope: input.scope,
				enablementId: action.enablementId,
				trigger: action.trigger,
			})
			continue
		}
		if (action.enablementId && !action.createInstance) {
			const named = yield* requirePackageTriggerEnablement({
				env: input.env,
				scope: input.scope,
				enablementId: action.enablementId,
				trigger: action.trigger,
			})
			if (named.state === 'off') {
				return yield* Effect.fail(
					new TriggerEnablementError(
						'trigger_unknown',
						`Enablement "${action.enablementId}" is off. Turn the trigger on without an enablement id to create another instance.`,
					),
				)
			}
		}
	}
})

const applyEnablementActions = Effect.fn(
	'package-credentials.applyEnablementActions',
)(function* (input: {
	env: Env
	scope: NonNullable<
		Awaited<ReturnType<typeof loadPackageMappingScopeForViewer>>
	>
	actions: ReadonlyArray<PackageCredentialsEnablementAction>
}) {
	yield* validateEnablementActions(input)
	for (const action of input.actions) {
		if (action.state === 'off') {
			yield* legacy(
				'package-credentials.applyEnablementActions.disableEnablementForCaller',
				() =>
					disableEnablementForCaller({
						env: input.env,
						request: input.scope.request,
						enablementId: action.enablementId!,
					}),
			)
			continue
		}
		if (action.narrowTo) {
			yield* legacy(
				'package-credentials.applyEnablementActions.narrowEmailCatchAllForCaller',
				() =>
					narrowEmailCatchAllForCaller({
						env: input.env,
						request: input.scope.request,
						enablementId: action.enablementId!,
						sender: action.narrowTo!,
					}),
			)
			continue
		}
		if (action.createInstance) {
			const plan = yield* legacy(
				'package-credentials.applyEnablementActions.planTriggerEnablementForCaller',
				() =>
					planTriggerEnablementForCaller({
						env: input.env,
						baseUrl: input.scope.baseUrl,
						request: input.scope.request,
						savedPackage: input.scope.savedPackage,
						kind: action.trigger.kind,
						name: action.trigger.name,
						createInstance: true,
					}),
			)
			if (plan.enablement) continue
			const toggle = planEnablementToggle({
				env: input.env,
				request: input.scope.request,
				enablement: {
					id: plan.enablementId,
					orgId: plan.orgId,
					triggerKind: plan.kind,
					triggerName: plan.triggerName,
					instanceId: plan.instanceId,
				},
				from: 'off',
				to: 'on',
			})
			yield* legacy(
				'package-credentials.applyEnablementActions.runNewEnablementPlans',
				() =>
					runNewEnablementPlans({
						db: input.env.APP_DB,
						plans: [plan],
						after: plannedEnablementToggleStatements(toggle),
					}),
			)
			yield* legacy(
				'package-credentials.applyEnablementActions.deliverPlannedEnablementToggle',
				() => deliverPlannedEnablementToggle(toggle),
			)
			// The new enablement is committed. Arming is best-effort here: a thrown
			// error would invite a retry, and a retried createInstance inserts a
			// second enablement. Turning the trigger on again (without
			// createInstance) or jobUpdate({ enabled: true }) arms it later.
			yield* Effect.gen(function* () {
				yield* legacy(
					'package-credentials.applyEnablementActions.armCronJobsForCallerEnablementIds',
					() =>
						armCronJobsForCallerEnablementIds({
							env: input.env,
							request: input.scope.request,
							orgId: input.scope.savedPackage.userId,
							enablementIds: [plan.enablementId],
						}),
				)
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						if (Cause.hasInterrupts(cause))
							return yield* Effect.failCause(cause)
						const error = Cause.squash(cause)
						console.error(
							'package-credentials: arming new cron instance failed',
							{
								enablementId: plan.enablementId,
								error: error instanceof Error ? error.message : String(error),
							},
						)
					}),
				),
			)
			continue
		}
		if (action.enablementId) {
			// Validated above: named live enablement already exists for the viewer.
			continue
		}
		yield* legacy(
			'package-credentials.applyEnablementActions.enableTriggerForCaller',
			() =>
				enableTriggerForCaller({
					env: input.env,
					baseUrl: input.scope.baseUrl,
					request: input.scope.request,
					packageIdOrKodyId: input.scope.savedPackage.id,
					kind: action.trigger.kind,
					name: action.trigger.name,
				}),
		)
	}
})

/** Session-scoped mapping and enablement writes, shared by native Start mutations. */
export const mutatePackageCredentialMappings = Effect.fn(
	'package-credentials.mutatePackageCredentialMappings',
)(function* ({
	scope,
	body,
}: {
	scope: NonNullable<
		Awaited<ReturnType<typeof loadPackageMappingScopeForViewer>>
	>
	body: unknown
}) {
	const env = scope.env
	const parsed = packageCredentialChangesSchema.safeParse(body)
	if (!parsed.success) {
		return operationResult(
			{
				ok: false as const,
				error: `Invalid request body: ${parsed.error.issues[0]?.message ?? 'expected { changes } and/or { enablements }'}.`,
			},
			400,
		)
	}
	const changes: Array<CredentialMappingChange> = parsed.data.changes ?? []
	const enablements = parsed.data.enablements ?? []
	if (changes.length > 0) {
		const resolved = yield* legacy(
			'package-credentials.mutatePackageCredentialMappings.resolveMappingChanges',
			() => resolveMappingChanges(scope, changes),
		)
		const errors = resolved.flatMap((change) =>
			change.error
				? [
						{
							needKey: change.needKey,
							target: change.target,
							...change.error,
						},
					]
				: [],
		)
		if (errors.length > 0) {
			return operationResult(
				{ ok: false as const, errors } satisfies PackageCredentialsWriteFailure,
				400,
			)
		}
		const outcome2 = yield* Effect.gen(function* () {
			// Validate enablements before any mapping write so a bad off
			// action cannot leave a willEnable mapping half-applied.
			if (enablements.length > 0) {
				yield* validateEnablementActions({
					env,
					scope,
					actions: enablements,
				})
			}
			// Mapping writes before enablement mutations so a failed
			// mapping does not leave enablements half-applied.
			yield* legacy(
				'package-credentials.mutatePackageCredentialMappings.writeMappingChanges',
				() => writeMappingChanges(scope, resolved),
			)
			if (enablements.length > 0) {
				yield* applyEnablementActions({ env, scope, actions: enablements })
			}
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					if (
						error instanceof MappingWriteRefused &&
						error.code !== 'webhook_other_enabler' &&
						error.code !== 'email_sender_conflict' &&
						error.change
					) {
						return {
							value: operationResult(
								{
									ok: false as const,
									errors: [
										{
											needKey: error.change.needKey,
											target: error.change.target,
											code: error.code,
											message: error.message,
										},
									],
								} satisfies PackageCredentialsWriteFailure,
								400,
							),
						}
					}
					if (error instanceof TriggerEnablementError) {
						const conflict =
							error.code === 'webhook_other_enabler' ||
							error.code === 'email_sender_conflict'
						return {
							value: operationResult(
								{ ok: false as const, error: error.message },
								conflict ? 409 : 400,
							),
						}
					}
					// A webhook or email sender someone else turned on between resolve and write.
					if (
						!(error instanceof MappingWriteRefused) &&
						!(isMcpCallerError(error) && error instanceof Error)
					) {
						return yield* Effect.fail(error)
					}
					return {
						value: operationResult(
							{ ok: false as const, error: error.message },
							409,
						),
					}
				}),
			),
		)
		if (outcome2) return outcome2.value
	} else {
		const outcome3 = yield* Effect.gen(function* () {
			yield* applyEnablementActions({ env, scope, actions: enablements })
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					if (error instanceof TriggerEnablementError) {
						const conflict =
							error.code === 'webhook_other_enabler' ||
							error.code === 'email_sender_conflict'
						return {
							value: operationResult(
								{ ok: false as const, error: error.message },
								conflict ? 409 : 400,
							),
						}
					}
					if (isMcpCallerError(error) && error instanceof Error) {
						return {
							value: operationResult(
								{ ok: false as const, error: error.message },
								409,
							),
						}
					}
					return yield* Effect.fail(error)
				}),
			),
		)
		if (outcome3) return outcome3.value
	}
	const fresh = yield* legacy(
		'package-credentials.mutatePackageCredentialMappings.loadPackageMappingScope',
		() =>
			loadPackageMappingScope({
				env,
				baseUrl: scope.baseUrl,
				request: scope.request,
				savedPackage: scope.savedPackage,
				canManage: scope.canManage,
			}),
	)
	return operationResult(
		yield* legacy(
			'package-credentials.mutatePackageCredentialMappings.buildPackageCredentialsView',
			() => buildPackageCredentialsView(fresh),
		),
	)
})
