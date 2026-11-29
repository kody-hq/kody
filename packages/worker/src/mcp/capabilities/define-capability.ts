import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	entitlementEmailForOwner,
	ownerIdFromCaller,
} from '#worker/request-context/owner-id.ts'
import {
	enforceWalletGuard,
	walletGuardActorUserId,
} from '#worker/wallet-guard/enforce.ts'
import { assertGuestCapabilityAllowed } from '#worker/guest/guest-policy.ts'
import { z } from 'zod'
import {
	callerContextFields,
	errorFields,
	logMcpEvent,
} from '#mcp/observability.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import type {
	Capability,
	CapabilityContext,
	CapabilityDefinition,
	CapabilityJsonSchema,
	CapabilityOutput,
	CapabilitySchemaDefinition,
	InferCapabilitySchema,
} from './types.ts'
import {
	createCapabilityTypeName,
	createSchemaTypeDefinition,
} from './schema-type-definitions.ts'
import {
	assertCallerCanAccessCapability,
	siteAccessActorTriggerOf,
} from './access-control.ts'
import { assertKodyRuntimeIdentifier } from './runtime-identifier.ts'
import { capabilityDomainNames } from './domain-metadata.ts'
import {
	findUnknownInputFields,
	knownInputFields,
	unknownInputFieldsMessage,
} from './unknown-input-fields.ts'
import {
	assertTriggeredRunCanAccessSiteCapability,
	auditTriggeredSiteCapabilityCall,
	requiresSiteAccess,
} from './triggered-site-access.ts'
import {
	assertLivePerson,
	authorizeSurface,
} from '#worker/authorization/authorize.ts'
import { assertContextRunAllowed } from '#worker/execution-contexts/context-run-policy.ts'
import { attachKodyIdDeprecationHint } from '#worker/package-registry/kody-id-deprecation.ts'

// Normalize capability authoring input into the JSON-Schema-based shape
// consumed by the registry and sandbox search surface.
export function defineCapability<
	TInputSchema extends CapabilitySchemaDefinition,
	TOutputSchema extends CapabilitySchemaDefinition | undefined = undefined,
