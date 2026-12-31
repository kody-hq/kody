import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { ConsoleObserver } from '#worker/run-records/build-output.ts'
import { reportedCallerModulesForArtifact } from '#worker/package-runtime/module-graph-artifacts.ts'
import { servingCommitForSource } from '#worker/repo/serving-commit.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { runBundledModuleWithRegistry } from '#mcp/run-kody-registry.ts'
import type {
	AutomationRouting,
	ContextRunDeferral,
} from '#worker/execution-contexts/automation-execution.ts'
import { resolvePackageAutomationRouting } from './automation-routing.ts'
import type { AutomationExecutionTarget } from '#worker/execution-contexts/automation-settings.ts'
import type {
	RunRecordContext,
	RunRecordHandle,
} from '#worker/run-records/types.ts'
import { withRunStartedBy } from '#worker/run-records/service.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { getEntitySourceByIdForUser } from '#worker/repo/entity-sources.ts'
import { loadServingPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import {
	getEmailAttachmentById,
	getEmailMessageWithAttachmentsById,
} from '#worker/email/service.ts'
import { getInternalEmailMessageById } from '#worker/email/mailbox-internal-read.ts'
import { resolveBackgroundMcpUser } from '#worker/identity/background-mcp-user.ts'
import { isAccountSuspendedError } from '#worker/account/account-suspension.ts'
import {
	authorizationUnavailableErrorCode,
	isAuthorizationUnavailableError,
} from '#worker/authorization/authorization-unavailable.ts'
import {
	CredentialClientError,
	loadRunCredentialNeeds,
	openCredentialClient,
} from '#worker/credentials/credential-client.ts'
import { newRunCredentialClientBinding } from '#worker/credentials/credential-client-handle.ts'
import { consumeDailyEntitlement } from '#worker/entitlements/service.ts'
import {
	budgetLimitErrorCode,
	computeOverageLimitErrorCode,
	entitlementLimitErrorCode,
	isBudgetLimitError,
	isComputeOverageLimitError,
	isMonthlySafetyCapError,
	isEntitlementLimitError,
} from '#worker/entitlements/errors.ts'
import { authorize } from '#worker/authorization/authorize.ts'
import { getOrgById } from '#worker/orgs/repo.ts'
import {
	backgroundRunBilledActor,
	enablementIdOf,
} from '#worker/request-context/request-context.ts'
import {
	automationInvocationsPerDayResource,
	shouldConsumeAutomationInvocationEntitlement,
} from './automation-invocation-entitlement.ts'
import {
	buildPackageInvocationStorageId,
	createRepoContext,
	resolveInvocationMeteringSurface,
	resolveInvocationRuntimeName,
	resolveInvocationRuntimeSurface,
	sourceRevisionChangedErrorCode,
	type PackageInvocationActor,
	type PackageInvocationResponse,
	type PackageModuleSelector,
	type PackageSourceRevisionOptions,
} from './common.ts'
import {
	ensureModuleArtifact,
	isMissingPackageModuleError,
	isTransientModuleArtifactError,
} from './module-artifacts.ts'
import {
	defaultExecutorTimeoutMs,
	packageModuleDefaultTimeoutMs,
} from '#mcp/executor-budgets.ts'
import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'
import { buildSubscriptionInvocationRunMetadata } from './subscription-envelope.ts'
import {
	buildExecutionErrorResponse,
	buildExecutionSuccessResponse,
	buildJsonErrorResponse,
} from './responses.ts'
import type { ExecutionContextRunMetadata } from '#worker/execution-contexts/routing.ts'

/**
 * One saved-package module execution, uncoupled from durability:
 *
 * - `completed`: the sandbox ran and the export succeeded.
 * - `failed`: the sandbox ran and errored, the module/export was missing, the
 *   owning account is suspended (403 `account_suspended`; the keyed path
 *   checks this before claiming, so it only lands here mid-invocation), or an
 *   unexpected error interrupted the run. Keyed callers persist this as a
 *   terminal ledger state.
 * - `artifact-unavailable`: artifact preparation failed transiently before
 *   any sandbox work started. Nothing executed, so keyed callers release
 *   their claim and key-less callers can simply retry.
 * - `pre-execution-denied`: a gate before sandbox work rejected the invoke
 *   (daily automation quota, a pinned source revision that moved, or a
 *   missing required executor credential). Same release semantics as
 *   `artifact-unavailable` so a keyed retry can succeed after the UTC day
 *   rolls, the limit rises, or a credential is connected.
 *
 * `logs` / `result` / `error` carry what the registry would otherwise feed
 * its own run-record finish, for keyed callers that own the run record via
 * `externalRunRecordHandle` and finish it together with the ledger write.
 */
export type SavedPackageModuleRunOutcome =
	| {
			kind: 'completed'
			response: PackageInvocationResponse
			logs: Array<string>
			result: unknown
			deferredContextRun?: ContextRunDeferral
	  }
	| {
			kind: 'failed'
			response: PackageInvocationResponse
			logs: Array<string>
			error: unknown
	  }
	| {
			kind: 'artifact-unavailable'
			response: PackageInvocationResponse
			/** Underlying preparation failure, for the owner's run record. */
			error: unknown
	  }
	| { kind: 'pre-execution-denied'; response: PackageInvocationResponse }

export type SavedPackageModuleRunInput = {
	env: Env
	baseUrl: string
	actor: PackageInvocationActor
	savedPackage: SavedPackageRecord
	invocationName: string
	moduleSelector: PackageModuleSelector
	params?: Record<string, unknown>
	/**
	 * `null` for key-less (ephemeral) invocations: no ledger row exists, the
	 * response carries no `idempotency` section, and the run record downgrades
	 * to on-failure-only persistence (see `runPersistenceForContext`).
	 */
	idempotencyKey: string | null
	/** Ledger row id for keyed invocations; `null` for key-less ones. */
	invocationId: string | null
	source: string | null
	topic: string | null
	notFoundCode: 'export_not_found' | 'subscription_not_found'
	runtimeInvokeDepth?: number
	waitUntil?: (promise: Promise<unknown>) => void
	/**
	 * Artifact already prepared by a host invoke check phase moments
	 * earlier; skips a second manifest + artifact load.
	 */
	preloadedModuleArtifact?: Awaited<
		ReturnType<typeof ensureModuleArtifact>
	> | null
	/**
	 * Overrides the surface's sandbox wall-clock budget. Workflow and queued
	 * webhook callers pass the background budget for their export invocations.
	 */
	executorTimeoutMs?: number | null
	onConsole?: ConsoleObserver
	/** Parent execute deadline for cooperative cancellation of nested invokes. */
	signal?: AbortSignal
	/**
	 * Keyed path: the caller already claimed the run record together with the
	 * idempotency-ledger row (one DO call) and finishes both together from
	 * the outcome, so the registry must not begin or finish a run record of
	 * its own. The handle's context still feeds `parentRunRecord` for nested
	 * invoke/event tools, and is enriched here with the `publishedCommit`
	 * that is only known after the artifact loads.
	 */
	externalRunRecordHandle?: RunRecordHandle | null
	/** Where an automation asked to run (execution contexts). */
	executionRouting?: AutomationRouting | null
	/** Caller-owned record (workflow step) that a context run hangs under. */
	parentRunHandle?: RunRecordHandle | null
	/** Declared automation whose execution setting applies. */
	executionTarget?: AutomationExecutionTarget | null
	/**
	 * Optional listener for execution-context routing updates (machine takes,
	 * queues, or falls back to cloud) on a separate parent row like an
	 * ack-queue webhook delivery.
	 */
	onExecutionContextUpdate?: (
		metadata: ExecutionContextRunMetadata,
	) => Promise<void> | void
	/** Workflow step run whose external writes are counted. */
	workflowStepRunId?: string | null
	/** Report, and optionally pin, the commit this run resolves. */
	sourceRevision?: PackageSourceRevisionOptions | null
	assertCanDispatch?: () => Promise<void>
	disallowOfflineQueue?: boolean
	pinnedSubscriptionCommit?: string
}

async function requiredExecutorCredentialError(input: {
	env: Env
	callerContext: ReturnType<typeof createMcpCallerContext>
	packageId: string
	idempotencyKey: string | null
}): Promise<PackageInvocationResponse | null> {
	const request = input.callerContext.request
	if (!request?.actor) return null
	if (enablementIdOf(request) || request.credential.kind === 'package-app') {
		return null
	}
	const runNeeds = await loadRunCredentialNeeds({
		env: input.env,
		orgId: request.org.id,
		packageIds: [input.packageId],
		request,
	})
	const requiredNeeds = [...runNeeds.values()].filter(
		(need) => need.supplier === 'executor' && need.required !== false,
	)
	if (requiredNeeds.length === 0) return null

	const credentialContext = {
		env: input.env,
		callerContext: input.callerContext,
		binding: newRunCredentialClientBinding(),
		packageId: input.packageId,
		runNeeds: async () => runNeeds,
	}
	for (const need of requiredNeeds) {
		try {
			await openCredentialClient(credentialContext, { key: need.key })
		} catch (error) {
			if (!(error instanceof CredentialClientError)) throw error
			return buildJsonErrorResponse({
				status: 409,
				code: 'credential_required',
				message: `Required credential need "${need.key}" is not connected. Connect need:${need.key} before running this package.`,
				idempotencyKey: input.idempotencyKey ?? undefined,
			})
		}
	}
	return null
}

export async function runSavedPackageModuleOnce(
	input: SavedPackageModuleRunInput,
): Promise<SavedPackageModuleRunOutcome> {
	let executionStarted = false
	try {
		const user = await resolveBackgroundMcpUser(
			input.env.APP_DB,
			input.actor.orgId,
		)
		const subscriptionManifest = input.pinnedSubscriptionCommit
			? await loadServingPackageManifestBySourceId({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.actor.orgId,
					sourceId: input.savedPackage.sourceId,
				})
			: undefined
		const subscriptionCommit = subscriptionManifest?.source.published_commit
		if (
			subscriptionManifest &&
			subscriptionCommit !== input.pinnedSubscriptionCommit
		) {
			return {
				kind: 'pre-execution-denied',
				response: buildJsonErrorResponse({
					status: 409,
					code: sourceRevisionChangedErrorCode,
					message:
						'The subscriber was republished during event delivery. Resolve its subscription again before retrying.',
					idempotencyKey: input.idempotencyKey ?? undefined,
				}),
			}
		}
		const { artifact, source: sourceRow } =
			input.preloadedModuleArtifact ??
			(await ensureModuleArtifact({
				env: input.env,
				baseUrl: input.baseUrl,
				packageManifest: subscriptionManifest,
				savedPackage: input.savedPackage,
				selector: input.moduleSelector,
				userId: input.actor.orgId,
			}))
		const executionTarget = input.executionTarget ?? null
		const repoSource =
			artifact.packageContext?.sourceId == null ||
			artifact.packageContext.sourceId === sourceRow.id
				? sourceRow
				: await getEntitySourceByIdForUser(input.env.APP_DB, {
						id: artifact.packageContext.sourceId,
						userId: input.actor.orgId,
					})
		const resolvedPublishedCommit =
			artifact.publishedCommit ??
			(repoSource ? servingCommitForSource(repoSource) : null)
		input.sourceRevision?.onResolved?.(resolvedPublishedCommit)
		const pinnedCommit =
			input.pinnedSubscriptionCommit ??
			input.sourceRevision?.pinnedCommit ??
			null
		if (pinnedCommit && pinnedCommit !== resolvedPublishedCommit) {
			return {
				kind: 'pre-execution-denied',
				response: buildJsonErrorResponse({
					status: 409,
					code: sourceRevisionChangedErrorCode,
					message: `Package "${input.savedPackage.kodyId}" was republished after this run was queued: it was pinned to commit ${pinnedCommit} but the published commit is now ${resolvedPublishedCommit ?? 'unknown'}. Nothing ran. Create a new workflow to run the current revision.`,
					idempotencyKey: input.idempotencyKey ?? undefined,
				}),
			}
		}
		if (
			shouldConsumeAutomationInvocationEntitlement({
				actorTokenId: input.actor.sourceId,
				runtimeInvokeDepth: input.runtimeInvokeDepth ?? 0,
			})
		) {
			// Sibling daily automation quota before sandbox work so over-limit
			// webhooks / package-export / subscription / workflow invokes cost
			// nothing. Failed attempts still count. Distinct from MCP
			// execute_unique_workers_per_day and scheduled job_runs_per_day.
			try {
				const orgRecord = await getOrgById(input.env.APP_DB, input.actor.orgId)
				const orgSlug = orgRecord?.slug?.trim() || user.username?.trim() || null
				const automationSource =
					input.actor.request.kind === 'schedule'
						? 'schedule'
						: input.actor.request.kind === 'webhook'
							? 'webhook'
							: input.actor.request.kind === 'inbound-email'
								? 'email'
								: 'event'
				const billedActor = backgroundRunBilledActor(input.actor.request)
				await consumeDailyEntitlement({
					db: input.env.APP_DB,
					env: input.env,
					userId: input.actor.orgId,
					email: entitlementEmailForOwner({ user }, input.actor.orgId),
					resource: automationInvocationsPerDayResource,
					orgBudget: billedActor
						? {
								orgId: input.actor.orgId,
								orgSlug,
								actorUserId: billedActor.userId,
								actorUsername: billedActor.username,
							}
						: {
								orgId: input.actor.orgId,
								orgSlug,
								automationSource,
								actorUserId: null,
							},
				})
			} catch (error) {
				if (
					isEntitlementLimitError(error) ||
					isComputeOverageLimitError(error) ||
					isMonthlySafetyCapError(error) ||
					isBudgetLimitError(error)
				) {
					return {
						kind: 'pre-execution-denied',
						response: buildJsonErrorResponse({
							status: 429,
							code: isEntitlementLimitError(error)
								? entitlementLimitErrorCode
								: isBudgetLimitError(error)
									? budgetLimitErrorCode
									: isMonthlySafetyCapError(error)
										? error.details.code
										: computeOverageLimitErrorCode,
							message: error.message,
							idempotencyKey: input.idempotencyKey ?? undefined,
							details: error.details,
						}),
					}
				}
				throw error
			}
		}
		const callerContext = createMcpCallerContext({
			baseUrl: input.baseUrl,
			executionOrigin: 'background',
			user,
			storageContext: {
				sessionId: null,
				appId: input.savedPackage.id,
				packageId: input.savedPackage.id,
				storageId: buildPackageInvocationStorageId(input.savedPackage.id),
			},
			repoContext: repoSource ? createRepoContext(repoSource) : null,
			source: input.actor.request,
			resourceEventDepth: input.actor.resourceEventDepth ?? null,
		})
		// A run reads org mail only with its person's email:read.
		const requireRunEmailRead = () =>
			authorize(
				{ env: input.env, request: callerContext.request },
				'email:read',
			)
		const runtimeSurface = resolveInvocationRuntimeSurface({
			selector: input.moduleSelector,
			source: input.source,
		})
		const packageContext = artifact.packageContext ?? {
			packageId: input.savedPackage.id,
			kodyId: input.savedPackage.kodyId,
			sourceId: input.savedPackage.sourceId,
		}
		const missingCredential = await requiredExecutorCredentialError({
			env: input.env,
			callerContext,
			packageId: packageContext.packageId,
			idempotencyKey: input.idempotencyKey,
		})
		if (missingCredential) {
			return { kind: 'pre-execution-denied', response: missingCredential }
		}
		const externalHandle = input.externalRunRecordHandle ?? null
		if (externalHandle) {
			// The caller claimed before the artifact loaded, so its context could
			// not know the published commit yet; enrich it for the terminal write.
			externalHandle.context = {
				...externalHandle.context,
				publishedCommit: resolvedPublishedCommit,
			}
		}
		const runRecord: RunRecordContext | null = externalHandle
			? externalHandle.context
			: runtimeSurface == null
				? null
				: withRunStartedBy(
						{
							packageId: input.savedPackage.id,
							kodyId: input.savedPackage.kodyId,
							sourceId: input.savedPackage.sourceId,
							publishedCommit: resolvedPublishedCommit,
							surface: runtimeSurface,
							name: resolveInvocationRuntimeName({
								surface: runtimeSurface,
								invocationName: input.invocationName,
								topic: input.topic,
							}),
							invocationId: input.invocationId,
							idempotencyKey: input.idempotencyKey,
							metadata: buildSubscriptionInvocationRunMetadata({
								exportName: input.invocationName,
								isSubscription: input.moduleSelector.kind === 'subscription',
								source: input.source,
								topic: input.topic,
								params: input.params,
							}),
						},
						callerContext.request,
					)
		const executorTimeoutMs =
			input.executorTimeoutMs === undefined
				? packageModuleDefaultTimeoutMs(input.moduleSelector.kind)
				: input.executorTimeoutMs
		executionStarted = true
		const executionResult = await runBundledModuleWithRegistry(
			input.env,
			callerContext,
			{
				mainModule: artifact.mainModule,
				modules: artifact.modules,
				reportedCallerModules: reportedCallerModulesForArtifact(artifact),
				dependencies: artifact.dependencies,
				...(artifact.packageBindingRewrite === undefined
					? {}
					: { packageBindingRewrite: artifact.packageBindingRewrite }),
			},
			input.params,
			{
				executorTimeoutMs,
				...(input.onConsole ? { onConsole: input.onConsole } : {}),
				signal: input.signal,
				assertCanDispatch: input.assertCanDispatch,
				...(input.executionRouting || executionTarget
					? {
							resolveExecutionRouting: async () => {
								const routing =
									input.executionRouting ??
									(executionTarget
										? await resolvePackageAutomationRouting({
												env: input.env,
												orgId: input.actor.orgId,
												packageId: input.savedPackage.id,
												sourceId: input.savedPackage.sourceId,
												target: executionTarget,
												manifest: subscriptionManifest?.manifest,
											})
										: null)
								const parentHandle =
									externalHandle ?? input.parentRunHandle ?? null
								return routing
									? {
											...routing,
											...(input.disallowOfflineQueue &&
											routing.setting?.whenOffline === 'queue'
												? {
														setting: {
															...routing.setting,
															whenOffline: 'fail' as const,
															queueMinutes: undefined,
														},
													}
												: {}),
											surfaceTimeoutMs:
												executorTimeoutMs ?? defaultExecutorTimeoutMs,
											parentRunRecord: parentHandle?.context ?? null,
											parentRunId: parentHandle?.id ?? null,
											parentRunHandle: parentHandle,
											...(input.onExecutionContextUpdate
												? { onRoutingUpdate: input.onExecutionContextUpdate }
												: {}),
										}
									: null
							},
						}
					: {}),
				// No ambient `storage` binding: package code reaches its bucket via
				// `packageStorage()` (granted through packageContext below). Legacy
				// ambient use gets the structured runtime_helper_unbound hint.
				// Keyed callers own their run record (claimed with the ledger row);
				// the registry must not begin/finish a second one for this run.
				// Still pass the observed surface so UWD is not inferred as
				// package_export for subscription / webhook keyed runs.
				// Permanent: stored data or clients from before this change still exist.
				runRecord: externalHandle ? null : runRecord,
				workflowStepRunId: input.workflowStepRunId ?? null,
				runSurface:
					runRecord?.surface ??
					resolveInvocationMeteringSurface({
						selector: input.moduleSelector,
						source: input.source,
					}),
				emailTools: {
					getMessage: async (messageId) => {
						await requireRunEmailRead()
						const loaded = await getEmailMessageWithAttachmentsById({
							env: input.env,
							db: input.env.APP_DB,
							userId: input.actor.orgId,
							messageId,
						})
						if (!loaded) {
							throw new McpCallerError(`Email message not found: ${messageId}`)
						}
						return {
							id: loaded.message.id,
							direction: loaded.message.direction,
							inbox_id: loaded.message.inboxId,
							thread_id: loaded.message.threadId,
							from_address: loaded.message.fromAddress,
							envelope_from: loaded.message.envelopeFrom,
							to_addresses: loaded.message.toAddresses,
							cc_addresses: loaded.message.ccAddresses,
							bcc_addresses: loaded.message.bccAddresses,
							reply_to_addresses: loaded.message.replyToAddresses,
							subject: loaded.message.subject,
							message_id_header: loaded.message.messageIdHeader,
							in_reply_to_header: loaded.message.inReplyToHeader,
							references: loaded.message.references,
							headers: loaded.message.headers,
							auth_results: loaded.message.authResults,
							text_body: loaded.message.textBody,
							html_body: loaded.message.htmlBody,
							raw_size: loaded.message.rawSize,
							processing_status: loaded.message.processingStatus,
							provider_message_id: loaded.message.providerMessageId,
							delivery_status: loaded.message.deliveryStatus,
							delivery_status_at: loaded.message.deliveryStatusAt,
							error: loaded.message.error,
							received_at: loaded.message.receivedAt,
							sent_at: loaded.message.sentAt,
							created_at: loaded.message.createdAt,
							updated_at: loaded.message.updatedAt,
							attachments: loaded.attachments.map((attachment) => ({
								id: attachment.id,
								filename: attachment.filename,
								content_type: attachment.contentType,
								content_id: attachment.contentId,
								disposition: attachment.disposition,
								size: attachment.size,
								storage_kind: attachment.storageKind,
								storage_key: attachment.storageKey,
								created_at: attachment.createdAt,
							})),
						}
					},
					getAttachment: async (attachmentId) => {
						await requireRunEmailRead()
						const attachment = await getEmailAttachmentById({
							env: input.env,
							db: input.env.APP_DB,
							blobs: input.env.EMAIL_BLOBS,
							userId: input.actor.orgId,
							attachmentId,
						})
						if (!attachment) {
							throw new McpCallerError(
								`Email attachment not found: ${attachmentId}`,
							)
						}
						const message = await getInternalEmailMessageById({
							env: input.env,
							ownerId: input.actor.orgId,
							messageId: attachment.messageId,
						})
						if (!message) {
							// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
							throw new Error(
								`Email message not found for attachment: ${attachment.messageId}`,
							)
						}
						return {
							id: attachment.id,
							message_id: attachment.messageId,
							filename: attachment.filename,
							content_type: attachment.contentType,
							content_id: attachment.contentId,
							disposition: attachment.disposition,
							size: attachment.size,
							storage_kind: attachment.storageKind,
							storage_key: attachment.storageKey,
							created_at: attachment.createdAt,
							message: {
								id: message.id,
								message_id_header: message.messageIdHeader,
								subject: message.subject,
							},
							content: attachment.content,
							content_base64: attachment.contentBase64,
						}
					},
				},
				packageContext,
				packageRealtime: true,
				packageInvokeDepth: input.runtimeInvokeDepth ?? 0,
				waitUntil: input.waitUntil,
			},
		)
		if (executionResult.error) {
			return {
				kind: 'failed',
				response: {
					...buildExecutionErrorResponse({
						savedPackage: input.savedPackage,
						invocationName: input.invocationName,
						idempotencyKey: input.idempotencyKey,
						source: input.source,
						topic: input.topic,
						error: executionResult.error,
						logs: executionResult.logs ?? [],
					}),
					...(executionResult.executionContextMetadata
						? { executionContext: executionResult.executionContextMetadata }
						: {}),
				},
				logs: executionResult.logs ?? [],
				error: executionResult.error,
			}
		}
		const { persistableExecutionArtifacts } =
			await import('#mcp/downstream-mcp-result.ts')
		const persistedArtifacts = persistableExecutionArtifacts(
			executionResult.result,
		)
		return {
			kind: 'completed',
			response: {
				...buildExecutionSuccessResponse({
					savedPackage: input.savedPackage,
					invocationName: input.invocationName,
					idempotencyKey: input.idempotencyKey,
					source: input.source,
					topic: input.topic,
					result: persistedArtifacts.result,
					rawContent: persistedArtifacts.rawContent,
					rawContentOmitted: persistedArtifacts.rawContentOmitted,
					logs: executionResult.logs ?? [],
				}),
				...(executionResult.executionContextMetadata
					? { executionContext: executionResult.executionContextMetadata }
					: {}),
			},
			logs: executionResult.logs ?? [],
			result: persistedArtifacts.result,
			...(executionResult.executionContext
				? { deferredContextRun: executionResult.executionContext }
				: {}),
		}
	} catch (error) {
		const forbidden = isAccountSuspendedError(error)
			? error.code
			: error instanceof McpCallerError &&
				  error.code === 'subscription_access_revoked'
				? error.code
				: null
		if (forbidden) {
			return {
				kind: 'failed',
				response: buildJsonErrorResponse({
					status: 403,
					code: forbidden,
					message: getErrorMessage(error),
					idempotencyKey: input.idempotencyKey ?? undefined,
				}),
				logs: [],
				error,
			}
		}
		if (
			!executionStarted &&
			!isMissingPackageModuleError(error) &&
			isTransientModuleArtifactError(error)
		) {
			return {
				kind: 'artifact-unavailable',
				response: buildJsonErrorResponse({
					status: 503,
					code: 'artifact_preparation_failed',
					message:
						'Package artifact preparation failed before execution. Please retry.',
					idempotencyKey: input.idempotencyKey ?? undefined,
				}),
				error,
			}
		}
		if (isAuthorizationUnavailableError(error)) {
			return {
				kind: 'failed',
				response: buildJsonErrorResponse({
					status: 503,
					code: authorizationUnavailableErrorCode,
					message: getErrorMessage(error),
					idempotencyKey: input.idempotencyKey ?? undefined,
				}),
				logs: [],
				error,
			}
		}
		if (isMissingPackageModuleError(error)) {
			return {
				kind: 'failed',
				response: buildJsonErrorResponse({
					status: 404,
					code: input.notFoundCode,
					message: getErrorMessage(error),
					idempotencyKey: input.idempotencyKey ?? undefined,
				}),
				logs: [],
				error,
			}
		}
		return {
			kind: 'failed',
			response: buildJsonErrorResponse({
				status: 500,
				code: 'invocation_failed',
				message: getErrorMessage(error),
				idempotencyKey: input.idempotencyKey ?? undefined,
			}),
			logs: [],
			error,
		}
	}
}

/**
 * Key-less (lean) invocation path: contract-checked upstream, executed in the
 * target package's own runtime, with no idempotency ledger row, no account
 * write lease, and run records persisted on failure only. This is the
 * ephemeral counterpart to `invokeSavedPackageModule` (the keyed,
 * exactly-once path).
 */
export async function runSavedPackageModuleEphemeral(
	input: Omit<
		SavedPackageModuleRunInput,
		'idempotencyKey' | 'invocationId' | 'externalRunRecordHandle'
	>,
): Promise<PackageInvocationResponse> {
	const outcome = await runSavedPackageModuleOnce({
		...input,
		idempotencyKey: null,
		invocationId: null,
		externalRunRecordHandle: null,
	})
	return outcome.response
}