>(
	definition: CapabilityDefinition<TInputSchema, TOutputSchema>,
): Capability<CapabilityOutput<TOutputSchema>> {
	const source = definition.source ?? 'builtin'
	if (source === 'builtin') {
		assertKodyRuntimeIdentifier('capability', definition.name)
	}
	const inputParser = createSchemaParser(definition.inputSchema)
	let knownInputFieldsMemo: { fields: Array<string> | null } | undefined
	const inputFields = () =>
		(knownInputFieldsMemo ??= {
			fields: knownInputFields(definition.inputSchema),
		}).fields
	const outputParser = definition.outputSchema
		? createSchemaParser(definition.outputSchema)
		: null
	const keywords = mergeKeywords(definition.keywords, definition.tags)

	// Derived schema artifacts (JSON Schema conversion + TypeScript type-text
	// generation) are deferred to first access: `defineCapability` runs at
	// module scope for every builtin capability, and computing these for ~99
	// capabilities burned ~100 ms of isolate cold-start CPU before anything
	// needed them. Getters keep the `Capability` shape unchanged while moving
	// the cost to the first registry/search/execute use per isolate.
	let derivedMemo: {
		inputSchema: CapabilityJsonSchema
		outputSchema: CapabilityJsonSchema | undefined
		inputTypeDefinition: string
		outputTypeDefinition: string | undefined
	} | null = null
	const derived = () => {
		if (!derivedMemo) {
			const inputSchema = toJsonSchema(definition.inputSchema)
			const outputSchema = definition.outputSchema
				? toJsonSchema(definition.outputSchema)
				: undefined
			derivedMemo = {
				inputSchema,
				outputSchema,
				inputTypeDefinition: createSchemaTypeDefinition({
					jsonSchema: inputSchema,
					typeName: createCapabilityTypeName(definition.name, 'Input'),
				}),
				outputTypeDefinition: outputSchema
					? createSchemaTypeDefinition({
							jsonSchema: outputSchema,
							typeName: createCapabilityTypeName(definition.name, 'Output'),
						})
					: undefined,
			}
		}
		return derivedMemo
	}

	return {
		name: definition.name,
		domain: definition.domain,
		description: definition.description,
		keywords,
		readOnly: definition.readOnly ?? false,
		idempotent: definition.idempotent ?? false,
		destructive: definition.destructive ?? false,
		orgPermission: definition.orgPermission,
		contextRuns: definition.contextRuns,
		requiresLivePerson: livePersonMode(definition.requiresLivePerson),
		...(definition.requiredRole
			? { requiredRole: definition.requiredRole }
			: {}),
		...(definition.requiredPermission
			? { requiredPermission: definition.requiredPermission }
			: {}),
		...(definition.featureFlag ? { featureFlag: definition.featureFlag } : {}),
		source,
		...(definition.mcpServer ? { mcpServer: definition.mcpServer } : {}),
		get inputSchema() {
			return derived().inputSchema
		},
		get outputSchema() {
			return derived().outputSchema
		},
		get inputTypeDefinition() {
			return derived().inputTypeDefinition
		},
		get outputTypeDefinition() {
			return derived().outputTypeDefinition
		},
		handler(args, ctx) {
			return Effect.gen(function* () {
				const startedAt = yield* Clock.monotonicTimeNanos
				const duration = () =>
					Clock.monotonicTimeNanos.pipe(
						Effect.map((now) => Math.round(Number(now - startedAt) / 1e6)),
					)
				const { baseUrl, hasUser, userId, storageId } = callerContextFields(
					ctx.callerContext,
				)
				const mcpCallerFields = {
					baseUrl,
					hasUser,
					userId,
					...(storageId ? { storageId } : {}),
				}
				assertContextRunAllowed(
					ctx.callerContext.request,
					definition.name,
					definition.contextRuns,
				)
				if (definition.requiresLivePerson === true) {
					assertLivePerson(ctx.callerContext.request, definition.name)
				}
				yield* assertCallerCanAccessCapability(ctx.callerContext, definition, {
					env: ctx.env,
				})
				yield* legacy('assertGuestCapabilityAllowed', () =>
					assertGuestCapabilityAllowed({
						env: ctx.env,
						callerContext: ctx.callerContext,
						capabilityName: definition.name,
						readOnly: definition.readOnly === true,
						args,
					}),
				)
				const siteAccessTrigger = requiresSiteAccess(definition)
					? siteAccessActorTriggerOf(ctx.callerContext)
					: null
				if (siteAccessTrigger) {
					yield* assertTriggeredRunCanAccessSiteCapability({
						env: ctx.env,
						callerContext: ctx.callerContext,
						capability: definition,
						trigger: siteAccessTrigger,
					})
				}
				yield* legacy('authorizeSurface', () =>
					authorizeSurface(
						{ env: ctx.env, request: ctx.callerContext.request },
						definition.orgPermission,
					),
				)
				const guard = definition.walletGuard
				if (guard) {
					const ownerId = ownerIdFromCaller(ctx.callerContext)
					yield* legacy('enforceWalletGuard', () =>
						enforceWalletGuard({
							env: ctx.env,
							ownerId,
							email: entitlementEmailForOwner(ctx.callerContext, ownerId),
							actorUserId: walletGuardActorUserId(ctx.callerContext.request),
							guard,
						}),
					)
				}

				const invoke = Effect.fn('defineCapability.invoke')(function* () {
					const unknownInputFields = findUnknownInputFields(inputFields(), args)
					const parse = Effect.gen(function* () {
						if (
							unknownInputFields.length > 0 &&
							capabilityRejectsUnknownInputFields(
								{
									readOnly: definition.readOnly === true,
									domain: definition.domain,
								},
								yield* Clock.currentTimeMillis,
							)
						) {
							return yield* Effect.fail(
								new UnknownInputFieldsError(
									unknownInputFieldsMessage(
										unknownInputFields,
										inputFields() ?? [],
									),
								),
							)
						}
						return yield* Effect.try({
							try: () =>
								inputParser(args) as InferCapabilitySchema<TInputSchema>,
							catch: (error) => error,
						})
					})
					const parsedArgs = yield* parse.pipe(
						Effect.catch((error) =>
							Effect.gen(function* () {
								const callerError = createCapabilityValidationError(
									error,
									definition.name,
									'input',
								)
								const { errorName, errorMessage } = errorFields(callerError)
								logMcpEvent({
									category: 'mcp',
									tool: 'capability',
									capabilityName: definition.name,
									domain: definition.domain,
									capabilitySource: source,
									outcome: 'failure',
									durationMs: yield* duration(),
									...mcpCallerFields,
									failurePhase: 'parse_input',
									errorName,
									errorMessage,
									cause: callerError,
								})
								return yield* Effect.fail(callerError)
							}),
						),
					)

					const livePersonRule = definition.requiresLivePerson
					if (typeof livePersonRule === 'function') {
						const required = livePersonRule(parsedArgs, ctx)
						if (Effect.isEffect(required) ? yield* required : required) {
							assertLivePerson(ctx.callerContext.request, definition.name)
						}
					}

					const result = yield* invokeCapabilityDefinition(
						definition,
						parsedArgs,
						ctx,
					).pipe(
						Effect.catchCause((cause) =>
							Effect.gen(function* () {
								if (Cause.hasInterrupts(cause))
									return yield* Effect.failCause(cause)
								const error = Cause.squash(cause)
								const { errorName, errorMessage } = errorFields(error)
								logMcpEvent({
									category: 'mcp',
									tool: 'capability',
									capabilityName: definition.name,
									domain: definition.domain,
									capabilitySource: source,
									outcome: 'failure',
									durationMs: yield* duration(),
									...mcpCallerFields,
									failurePhase: 'handler',
									errorName,
									errorMessage,
									cause: error,
								})
								return yield* Effect.fail(error)
							}),
						),
					)

					const finalize = Effect.gen(function* () {
						const finalized = yield* Effect.try({
							try: () =>
								(outputParser
									? outputParser(result)
									: result) as CapabilityOutput<TOutputSchema>,
							catch: (error) => error,
						})
						logMcpEvent({
							category: 'mcp',
							tool: 'capability',
							capabilityName: definition.name,
							domain: definition.domain,
							capabilitySource: source,
							outcome: 'success',
							durationMs: yield* duration(),
							...mcpCallerFields,
							...(unknownInputFields.length > 0
								? { ignoredInputFields: unknownInputFields.slice(0, 20) }
								: {}),
						})
						// After output parse so leftover-param hints are not stripped by
						// the capability output schema. Behavior for name/package_id
						// callers is unchanged.
						return attachKodyIdDeprecationHint(
							parsedArgs,
							finalized,
						) as CapabilityOutput<TOutputSchema>
					})
					return yield* finalize.pipe(
						Effect.catchCause((cause) =>
							Effect.gen(function* () {
								if (Cause.hasInterrupts(cause))
									return yield* Effect.failCause(cause)
								const validationError = createCapabilityValidationError(
									Cause.squash(cause),
									definition.name,
									'output',
								)
								const { errorName, errorMessage } = errorFields(validationError)
								logMcpEvent({
									category: 'mcp',
									tool: 'capability',
									capabilityName: definition.name,
									domain: definition.domain,
									capabilitySource: source,
									outcome: 'failure',
									durationMs: yield* duration(),
									...mcpCallerFields,
									failurePhase: 'parse_output',
									errorName,
									errorMessage,
									cause: validationError,
								})
								return yield* Effect.fail(validationError)
							}),
						),
					)
				})

				if (!siteAccessTrigger) return yield* invoke()
				return yield* auditTriggeredSiteCapabilityCall(
					{
						env: ctx.env,
						callerContext: ctx.callerContext,
						capabilityName: definition.name,
						trigger: siteAccessTrigger,
					},
					invoke,
				)
			})
		},
	}
}

function invokeCapabilityDefinition<
	TInput extends CapabilitySchemaDefinition,
	TOutput extends CapabilitySchemaDefinition | undefined,
>(
	definition: CapabilityDefinition<TInput, TOutput>,
	args: InferCapabilitySchema<TInput>,
	ctx: CapabilityContext,
) {
	return Effect.suspend(() => {
		const result = definition.handler(args, ctx)
		return Effect.isEffect(result)
			? result
			: legacy(
					`capabilityDefinition.${definition.name}`,
					() => result as PromiseLike<CapabilityOutput<TOutput>>,
				)
	})
}

function livePersonMode(
	rule: true | ((...args: Array<never>) => unknown) | undefined,
): Capability['requiresLivePerson'] {
	if (rule === true) return 'always'
	return rule ? 'by-input' : 'never'
}

/**
 * Day every capability starts rejecting unknown input fields. Until then
 * only read-only and admin capabilities reject them; the rest still drop
 * them and log the field names as `ignoredInputFields` on the `mcp-event`
 * line, so callers that send extras can be found first (kody-hq/kody#4337).
 *
 * Remove when: 2026-12-14 (America/Denver) has passed. Delete this date,
 * `capabilityRejectsUnknownInputFields`, and `ignoredInputFields`, and reject
 * unknown fields on every capability.
 */
export const unknownInputFieldsRejectedEverywhereDate = '2026-12-14'
const unknownInputFieldsRejectedEverywhereAt = Date.parse(
	`${unknownInputFieldsRejectedEverywhereDate}T00:00:00-07:00`,
)

export function capabilityRejectsUnknownInputFields(
	capability: { readOnly: boolean; domain: string },
	now = Clock.Clock.defaultValue().currentTimeMillisUnsafe(),
) {
	return (
		capability.readOnly ||
		capability.domain === capabilityDomainNames.admin ||
		now >= unknownInputFieldsRejectedEverywhereAt
	)
}

class UnknownInputFieldsError extends Error {}

function createCapabilityValidationError(
	error: unknown,
	capabilityName: string,
	valueKind: 'input' | 'output',
) {
	if (error instanceof UnknownInputFieldsError) {
		return new McpCallerError(
			[
				`Invalid input for capability "${capabilityName}".`,
				error.message,
				`Repair: Call search({ entity: "capability:${capabilityName}" }) for the exact input shape.`,
			].join('\n'),
			{ cause: error },
		)
	}
	if (!(error instanceof z.ZodError)) return error

	if (valueKind === 'input') {
		return new McpCallerError(
			[
				`Invalid input for capability "${capabilityName}".`,
				z.prettifyError(error),
				`Repair: Call search({ entity: "capability:${capabilityName}" }) for the exact input shape.`,
			].join('\n'),
			{ cause: error },
		)
	}

	return new Error(
		[
			`Capability "${capabilityName}" returned an invalid output shape.`,
			z.prettifyError(error),
			'This is a capability implementation error; changing the input shape will not repair it.',
		].join('\n'),
		{ cause: error },
	)
}

function mergeKeywords(
	keywords: Array<string> | undefined,
	tags: Array<string> | undefined,
) {
	return Array.from(new Set([...(keywords ?? []), ...(tags ?? [])]))
}

function createSchemaParser(schema: CapabilitySchemaDefinition) {
	if (isZodSchema(schema)) {
		return (value: unknown) => schema.parse(value)
	}

	return (value: unknown) => value
}

function toJsonSchema(
	schema: CapabilitySchemaDefinition,
): CapabilityJsonSchema {
	if (isZodSchema(schema)) {
		return normalizeJsonSchemaDefaultsOptional(
			z.toJSONSchema(schema),
		) as CapabilityJsonSchema
	}

	return schema
}

function normalizeJsonSchemaDefaultsOptional(schema: unknown): unknown {
	if (!schema || typeof schema !== 'object') return schema
	if (Array.isArray(schema)) {
		return schema.map((item) => normalizeJsonSchemaDefaultsOptional(item))
	}

	const normalizedEntries = Object.entries(schema).map(([key, value]) => [
		key,
		normalizeJsonSchemaDefaultsOptional(value),
	])
	const normalizedSchema = Object.fromEntries(normalizedEntries) as Record<
		string,
		unknown
	>

	const properties = normalizedSchema.properties
	if (
		properties &&
		typeof properties === 'object' &&
		!Array.isArray(properties) &&
		Array.isArray(normalizedSchema.required)
	) {
		const required = normalizedSchema.required.filter(
			(propertyName): propertyName is string =>
				typeof propertyName === 'string',
		)
		const optionalByDefault = required.filter((propertyName) => {
			const propertySchema = (properties as Record<string, unknown>)[
				propertyName
			]
			return (
				propertySchema &&
				typeof propertySchema === 'object' &&
				!Array.isArray(propertySchema) &&
				'default' in propertySchema
			)
		})

		if (optionalByDefault.length > 0) {
			const nextRequired = required.filter(
				(propertyName) => !optionalByDefault.includes(propertyName),
			)

			if (nextRequired.length > 0) {
				normalizedSchema.required = nextRequired
			} else {
				delete normalizedSchema.required
			}
		}
	}

	return normalizedSchema
}

function isZodSchema(schema: CapabilitySchemaDefinition): schema is z.ZodType {
	return schema instanceof z.ZodType
}
