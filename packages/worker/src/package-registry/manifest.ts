import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { listJsonSchemaSubsetProblems } from '@kody-internal/shared/json-schema-subset.ts'
import { readPackageAppAssetsDirectoryValue } from '@kody-internal/shared/package-app-assets-declaration.ts'
import {
	getPackageAppHostLabelLengthError,
	isPackageAppHostLabelReservedPackageLeaf,
	packageAppHostLabelReservedPackageLeafMessage,
} from '@kody-internal/shared/package-app-host-label.ts'
import {
	isPackageAppHostReservedPackageLeaf,
	packageAppHostReservedPackageLeafMessage,
} from '@kody-internal/shared/package-app-host-paths.ts'
import {
	getPackageAppIdError,
	normalizePackageAppId,
	packageAppDefaultId,
	packageAppDefinitionFieldNames,
} from '@kody-internal/shared/package-app-id.ts'
import { z } from 'zod'
import { UserCodeError } from '#worker/user-code-error.ts'
import type {
	ModuleAstNode,
	ModuleSourceParser,
} from '#worker/module-source.ts'
import {
	collectLocalValueDeclarations,
	collectValueReferenceNames,
	describeReferencedValue,
	type LocalValueDeclaration,
	type ResolveLocalValue,
} from './export-value-types.ts'
import {
	getAuthoredPackageJsonSchema,
	getPackageCredentialsSchema,
	getPackageMachineNeedsSchema,
	packageAppVisitorNeedKeyPattern,
	webhookDefaultRateLimitPerMinute,
	type AuthoredPackageJson,
	type PackageAppAnonymousRealtimeMode,
	type PackageExportTarget,
	type PackageWebhookChallenge,
	type WebhookFormFields,
	type WebhookSignedPayload,
} from './types.ts'

const packageManifestPath = 'package.json'
const customPackageEventTopicPattern =
	/^@[a-z0-9][a-z0-9._-]*\/[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/

export function packageEventTopicScope(topic: string) {
	return customPackageEventTopicPattern.test(topic)
		? getPackageNameScope(topic)
		: null
}

function isScopedPackageName(name: string) {
	const trimmed = name.trim()
	if (!trimmed.startsWith('@')) {
		return false
	}

	const separator = trimmed.indexOf('/')
	return separator > 1 && separator < trimmed.length - 1
}

function getExpectedKodyName(name: string) {
	const trimmed = name.trim()
	const separator = trimmed.indexOf('/')
	return separator === -1 ? trimmed : trimmed.slice(separator + 1)
}

function getPackageNameScope(name: string) {
	const trimmed = name.trim()
	const separator = trimmed.indexOf('/')
	if (separator <= 1) return null
	return trimmed.slice(1, separator)
}

function assertPackageEmittedEventTopics(input: {
	manifest: AuthoredPackageJson
	manifestPath?: string
}) {
	const packageScope = getPackageNameScope(input.manifest.name)
	for (const [topic, emittedEvent] of Object.entries(
		input.manifest.kody.emits ?? {},
	)) {
		if (!customPackageEventTopicPattern.test(topic)) {
			throw new Error(
				`Invalid ${input.manifestPath ?? packageManifestPath}:\nkody.emits topic "${topic}" must use the scoped form "@scope/topic.name" with a lower-dot-case topic body.`,
			)
		}
		const topicScope = getPackageNameScope(topic)
		if (topicScope !== packageScope) {
			throw new Error(
				`Invalid ${input.manifestPath ?? packageManifestPath}:\nkody.emits topic "${topic}" must use the package scope "@${packageScope}" (for example "@${packageScope}/${topic.slice(topic.indexOf('/') + 1)}").`,
			)
		}
		if (emittedEvent.payloadSchema !== undefined) {
			const rootType = emittedEvent.payloadSchema['type']
			if (rootType !== 'object') {
				throw new Error(
					`Invalid ${input.manifestPath ?? packageManifestPath}:\nkody.emits topic "${topic}" payloadSchema must declare "type": "object" (event payloads are JSON objects).`,
				)
			}
			const problems = listJsonSchemaSubsetProblems(emittedEvent.payloadSchema)
			if (problems.length > 0) {
				throw new Error(
					`Invalid ${input.manifestPath ?? packageManifestPath}:\nkody.emits topic "${topic}" payloadSchema is not a supported JSON Schema subset:\n${problems.join('\n')}`,
				)
			}
		}
	}
}

export function assertAuthoredPackageJsonNameScope(input: {
	manifest: AuthoredPackageJson
	expectedPackageScope: string
	manifestPath?: string
}) {
	const expectedScope = input.expectedPackageScope.trim().replace(/^@/, '')
	const actualScope = getPackageNameScope(input.manifest.name)
	if (actualScope !== expectedScope) {
		throw new Error(
			`Invalid ${input.manifestPath ?? packageManifestPath}:\npackage.json name "${input.manifest.name}" must use the authenticated user's package scope "@${expectedScope}/*".`,
		)
	}
}

export type PackageManifestParseMode = 'authoring' | 'published'

export function parseAuthoredPackageJson(input: {
	content: string
	manifestPath?: string
	expectedPackageScope?: string
	/**
	 * `authoring` (default) is write/publish: leftover `kody.app.runtime` is
	 * rejected so kits cannot hide a removed mode. `published` is snapshot
	 * load: the field is inert (every entry is a fetch handler) and must not
	 * brick host-setup / appFetch.
	 */
	mode?: PackageManifestParseMode
}): AuthoredPackageJson {
	let parsed: unknown
	try {
		parsed = JSON.parse(input.content)
	} catch (cause) {
		throw new Error(
			`Failed to parse ${input.manifestPath ?? packageManifestPath}: ${getErrorMessage(
				cause,
			)}`,
		)
	}
	normalizeAuthoredPackageApps(
		parsed,
		input.manifestPath ?? packageManifestPath,
	)
	assertNoRetiredKodyFields({
		parsed,
		manifestPath: input.manifestPath ?? packageManifestPath,
		mode: input.mode ?? 'authoring',
	})
	if (input.mode === 'published') {
		parsed = dropRetiredOnceJobs(parsed)
	}
	const storedPublisherAliasKeys: Array<string> = []
	const invalidCredentialSlots =
		input.mode === 'published'
			? splitPublishedCredentials(parsed, storedPublisherAliasKeys)
			: null
	if (
		input.mode !== 'published' &&
		isPlainRecord(parsed) &&
		isPlainRecord(parsed.kody) &&
		isPlainRecord(parsed.kody.credentials)
	) {
		for (const [key, slot] of Object.entries(parsed.kody.credentials)) {
			const normalized = normalizeStoredCredentialSupplierAlias(slot)
			if (normalized !== slot) {
				storedPublisherAliasKeys.push(key)
				parsed.kody.credentials[key] = normalized
			}
		}
	}
	if (input.mode === 'published') dropInvalidPublishedMachineNeeds(parsed)
	const result = getAuthoredPackageJsonSchema().safeParse(parsed)
	if (!result.success) {
		const formatted = z.prettifyError(result.error)
		throw new Error(
			`Invalid ${input.manifestPath ?? packageManifestPath}:\n${formatted}`,
		)
	}

	const manifest = result.data
	if (!isScopedPackageName(manifest.name)) {
		throw new Error(
			`Invalid ${input.manifestPath ?? packageManifestPath}:\npackage.json name "${manifest.name}" must be a scoped package name like "@scope/${getExpectedKodyName(manifest.name) || 'name'}".`,
		)
	}
	const expectedKodyId = getExpectedKodyName(manifest.name)
	if (manifest.kody.id !== undefined && expectedKodyId !== manifest.kody.id) {
		throw new Error(
			`Invalid ${input.manifestPath ?? packageManifestPath}:\npackage.json name "${manifest.name}" must use a leaf package name that matches kody.id "${manifest.kody.id}".`,
		)
	}
	// Authoring/publish must not mint reserved short-path leaves. Snapshot load
	// (`published`) still accepts them so existing packages keep serving.
	if (
		(input.mode ?? 'authoring') === 'authoring' &&
		isPackageAppHostReservedPackageLeaf(expectedKodyId)
	) {
		throw new Error(
			`Invalid ${input.manifestPath ?? packageManifestPath}:\n${packageAppHostReservedPackageLeafMessage(expectedKodyId)}`,
		)
	}
	if ((input.mode ?? 'authoring') === 'authoring') {
		const hostLabelError = isPackageAppHostLabelReservedPackageLeaf(
			expectedKodyId,
		)
			? packageAppHostLabelReservedPackageLeafMessage(expectedKodyId)
			: (Object.keys(manifest.kody.apps ?? {})
					.map((appId) =>
						getPackageAppHostLabelLengthError({
							appId: appId === manifest.kody.appId ? null : appId,
							leaf: expectedKodyId,
							handle: getPackageNameScope(manifest.name) ?? '',
						}),
					)
					.find((error) => error !== null) ?? null)
		if (hostLabelError) {
			throw new Error(
				`Invalid ${input.manifestPath ?? packageManifestPath}:\n${hostLabelError}`,
			)
		}
	}
	// Authoring/publish only: an older snapshot with such a key still loads,
	// and consent rejects its need:<key> scope when a visitor is asked for it.
	if ((input.mode ?? 'authoring') === 'authoring') {
		for (const [name, slot] of Object.entries(
			manifest.kody.credentials ?? {},
		)) {
			if (
				slot.supplier === 'executor' &&
				!packageAppVisitorNeedKeyPattern.test(name)
			) {
				throw new Error(
					`Invalid ${input.manifestPath ?? packageManifestPath}:\nkody.credentials.${name} uses supplier: "executor", so its key becomes the consent scope need:${name} and must be lowercase letters, numbers, or hyphens (max 40), e.g. "github".`,
				)
			}
		}
	}
	manifest.kody.id = expectedKodyId
	// One object per app, so `kody.app` and `kody.apps[kody.appId]` are the same.
	if (manifest.kody.appId && manifest.kody.apps?.[manifest.kody.appId]) {
		manifest.kody.app = manifest.kody.apps[manifest.kody.appId]
	}
	const authored = manifest as AuthoredPackageJson
	if (storedPublisherAliasKeys.length > 0) {
		authored.kody.storedPublisherAliasKeys = storedPublisherAliasKeys
	}
	if (invalidCredentialSlots) {
		authored.kody.invalidCredentialSlots = invalidCredentialSlots
	}
	if (input.expectedPackageScope !== undefined) {
		assertAuthoredPackageJsonNameScope({
			manifest: authored,
			expectedPackageScope: input.expectedPackageScope,
			manifestPath: input.manifestPath,
		})
	}
	assertPackageEmittedEventTopics({
		manifest: authored,
		manifestPath: input.manifestPath,
	})
	for (const [topic, subscription] of Object.entries(
		authored.kody.subscriptions ?? {},
	)) {
		if (
			subscription.sourceOrg !== undefined &&
			packageEventTopicScope(topic) !== subscription.sourceOrg
		) {
			throw new Error(
				`Invalid ${input.manifestPath ?? packageManifestPath}: kody.subscriptions["${topic}"].sourceOrg must match the scope of a package-emitted topic, for example "acme" for "@acme/redesign.queued".`,
			)
		}
	}
	assertPackageWebhooks({
		manifest: authored,
		manifestPath: input.manifestPath,
	})

	return authored
}

const retiredKodyFieldMessages = {
	workflows:
		'kody.workflows is not a supported field; use workflows.create({ packageId, exportName }) from any runtime context.',
	services:
		'kody.services is not a supported field; long-running daemons run on an external process. Use jobs or workflows for exclusive or cancellable background work.',
	retrievers:
		'kody.retrievers was removed; package retrievers no longer run during search or context enrichment. Delete the kody.retrievers block (keep the export if other code still calls it).',
} as const

const retiredPackageAppRuntimeMessage =
	'kody.app.runtime was removed; every package app is a fetch handler and receives the mount-stripped path. There is no configured runtime mode.'

function assertNoRetiredKodyFields(input: {
	parsed: unknown
	manifestPath: string
	mode: PackageManifestParseMode
}) {
	if (
		!input.parsed ||
		typeof input.parsed !== 'object' ||
		Array.isArray(input.parsed)
	) {
		return
	}
	const kody = (input.parsed as { kody?: unknown }).kody
	if (!kody || typeof kody !== 'object' || Array.isArray(kody)) {
		return
	}
	const record = kody as Record<string, unknown>
	for (const [field, message] of Object.entries(retiredKodyFieldMessages)) {
		if (field === 'retrievers' && input.mode === 'published') continue
		if (field in record) {
			throw new Error(`Invalid ${input.manifestPath}:\n${message}`)
		}
	}
	const app = record.app
	if (
		app &&
		typeof app === 'object' &&
		!Array.isArray(app) &&
		'runtime' in app
	) {
		if (input.mode === 'published') {
			return
		}
		throw new Error(
			`Invalid ${input.manifestPath}:\n${retiredPackageAppRuntimeMessage}`,
		)
	}
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Snapshot load must not brick a package, and must not let one slot that a
 * later rule rejects take its valid siblings with it. Each slot is validated
 * on its own: valid slots stay in `kody.credentials`, and invalid ones come
 * back by name with their message so every use fails loudly. Publish
 * (`authoring`) still rejects the whole manifest.
 *
 * Publishes before `kody.credentials` existed stripped the key unvalidated,
 * so an old snapshot can carry any shape there (a string, an array, a map of
 * strings). That was never honored, so a non-empty key with no object-shaped
 * slot is dropped whole and the package stays undeclared. An empty map is a
 * valid declaration and stays. Fill placement on a slot is kept when it matches
 * the schema; an invalid placement makes that slot invalid (siblings stay).
 */
function splitPublishedCredentials(
	parsed: unknown,
	storedPublisherAliasKeys: Array<string>,
): Record<string, string> | null {
	if (!isPlainRecord(parsed) || !isPlainRecord(parsed.kody)) return null
	const kody = parsed.kody
	if (!('credentials' in kody)) return null
	const credentials = kody.credentials
	if (
		!isPlainRecord(credentials) ||
		(Object.keys(credentials).length > 0 &&
			!Object.values(credentials).some(isPlainRecord))
	) {
		delete kody.credentials
		return null
	}
	const valid: Array<[string, unknown]> = []
	const invalid: Array<[string, string]> = []
	for (const [name, storedSlot] of Object.entries(credentials)) {
		const slot = normalizeStoredCredentialSupplierAlias(storedSlot)
		const result = getPackageCredentialsSchema().safeParse(
			Object.fromEntries([[name, slot]]),
		)
		if (result.success) {
			valid.push([name, slot])
			if (slot !== storedSlot) storedPublisherAliasKeys.push(name)
			continue
		}
		invalid.push([
			name,
			result.error.issues
				.map(
					(issue) =>
						`${['kody.credentials', ...issue.path.map(String)].join('.')}: ${issue.message}`,
				)
				.join('\n'),
		])
	}
	kody.credentials = Object.fromEntries(valid)
	return invalid.length > 0 ? Object.fromEntries(invalid) : null
}

function normalizeStoredCredentialSupplierAlias(slot: unknown) {
	if (
		!isPlainRecord(slot) ||
		slot.ownerCredentialForVisitors !== true ||
		(slot.supplier !== undefined && slot.supplier !== 'publisher')
	) {
		return slot
	}
	const { ownerCredentialForVisitors: _alias, ...rest } = slot
	return { ...rest, supplier: 'publisher' }
}

export function credentialSupplierAliasPublishNotice(
	manifest: AuthoredPackageJson,
) {
	return manifest.kody.storedPublisherAliasKeys?.length
		? 'Warning: ownerCredentialForVisitors is deprecated. Use supplier: "publisher" on those credential needs instead.'
		: null
}

// Publishes before `kody.machine` existed kept the key unvalidated and never
// honored it, so a snapshot whose value is not valid loads as undeclared.
function dropInvalidPublishedMachineNeeds(parsed: unknown) {
	if (!isPlainRecord(parsed) || !isPlainRecord(parsed.kody)) return
	if (!('machine' in parsed.kody)) return
	if (!getPackageMachineNeedsSchema().safeParse(parsed.kody.machine).success) {
		delete parsed.kody.machine
	}
}

// Retired once schedules are inert at snapshot load; authoring still rejects them via packageJobScheduleSchema.
function dropRetiredOnceJobs(parsed: unknown): unknown {
	if (!isPlainRecord(parsed) || !isPlainRecord(parsed.kody)) return parsed
	const jobs = parsed.kody.jobs
	if (!isPlainRecord(jobs)) return parsed

	const retainedJobs = Object.fromEntries(
		Object.entries(jobs).filter(([, job]) => {
			return !(
				isPlainRecord(job) &&
				isPlainRecord(job.schedule) &&
				job.schedule.type === 'once'
			)
		}),
	)
	if (Object.keys(retainedJobs).length === Object.keys(jobs).length) {
		return parsed
	}

	return {
		...parsed,
		kody: {
			...parsed.kody,
			jobs: retainedJobs,
		},
	}
}

function assertPackageWebhooks(input: {
	manifest: AuthoredPackageJson
	manifestPath?: string
}) {
	for (const webhook of input.manifest.kody.webhooks ?? []) {
		try {
			resolvePackageExportPath({
				manifest: input.manifest,
				exportName: webhook.export,
			})
		} catch (error) {
			throw new Error(
				`Invalid ${input.manifestPath ?? packageManifestPath}:\nkody.webhooks "${webhook.name}" export "${webhook.export}" is invalid: ${getErrorMessage(error)}`,
			)
		}
	}
}

export function normalizePackageWorkspacePath(path: string) {
	return path.trim().replace(/^\.?\//, '')
}

export function normalizePackageExportKey(exportName: string) {
	const trimmed = exportName.trim()
	if (!trimmed) {
		throw new Error('Package export name must not be empty.')
	}
	if (trimmed === '.' || trimmed === './') {
		return '.'
	}
	return trimmed.startsWith('./') ? trimmed : `./${trimmed}`
}

function readTargetPath(
	target: PackageExportTarget,
	purpose: 'runtime' | 'types',
): string | null {
	if (typeof target === 'string') {
		return purpose === 'runtime' ? target : null
	}
	if (purpose === 'types') {
		return target.types ?? null
	}
	return target.import ?? target.default ?? null
}

export function resolvePackageExportPath(input: {
	manifest: AuthoredPackageJson
	exportName: string
	purpose?: 'runtime' | 'types'
}) {
	const purpose = input.purpose ?? 'runtime'
	const normalizedExportKey = normalizePackageExportKey(input.exportName)
	const target = input.manifest.exports[normalizedExportKey]
	if (!target) {
		throw new UserCodeError(
			`Package "${input.manifest.kody.id}" does not define export "${normalizedExportKey}".`,
		)
	}
	const resolved = readTargetPath(target, purpose)
	if (!resolved) {
		throw new UserCodeError(
			`Package "${input.manifest.kody.id}" export "${normalizedExportKey}" does not define a ${purpose} target.`,
		)
	}
	return normalizePackageWorkspacePath(resolved)
}

/**
 * Rewrite the authored `kody.app` (one definition, or a hash of app id to
 * definition) into the parsed shape: `kody.apps` (server apps by id),
 * `kody.mcpApps` (`type: "mcp"` apps by id), `kody.appId` and `kody.app` (the
 * primary server app: `default`, else the first one declared). A manifest
 * that already has the parsed shape is left alone.
 */
/**
 * One client entry builds one bundle, whichever app serves it, so apps that
 * share an entry must externalize the same specifiers.
 */
function assertSharedClientEntriesAgreeOnExternals(
	apps: Record<string, unknown>,
	manifestPath: string,
) {
	const seen = new Map<string, { appId: string; externals: string }>()
	for (const [appId, definition] of Object.entries(apps)) {
		const client = isPlainRecord(definition) ? definition.client : undefined
		const entry = isPlainRecord(client) ? client.entry : client
		if (typeof entry !== 'string') continue
		const declared =
			isPlainRecord(client) && Array.isArray(client.externals)
				? client.externals
				: []
		const externals = JSON.stringify(
			[
				...new Set(
					declared
						.filter((each): each is string => typeof each === 'string')
						.map((each) => each.trim())
						.filter(Boolean),
				),
			].sort(),
		)
		const key = normalizePackageWorkspacePath(entry)
		const first = seen.get(key)
		if (!first) seen.set(key, { appId, externals })
		else if (first.externals !== externals) {
			throw new Error(
				`Invalid ${manifestPath}:\nkody.app.${first.appId} and kody.app.${appId} share the client entry "${entry}" but declare different client.externals. Give each app its own client entry, or declare the same externals on both.`,
			)
		}
	}
}

function normalizeAuthoredPackageApps(parsed: unknown, manifestPath: string) {
	if (!isPlainRecord(parsed) || !isPlainRecord(parsed.kody)) return
	const kody = parsed.kody
	if (kody.apps !== undefined || kody.mcpApps !== undefined) {
		// Already parsed. `apps` and `mcpApps` are not authored fields, so hold
		// a hand-written one to the same rule: server apps include `default`.
		if (isPlainRecord(kody.apps)) {
			const parsedIds = Object.keys(kody.apps)
			if (
				parsedIds.length > 0 &&
				!Object.hasOwn(kody.apps, packageAppDefaultId)
			) {
				throw new Error(
					`Invalid ${manifestPath}:\nkody.apps declares ${parsedIds.map((id) => `"${id}"`).join(', ')} but no "${packageAppDefaultId}" app. Declare apps in kody.app and name one "${packageAppDefaultId}".`,
				)
			}
		}
		return
	}
	delete kody.appId
	const authored = kody.app
	if (!isPlainRecord(authored)) return
	const keys = Object.keys(authored)
	const isSingle =
		keys.length === 0 ||
		keys.some((key) => packageAppDefinitionFieldNames.has(key))
	const entries: Array<[string, unknown]> = isSingle
		? [[packageAppDefaultId, authored]]
		: Object.entries(authored)
	const apps: Record<string, unknown> = {}
	const mcpApps: Record<string, unknown> = {}
	for (const [appId, definition] of entries) {
		if (!isPlainRecord(definition)) {
			throw new Error(
				`Invalid ${manifestPath}:\nkody.app.${appId} must be an app definition object. kody.app is one app definition, or a hash of app id to app definition.`,
			)
		}
		const idError = getPackageAppIdError(appId)
		if (idError) {
			throw new Error(`Invalid ${manifestPath}:\nkody.app: ${idError}`)
		}
		if (definition.type === 'mcp') mcpApps[appId] = definition
		else apps[appId] = definition
	}
	const appIds = Object.keys(apps)
	if (appIds.length === 0) delete kody.app
	else {
		// The bare package URL and every row written before named apps belong
		// to `default`, so an address never needs the manifest to name its app.
		if (!Object.hasOwn(apps, packageAppDefaultId)) {
			throw new Error(
				`Invalid ${manifestPath}:\nkody.app declares ${appIds.map((id) => `"${id}"`).join(', ')} but no "${packageAppDefaultId}" app. Name one app "${packageAppDefaultId}": it is served at the package URL without an app name.`,
			)
		}
		assertSharedClientEntriesAgreeOnExternals(apps, manifestPath)
		kody.app = apps[packageAppDefaultId]
		kody.appId = packageAppDefaultId
		kody.apps = apps
	}
	if (Object.keys(mcpApps).length > 0) kody.mcpApps = mcpApps
}

/** Ids of the package's server apps, primary first. */
export function listPackageAppIds(manifest: Pick<AuthoredPackageJson, 'kody'>) {
	const primary = manifest.kody.appId
	const ids = Object.keys(manifest.kody.apps ?? {})
	if (ids.length === 0) return manifest.kody.app ? [packageAppDefaultId] : []
	return primary ? [primary, ...ids.filter((appId) => appId !== primary)] : ids
}

export function getPrimaryPackageAppId(
	manifest: Pick<AuthoredPackageJson, 'kody'>,
) {
	if (!manifest.kody.app) return null
	return manifest.kody.appId ?? packageAppDefaultId
}

/** The id a caller's `appId` names: omitted means the primary app. */
export function resolvePackageAppId(
	manifest: Pick<AuthoredPackageJson, 'kody'>,
	appId: string | null | undefined,
) {
	const requested = normalizePackageAppId(appId)
	const primary = getPrimaryPackageAppId(manifest)
	if (requested === null) return primary
	if (
		manifest.kody.apps
			? Object.hasOwn(manifest.kody.apps, requested)
			: requested === primary
	) {
		return requested
	}
	return null
}

/** True when `appId` (omitted: the primary app) is the app on the bare host. */
export function isPrimaryPackageApp(
	manifest: Pick<AuthoredPackageJson, 'kody'>,
	appId: string | null | undefined,
) {
	const resolved = resolvePackageAppId(manifest, appId)
	return resolved !== null && resolved === getPrimaryPackageAppId(manifest)
}

/**
 * The manifest as one app sees it: `kody.app` is that app and `kody.appId`
 * its id, so every reader of `kody.app` works per app. Shared package fields
 * (exports, jobs, subscriptions, emits, credentials) are unchanged. Null when
 * the package has no such server app.
 */
export function selectPackageApp<T extends Pick<AuthoredPackageJson, 'kody'>>(
	manifest: T,
	appId: string | null | undefined,
): T | null {
	const resolved = resolvePackageAppId(manifest, appId)
	if (resolved === null) return null
	if (resolved === getPrimaryPackageAppId(manifest)) return manifest
	const app = manifest.kody.apps?.[resolved]
	if (!app) return null
	return { ...manifest, kody: { ...manifest.kody, app, appId: resolved } }
}

/** `selectPackageApp` for each server app, primary first. */
export function listPackageAppManifests<
	T extends Pick<AuthoredPackageJson, 'kody'>,
>(manifest: T) {
	return listPackageAppIds(manifest).flatMap((appId) => {
		const selected = selectPackageApp(manifest, appId)
		return selected ? [{ appId, manifest: selected }] : []
	})
}

/**
 * Every server app of a manifest that may still be in its authored shape
 * (read with `JSON.parse`, not `parseAuthoredPackageJson`), each as a view
 * whose `kody.app` is that one app. Empty when the package has no app.
 */
export function listAuthoredPackageAppViews<
	T extends Pick<AuthoredPackageJson, 'kody'>,
>(manifest: T) {
	if (!manifest.kody?.app) return []
	const normalized = structuredClone(manifest)
	normalizeAuthoredPackageApps(normalized, 'package.json')
	return listPackageAppManifests(normalized)
}

export function listPackageMcpApps(
	manifest: Pick<AuthoredPackageJson, 'kody'>,
) {
	return Object.entries(manifest.kody.mcpApps ?? {}).map(
		([appId, definition]) => ({ appId, definition }),
	)
}

/**
 * Artifact name for an app's `app` and `app-client` bundles: null for the
 * primary app (the name every existing package already uses), else the app id.
 */
export function getPackageAppArtifactName(
	manifest: Pick<AuthoredPackageJson, 'kody'>,
) {
	const appId = manifest.kody.appId
	if (!appId || appId === packageAppDefaultId) return null
	const ids = Object.keys(manifest.kody.apps ?? {})
	const primary = Object.hasOwn(manifest.kody.apps ?? {}, packageAppDefaultId)
		? packageAppDefaultId
		: ids[0]
	return appId === primary ? null : appId
}

/** Artifact name of an MCP app's client bundle. */
export function buildPackageMcpAppArtifactName(appId: string) {
	return `mcp:${appId}`
}

export function getPackageAppEntryPath(manifest: AuthoredPackageJson) {
	const appEntry = manifest.kody.app?.entry?.trim()
	if (!appEntry) return null
	return normalizePackageWorkspacePath(appEntry)
}

export function getPackageAppClientEntryPath(manifest: AuthoredPackageJson) {
	const client = manifest.kody.app?.client
	const clientEntry = (
		typeof client === 'string' ? client : client?.entry
	)?.trim()
	if (!clientEntry) return null
	return normalizePackageWorkspacePath(clientEntry)
}

/**
 * Bare specifiers the browser bundle must leave as external `import`s for
 * the page's import map. Sorted and de-duplicated; empty for the string form
 * of `kody.app.client` or when no client is declared.
 */
export function getPackageAppClientExternals(manifest: AuthoredPackageJson) {
	const client = manifest.kody.app?.client
	if (!client || typeof client === 'string') return []
	return [
		...new Set(
			(client.externals ?? [])
				.map((specifier) => specifier.trim())
				.filter((specifier) => specifier.length > 0),
		),
	].sort((left, right) => left.localeCompare(right))
}

/**
 * Externals for the client bundle built from `entryPoint`: those of the app
 * (server or MCP) whose client is that file. An MCP app's shell has no import
 * map, so it never inherits the web app's externals. Falls back to the
 * primary app's when no app declares the entry.
 */
export function getPackageClientExternalsForEntry(
	manifest: AuthoredPackageJson,
	entryPoint: string,
) {
	const normalized = structuredClone(manifest)
	normalizeAuthoredPackageApps(normalized, 'package.json')
	const entry = normalizePackageWorkspacePath(entryPoint)
	for (const { definition } of listPackageMcpApps(normalized)) {
		const client = definition.client
		const clientEntry = typeof client === 'string' ? client : client?.entry
		if (clientEntry && normalizePackageWorkspacePath(clientEntry) === entry) {
			return []
		}
	}
	for (const view of listPackageAppManifests(normalized)) {
		if (getPackageAppClientEntryPath(view.manifest) === entry) {
			return getPackageAppClientExternals(view.manifest)
		}
	}
	return getPackageAppClientExternals(manifest)
}

/**
 * Workspace-relative static asset directory declared by `kody.app.assets`,
 * without leading `./` or trailing slashes. `null` when the app declares no
 * assets directory.
 */
export function getPackageAppAssetsDirectory(manifest: AuthoredPackageJson) {
	return getPackageAppAssetsDeclaration(manifest)?.directory ?? null
}

export function getPackageAppAssetsDeclaration(manifest: AuthoredPackageJson) {
	const assets = manifest.kody.app?.assets
	const assetsDirectory = readPackageAppAssetsDirectoryValue(assets)?.trim()
	if (!assetsDirectory) return null
	const normalized = normalizePackageWorkspacePath(assetsDirectory).replace(
		/\/+$/,
		'',
	)
	return normalized.length > 0
		? {
				directory: normalized,
				immutablePrefixes: typeof assets === 'object' ? assets.immutable : [],
			}
		: null
}

/** `kody.app.realtime.anonymous`, or null when the app has not opted in. */
export function getPackageAppAnonymousRealtimeMode(
	manifest: AuthoredPackageJson,
): PackageAppAnonymousRealtimeMode | null {
	return manifest.kody.app?.realtime?.anonymous ?? null
}

export function getPackageAppClientReadableCookieNames(
	manifest: AuthoredPackageJson,
): ReadonlyArray<string> {
	return manifest.kody.app?.cookies?.clientReadable ?? []
}

export function listPackageSubscriptions(manifest: AuthoredPackageJson) {
	return Object.entries(manifest.kody.subscriptions ?? {})
		.map(([topic, subscription]) => ({
			topic,
			handler: normalizePackageWorkspacePath(subscription.handler),
			description: subscription.description?.trim() || null,
			filters: subscription.filters ?? null,
			...(subscription.sourceOrg === undefined
				? {}
				: { sourceOrg: subscription.sourceOrg }),
		}))
		.sort((left, right) => left.topic.localeCompare(right.topic))
}

export type PackageWebhookHmacVerificationEntry = {
	type: 'hmac-sha256' | 'hmac-sha1'
	header: string
	secretName?: string
	encoding: 'hex' | 'base64'
	prefix?: string
	signedPayload?: WebhookSignedPayload
	formFields?: WebhookFormFields
	profile?: 'standard-webhooks'
}

export type PackageWebhookUrlSecretVerificationEntry = { type: 'url-secret' }

export type PackageWebhookOidcJwtVerificationEntry = {
	type: 'oidc-jwt'
	issuer: string
	jwksUrl: string
	audience: string
	sub?: string
	email?: string
}

/** The declared HMAC scheme, or null for url-secret, oidc-jwt, and undeclared webhooks. */
export function webhookHmacVerification(
	verification: PackageWebhookManifestEntry['verification'] | undefined,
): PackageWebhookHmacVerificationEntry | null {
	if (
		!verification ||
		verification.type === 'url-secret' ||
		verification.type === 'oidc-jwt'
	) {
		return null
	}
	return verification
}

/** The declared OIDC JWT scheme, or null for every other webhook. */
export function webhookOidcJwtVerification(
	verification: PackageWebhookManifestEntry['verification'] | undefined,
): PackageWebhookOidcJwtVerificationEntry | null {
	return verification?.type === 'oidc-jwt' ? verification : null
}

export type PackageWebhookManifestEntry = {
	name: string
	exportName: string
	description: string | null
	responseMode: 'ack' | 'sync'
	inputMode: 'request' | 'params'
	rateLimitPerMinute: number
	verification:
		| PackageWebhookHmacVerificationEntry
		| PackageWebhookUrlSecretVerificationEntry
		| PackageWebhookOidcJwtVerificationEntry
		| null
	replay: {
		timestampHeader?: string
		timestampFormat?:
			| 'unix-seconds'
			| 'unix-millis'
			| 'iso-8601'
			| 'stripe-signature'
		toleranceSeconds?: number
		deliveryIdHeader?: string
	} | null
	challenge: PackageWebhookChallenge | null
}

export function listPackageWebhooks(
	manifest: AuthoredPackageJson,
): Array<PackageWebhookManifestEntry> {
	return (manifest.kody.webhooks ?? [])
		.map((webhook) => ({
			name: webhook.name,
			exportName: normalizePackageExportKey(webhook.export),
			description: webhook.description?.trim() || null,
			responseMode: webhook.responseMode ?? 'ack',
			inputMode: webhook.inputMode ?? 'request',
			rateLimitPerMinute:
				webhook.rateLimitPerMinute ?? webhookDefaultRateLimitPerMinute,
			verification: !webhook.verification
				? null
				: webhook.verification.type === 'url-secret'
					? { type: 'url-secret' as const }
					: webhook.verification.type === 'oidc-jwt'
						? {
								type: 'oidc-jwt' as const,
								issuer: webhook.verification.issuer,
								jwksUrl: webhook.verification.jwksUrl,
								audience: webhook.verification.audience,
								...(webhook.verification.sub !== undefined
									? { sub: webhook.verification.sub }
									: {}),
								...(webhook.verification.email !== undefined
									? { email: webhook.verification.email }
									: {}),
							}
						: {
								type: webhook.verification.type,
								header: webhook.verification.header,
								...(webhook.verification.secretName !== undefined
									? { secretName: webhook.verification.secretName }
									: {}),
								encoding: webhook.verification.encoding,
								...(webhook.verification.prefix !== undefined
									? { prefix: webhook.verification.prefix }
									: {}),
								...(webhook.verification.signedPayload !== undefined
									? { signedPayload: webhook.verification.signedPayload }
									: {}),
								...(webhook.verification.formFields !== undefined
									? { formFields: webhook.verification.formFields }
									: {}),
								...(webhook.verification.profile
									? { profile: webhook.verification.profile }
									: {}),
							},
			replay: webhook.replay
				? {
						...(webhook.replay.timestampHeader !== undefined
							? { timestampHeader: webhook.replay.timestampHeader }
							: {}),
						...(webhook.replay.timestampFormat !== undefined
							? { timestampFormat: webhook.replay.timestampFormat }
							: {}),
						...(webhook.replay.toleranceSeconds !== undefined
							? { toleranceSeconds: webhook.replay.toleranceSeconds }
							: {}),
						...(webhook.replay.deliveryIdHeader !== undefined
							? { deliveryIdHeader: webhook.replay.deliveryIdHeader }
							: {}),
					}
				: null,
			challenge: webhook.challenge ?? null,
		}))
		.sort((left, right) => left.name.localeCompare(right.name))
}

export function listPackageEmittedEvents(manifest: AuthoredPackageJson) {
	return Object.entries(manifest.kody.emits ?? {})
		.map(([topic, emittedEvent]) => ({
			topic,
			description: emittedEvent.description.trim(),
			payloadSchema: emittedEvent.payloadSchema ?? null,
			...(emittedEvent.mcp === true ? { mcp: true as const } : {}),
		}))
		.sort((left, right) => left.topic.localeCompare(right.topic))
}

export function getPackageTags(manifest: AuthoredPackageJson) {
	return [...(manifest.kody.tags ?? [])]
}

export type PackageExportFunctionProjection = {
	name: string
	description: string | null
	typeDefinition: string | null
	referencedTypes: Array<PackageReferencedTypeProjection>
}

export type PackageReferencedTypeProjection = {
	name: string
	kind: 'type' | 'interface' | 'enum' | 'const'
	definition: string
}

export type PackageExportProjection = {
	subpath: string
	runtimeTarget: string | null
	typesPath: string | null
	description: string | null
	typeDefinition: string | null
	functions: Array<PackageExportFunctionProjection>
	referencedTypes: Array<PackageReferencedTypeProjection>
}

export type PackageSearchProjection = {
	name: string
	kodyId: string
	description: string
	tags: Array<string>
	searchText: string | null
	hasApp: boolean
	isPrivate: boolean
	appEntry: string | null
	exports: Array<PackageExportProjection>
	jobs: Array<{
		name: string
		entry: string
		schedule: string
		enabled: boolean
	}>
	subscriptions: Array<{
		topic: string
		handler: string
		description: string | null
		filters: Record<string, unknown> | null
		sourceOrg?: string
	}>
	emits?: Array<{
		topic: string
		description: string
		payloadSchema?: Record<string, unknown> | null
		mcp?: true
	}>
	webhooks: Array<PackageWebhookManifestEntry>
}

type LocalTypeDeclaration = PackageReferencedTypeProjection & {
	node: ModuleAstNode
}

const maxReferencedTypesPerExport = 8
const maxReferencedTypeCharsPerExport = 12_000
const maxReferencedTypeDepth = 2
/** Queue keys for values reached through `typeof Name` (types and values are separate namespaces). */
const typeofReferencePrefix = 'typeof:'
const builtinTypeNames = new Set([
	'AbortController',
	'AbortSignal',
	'Array',
	'ArrayBuffer',
	'Awaited',
	'Blob',
	'Boolean',
	'CallableFunction',
	'Capitalize',
	'ConstructorParameters',
	'Date',
	'Error',
	'Event',
	'EventTarget',
	'Exclude',
	'Extract',
	'File',
	'FormData',
	'Function',
	'Headers',
	'InstanceType',
	'Intl',
	'JSON',
	'Lowercase',
	'Map',
	'Math',
	'NonNullable',
	'Number',
	'Object',
	'Omit',
	'OmitThisParameter',
	'Parameters',
	'Partial',
	'Pick',
	'Promise',
	'Readonly',
	'ReadonlyArray',
	'Record',
	'RegExp',
	'Request',
	'Required',
	'Response',
	'ReturnType',
	'Set',
	'String',
	'ThisParameterType',
	'ThisType',
	'TransformStream',
	'URL',
	'URLSearchParams',
	'Uncapitalize',
	'Uppercase',
	'WeakMap',
	'WeakSet',
	'WritableStream',
	'any',
	'bigint',
	'boolean',
	'false',
	'never',
	'null',
	'number',
	'object',
	'string',
	'symbol',
	'true',
	'undefined',
	'unknown',
	'void',
])

function getNodeStart(node: unknown) {
	if (!node || typeof node !== 'object') return null
	const start = (node as { start?: unknown }).start
	return typeof start === 'number' ? start : null
}

function getNodeEnd(node: unknown) {
	if (!node || typeof node !== 'object') return null
	const end = (node as { end?: unknown }).end
	return typeof end === 'number' ? end : null
}

function getNodeType(node: unknown) {
	if (!node || typeof node !== 'object') return null
	const type = (node as { type?: unknown }).type
	return typeof type === 'string' ? type : null
}

function getProgramBody(program: unknown): Array<ModuleAstNode> {
	const root = program as {
		program?: { body?: unknown }
		body?: unknown
	}
	const body = root.program?.body ?? root.body
	return Array.isArray(body) ? (body as Array<ModuleAstNode>) : []
}

function normalizeJsDocComment(comment: string) {
	const trimmed = comment.trim()
	if (!trimmed.startsWith('/**')) return null
	return trimmed
		.replace(/^\/\*\*/, '')
		.replace(/\*\/$/, '')
		.split('\n')
		.map((line) => line.replace(/^\s*\*\s?/, '').trimEnd())
		.join('\n')
		.trim()
}

function readLeadingJsDoc(source: string, start: number) {
	const prefix = source.slice(0, start)
	const match = prefix.match(/\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*$/)
	if (!match) return null
	return normalizeJsDocComment(match[0] ?? '')
}

function readIdentifierName(node: unknown) {
	const name = (node as { name?: unknown }).name
	return typeof name === 'string' && name.trim() ? name : null
}

function getTypeDeclarationKind(
	node: ModuleAstNode | undefined,
): PackageReferencedTypeProjection['kind'] | null {
	if (!node) return null
	if (node.type === 'TSTypeAliasDeclaration') return 'type'
	if (node.type === 'TSInterfaceDeclaration') return 'interface'
	if (node.type === 'TSEnumDeclaration') return 'enum'
	return null
}

function collectLocalTypeDeclarations(
	source: string,
	body: Array<ModuleAstNode>,
) {
	const declarations = new Map<string, LocalTypeDeclaration>()
	for (const statement of body) {
		const declaration =
			statement.type === 'ExportNamedDeclaration'
				? ((statement as { declaration?: unknown }).declaration as
						| ModuleAstNode
						| undefined)
				: statement
		const kind = getTypeDeclarationKind(declaration)
		if (!kind || !declaration) continue
		const name = readIdentifierName((declaration as { id?: unknown }).id)
		if (!name || builtinTypeNames.has(name) || declarations.has(name)) continue
		const definitionNode =
			statement.type === 'ExportNamedDeclaration' ? statement : declaration
		const start = getNodeStart(definitionNode)
		const end = getNodeEnd(definitionNode)
		if (start == null || end == null) continue
		const definition = source
			.slice(start, end)
			.trim()
			.replace(/\s*;\s*$/, '')
		if (!definition) continue
		declarations.set(name, {
			name,
			kind,
			definition,
			node: declaration,
		})
	}
	return declarations
}

function readTypeReferenceName(node: unknown): string | null {
	if (!node || typeof node !== 'object') return null
	const type = getNodeType(node)
	if (type === 'TSQualifiedName') {
		return readTypeReferenceName((node as { left?: unknown }).left)
	}
	if (type !== 'Identifier') return null
	return readIdentifierName(node)
}

function pushUniqueTypeName(names: Array<string>, name: string | null) {
	if (!name || builtinTypeNames.has(name) || names.includes(name)) return
	names.push(name)
}

function collectTypeReferenceNamesFromNodes(nodes: Array<unknown>) {
	const names: Array<string> = []
	const seen = new Set<object>()
	function visit(node: unknown) {
		if (!node || typeof node !== 'object') return
		if (seen.has(node)) return
		seen.add(node)
		const type = getNodeType(node)
		if (type === 'TSTypeReference') {
			pushUniqueTypeName(
				names,
				readTypeReferenceName((node as { typeName?: unknown }).typeName),
			)
		}
		if (type === 'TSExpressionWithTypeArguments') {
			pushUniqueTypeName(
				names,
				readTypeReferenceName((node as { expression?: unknown }).expression),
			)
		}
		if (type === 'TSTypeQuery') {
			const valueName = readTypeReferenceName(
				(node as { exprName?: unknown }).exprName,
			)
			if (valueName) {
				pushUniqueTypeName(names, `${typeofReferencePrefix}${valueName}`)
			}
		}
		for (const [key, value] of Object.entries(node)) {
			if (
				key === 'loc' ||
				key === 'start' ||
				key === 'end' ||
				key === 'leadingComments' ||
				key === 'trailingComments' ||
				key === 'innerComments' ||
				key === 'extra'
			) {
				continue
			}
			if (Array.isArray(value)) {
				for (const item of value) visit(item)
				continue
			}
			visit(value)
		}
	}
	for (const node of nodes) visit(node)
	return names
}

function getParamTypeAnnotationNodes(param: unknown): Array<unknown> {
	if (!param || typeof param !== 'object') return []
	const nodes: Array<unknown> = []
	const typeAnnotation = (param as { typeAnnotation?: unknown }).typeAnnotation
	if (typeAnnotation) nodes.push(typeAnnotation)
	const type = getNodeType(param)
	if (type === 'AssignmentPattern') {
		nodes.push(
			...getParamTypeAnnotationNodes((param as { left?: unknown }).left),
		)
	}
	if (type === 'RestElement') {
		nodes.push(
			...getParamTypeAnnotationNodes(
				(param as { argument?: unknown }).argument,
			),
		)
	}
	return nodes
}

function getFunctionReferenceNodes(
	node: unknown,
	options: { includeTypeParameters?: boolean } = {},
) {
	const functionNode = node as {
		params?: unknown
		returnType?: unknown
		typeParameters?: unknown
	}
	const params = Array.isArray(functionNode.params) ? functionNode.params : []
	return [
		...((options.includeTypeParameters ?? true)
			? [functionNode.typeParameters]
			: []),
		...params.flatMap(getParamTypeAnnotationNodes),
		functionNode.returnType,
	]
}

function getVariableFunctionReferenceNodes(declarator: ModuleAstNode) {
	const id = (declarator as { id?: unknown }).id
	const typeAnnotation = (id as { typeAnnotation?: unknown } | undefined)
		?.typeAnnotation
	if (typeAnnotation) return [typeAnnotation]
	const init = (declarator as { init?: unknown }).init
	if (
		getNodeType(init) !== 'ArrowFunctionExpression' &&
		getNodeType(init) !== 'FunctionExpression'
	) {
		return []
	}
	return getFunctionReferenceNodes(init, { includeTypeParameters: false })
}

function collectReferencedTypes(input: {
	typeNames: Array<string>
	localTypes: Map<string, LocalTypeDeclaration>
	localValues: Map<string, LocalValueDeclaration>
	resolveValue: ResolveLocalValue
	mergeImportedTypes: (typeNames: Array<string>) => void
}) {
	const referencedTypes: Array<PackageReferencedTypeProjection> = []
	const seen = new Set<string>()
	const queued = new Set<string>()
	const queue: Array<{ name: string; depth: number }> = []
	let totalChars = 0
	function lookup(name: string) {
		return name.startsWith(typeofReferencePrefix)
			? input.localValues.get(name.slice(typeofReferencePrefix.length))
			: input.localTypes.get(name)
	}
	function enqueue(name: string, depth: number) {
		if (builtinTypeNames.has(name) || queued.has(name) || seen.has(name)) {
			return
		}
		if (!lookup(name)) input.mergeImportedTypes([name])
		if (!lookup(name)) return
		queued.add(name)
		queue.push({ name, depth })
	}
	function project(name: string): {
		type: PackageReferencedTypeProjection
		nestedNames: Array<string>
	} | null {
		if (name.startsWith(typeofReferencePrefix)) {
			const declaration = input.localValues.get(
				name.slice(typeofReferencePrefix.length),
			)
			if (!declaration) return null
			const described = describeReferencedValue({
				declaration,
				resolveValue: input.resolveValue,
			})
			return {
				type: {
					name: declaration.name,
					kind: 'const',
					definition: described.definition,
				},
				nestedNames: described.resolved
					? []
					: [
							...collectTypeReferenceNamesFromNodes([declaration.declarator]),
							...collectValueReferenceNames(
								declaration.init,
								input.localValues,
							).map((valueName) => `${typeofReferencePrefix}${valueName}`),
						],
			}
		}
		const declaration = input.localTypes.get(name)
		if (!declaration) return null
		return {
			type: {
				name: declaration.name,
				kind: declaration.kind,
				definition: declaration.definition,
			},
			nestedNames: collectTypeReferenceNamesFromNodes([declaration.node]),
		}
	}
	for (const name of input.typeNames) enqueue(name, 0)
	while (
		queue.length > 0 &&
		referencedTypes.length < maxReferencedTypesPerExport
	) {
		const next = queue.shift()
		if (!next || seen.has(next.name)) continue
		const projected = project(next.name)
		if (!projected) continue
		const nextChars = totalChars + projected.type.definition.length
		if (nextChars > maxReferencedTypeCharsPerExport) {
			if (maxReferencedTypeCharsPerExport - totalChars <= 0) break
			continue
		}
		seen.add(next.name)
		totalChars = nextChars
		referencedTypes.push(projected.type)
		if (next.depth >= maxReferencedTypeDepth) continue
		for (const nestedName of projected.nestedNames) {
			enqueue(nestedName, next.depth + 1)
		}
	}
	return referencedTypes
}

function referencedTypeKey(type: PackageReferencedTypeProjection) {
	return type.kind === 'const'
		? `${typeofReferencePrefix}${type.name}`
		: type.name
}

function mergeReferencedTypes(
	typeGroups: Array<Array<PackageReferencedTypeProjection>>,
) {
	const referencedTypes: Array<PackageReferencedTypeProjection> = []
	const seen = new Set<string>()
	let totalChars = 0
	for (const type of typeGroups.flat()) {
		if (seen.has(referencedTypeKey(type))) continue
		const nextChars = totalChars + type.definition.length
		if (nextChars > maxReferencedTypeCharsPerExport) {
			if (maxReferencedTypeCharsPerExport - totalChars <= 0) break
			continue
		}
		seen.add(referencedTypeKey(type))
		totalChars = nextChars
		referencedTypes.push(type)
		if (referencedTypes.length >= maxReferencedTypesPerExport) break
	}
	return referencedTypes
}

function getFunctionSignature(input: {
	source: string
	node: ModuleAstNode
	exportKeyword: string
}) {
	const start = getNodeStart(input.node)
	if (start == null) return null
	const bodyStart = getNodeStart((input.node as { body?: unknown }).body)
	const end = bodyStart ?? getNodeEnd(input.node)
	if (end == null) return null
	const signature = input.source
		.slice(start, end)
		.trim()
		.replace(/\s*\{$/, '')
		.replace(/\s*;\s*$/, '')
	return `${input.exportKeyword} ${signature}`.replace(/\s+/g, ' ').trim()
}

function formatParameterList(source: string, params: unknown) {
	if (!Array.isArray(params)) return ''
	return params
		.map((param) => {
			const start = getNodeStart(param)
			const end = getNodeEnd(param)
			return start == null || end == null
				? null
				: source.slice(start, end).trim()
		})
		.filter((param): param is string => param != null && param.length > 0)
		.join(', ')
}

function getReturnType(source: string, node: unknown) {
	const returnType = (node as { returnType?: unknown }).returnType
	const start = getNodeStart(returnType)
	const end = getNodeEnd(returnType)
	if (start == null || end == null) return 'unknown'
	return source.slice(start, end).replace(/^:\s*/, '').trim()
}

function getVariableFunctionSignature(input: {
	source: string
	declarator: ModuleAstNode
	exportKind: 'export' | 'export declare' | 'export default'
}) {
	const id = (input.declarator as { id?: unknown }).id
	const name = readIdentifierName(id)
	if (!name) return null
	const typeAnnotation = (id as { typeAnnotation?: unknown }).typeAnnotation
	const typeStart = getNodeStart(typeAnnotation)
	const typeEnd = getNodeEnd(typeAnnotation)
	if (typeStart != null && typeEnd != null) {
		return input.exportKind === 'export default'
			? `${input.exportKind} ${name}${input.source.slice(typeStart, typeEnd)}`
			: `${input.exportKind} const ${name}${input.source.slice(typeStart, typeEnd)}`
	}
	const init = (input.declarator as { init?: unknown }).init as
		| ModuleAstNode
		| undefined
	if (
		getNodeType(init) !== 'ArrowFunctionExpression' &&
		getNodeType(init) !== 'FunctionExpression'
	) {
		return null
	}
	const asyncPrefix =
		(init as { async?: unknown }).async === true ? 'async ' : ''
	const params = formatParameterList(
		input.source,
		(init as { params?: unknown }).params,
	)
	const returnType = getReturnType(input.source, init)
	return `${input.exportKind} ${asyncPrefix}function ${name}(${params}): ${returnType}`
}

function isFunctionDeclarator(declarator: ModuleAstNode) {
	const id = (declarator as { id?: unknown }).id
	if (!readIdentifierName(id)) return false
	const typeAnnotation = (id as { typeAnnotation?: unknown }).typeAnnotation
	const declaredType = (
		typeAnnotation as { typeAnnotation?: unknown } | undefined
	)?.typeAnnotation
	if (getNodeType(declaredType) === 'TSFunctionType') return true
	const init = (declarator as { init?: unknown }).init
	return (
		getNodeType(init) === 'ArrowFunctionExpression' ||
		getNodeType(init) === 'FunctionExpression'
	)
}

function isFunctionDeclaration(node: unknown): node is ModuleAstNode {
	const type = getNodeType(node)
	return type === 'FunctionDeclaration' || type === 'TSDeclareFunction'
}

function getVariableDeclarationExportKind(
	declaration: ModuleAstNode,
): 'export' | 'export declare' {
	return (declaration as { declare?: unknown }).declare === true
		? 'export declare'
		: 'export'
}

type LocalFunctionBinding = {
	kind: 'function' | 'variable'
	node: ModuleAstNode
	jsDocStart: number | null
}

type ImportedTypeSpecifier = {
	localName: string
	importedName: string
	moduleSpecifier: string
}

function dirnamePackagePath(filePath: string) {
	const normalized = normalizePackageWorkspacePath(filePath)
	const separator = normalized.lastIndexOf('/')
	return separator === -1 ? '' : normalized.slice(0, separator)
}

function normalizeRelativePackagePath(path: string) {
	const parts: Array<string> = []
	for (const segment of path.replace(/\\/g, '/').split('/')) {
		if (!segment || segment === '.') continue
		if (segment === '..') {
			parts.pop()
			continue
		}
		parts.push(segment)
	}
	return parts.join('/')
}

function resolveSamePackageTypeImportPath(input: {
	files: Record<string, string>
	fromPath: string
	specifier: string
}) {
	if (!input.specifier.startsWith('./') && !input.specifier.startsWith('../')) {
		return null
	}
	const fromDir = dirnamePackagePath(input.fromPath)
	const resolved = normalizeRelativePackagePath(
		fromDir ? `${fromDir}/${input.specifier}` : input.specifier,
	)
	const candidates = [resolved]
	if (!resolved.endsWith('.ts')) {
		candidates.push(`${resolved}.ts`)
	}
	return candidates.find((candidate) => input.files[candidate] != null) ?? null
}

function hasNamedExportedFunction(body: Array<ModuleAstNode>, name: string) {
	for (const statement of body) {
		if (getNodeType(statement) !== 'ExportNamedDeclaration') continue
		const declaration = (statement as { declaration?: unknown }).declaration as
			| ModuleAstNode
			| undefined
		if (isFunctionDeclaration(declaration)) {
			if (readIdentifierName((declaration as { id?: unknown }).id) === name) {
				return true
			}
			continue
		}
		if (!declaration || getNodeType(declaration) !== 'VariableDeclaration') {
			continue
		}
		const declarations = (declaration as { declarations?: unknown })
			.declarations
		if (!Array.isArray(declarations)) continue
		for (const declarator of (declarations as Array<ModuleAstNode>).filter(
			isFunctionDeclarator,
		)) {
			if (readIdentifierName((declarator as { id?: unknown }).id) === name) {
				return true
			}
		}
	}
	return false
}

function collectImportedBindingNames(body: Array<ModuleAstNode>) {
	const names = new Set<string>()
	for (const statement of body) {
		if (statement.type !== 'ImportDeclaration') continue
		const specifiers = (statement as { specifiers?: unknown }).specifiers
		if (!Array.isArray(specifiers)) continue
		for (const specifier of specifiers) {
			const localName = readIdentifierName(
				(specifier as { local?: unknown }).local,
			)
			if (localName) names.add(localName)
		}
	}
	return names
}

function collectLocalFunctionBindings(body: Array<ModuleAstNode>) {
	const bindings = new Map<string, LocalFunctionBinding>()
	function addFunctionDeclaration(
		declaration: ModuleAstNode,
		jsDocStart: number | null,
	) {
		const name = readIdentifierName((declaration as { id?: unknown }).id)
		if (!name || bindings.has(name)) return
		bindings.set(name, {
			kind: 'function',
			node: declaration,
			jsDocStart,
		})
	}
	function addVariableDeclaration(
		declaration: ModuleAstNode,
		jsDocStart: number | null,
	) {
		const declarations = (declaration as { declarations?: unknown })
			.declarations
		if (!Array.isArray(declarations)) return
		for (const declarator of (declarations as Array<ModuleAstNode>).filter(
			isFunctionDeclarator,
		)) {
			const name = readIdentifierName((declarator as { id?: unknown }).id)
			if (!name || bindings.has(name)) continue
			bindings.set(name, {
				kind: 'variable',
				node: declarator,
				jsDocStart,
			})
		}
	}
	for (const statement of body) {
		if (
			getNodeType(statement) === 'FunctionDeclaration' ||
			getNodeType(statement) === 'TSDeclareFunction'
		) {
			addFunctionDeclaration(statement, getNodeStart(statement))
			continue
		}
		if (getNodeType(statement) === 'VariableDeclaration') {
			addVariableDeclaration(statement, getNodeStart(statement))
			continue
		}
		if (getNodeType(statement) !== 'ExportNamedDeclaration') continue
		const declaration = (statement as { declaration?: unknown }).declaration as
			| ModuleAstNode
			| undefined
		if (isFunctionDeclaration(declaration)) {
			addFunctionDeclaration(
				declaration,
				getNodeStart(declaration) ?? getNodeStart(statement),
			)
			continue
		}
		if (declaration && getNodeType(declaration) === 'VariableDeclaration') {
			addVariableDeclaration(
				declaration,
				getNodeStart(declaration) ?? getNodeStart(statement),
			)
		}
	}
	return bindings
}

function readImportSourceSpecifier(node: ModuleAstNode) {
	const value = (node as { source?: { value?: unknown } }).source?.value
	return typeof value === 'string' && value.trim() ? value : null
}

function collectImportedTypeSpecifiers(body: Array<ModuleAstNode>) {
	const specifiers: Array<ImportedTypeSpecifier> = []
	for (const statement of body) {
		if (statement.type !== 'ImportDeclaration') continue
		const moduleSpecifier = readImportSourceSpecifier(statement)
		if (
			!moduleSpecifier ||
			(!moduleSpecifier.startsWith('./') && !moduleSpecifier.startsWith('../'))
		) {
			continue
		}
		const rawSpecifiers = (statement as { specifiers?: unknown }).specifiers
		if (!Array.isArray(rawSpecifiers)) continue
		for (const specifier of rawSpecifiers) {
			if (getNodeType(specifier) !== 'ImportSpecifier') continue
			const localName = readIdentifierName(
				(specifier as { local?: unknown }).local,
			)
			if (!localName) continue
			const importedName =
				readIdentifierName((specifier as { imported?: unknown }).imported) ??
				localName
			specifiers.push({
				localName,
				importedName,
				moduleSpecifier,
			})
		}
	}
	return specifiers
}

function remapAliasedImport<Declaration extends { name: string }>(input: {
	declarations: Map<string, Declaration>
	specifier: ImportedTypeSpecifier
}) {
	if (input.specifier.importedName === input.specifier.localName) return
	if (input.declarations.has(input.specifier.localName)) return
	const declaration = input.declarations.get(input.specifier.importedName)
	if (!declaration) return
	input.declarations.set(input.specifier.localName, {
		...declaration,
		name: input.specifier.localName,
	})
}

/** Named `export { a as b } from './x'` re-exports, read like imports of `a` bound to `b`. */
function collectReExportSpecifiers(body: Array<ModuleAstNode>) {
	const specifiers: Array<ImportedTypeSpecifier> = []
	for (const statement of body) {
		if (statement.type !== 'ExportNamedDeclaration') continue
		const moduleSpecifier = readImportSourceSpecifier(statement)
		if (
			!moduleSpecifier ||
			(!moduleSpecifier.startsWith('./') && !moduleSpecifier.startsWith('../'))
		) {
			continue
		}
		const rawSpecifiers = (statement as { specifiers?: unknown }).specifiers
		if (!Array.isArray(rawSpecifiers)) continue
		for (const specifier of rawSpecifiers) {
			if (getNodeType(specifier) !== 'ExportSpecifier') continue
			const importedName = readIdentifierName(
				(specifier as { local?: unknown }).local,
			)
			if (!importedName) continue
			specifiers.push({
				localName:
					readIdentifierName((specifier as { exported?: unknown }).exported) ??
					importedName,
				importedName,
				moduleSpecifier,
			})
		}
	}
	return specifiers
}

const maxValueImportHops = 4

/**
 * Resolves a const by name in the scope of a package module, following
 * relative imports and named re-exports across package files (bounded hops).
 */
function createLocalValueResolver(input: {
	parser: ModuleSourceParser
	sourcePath: string | null
	files?: Record<string, string>
	body: Array<ModuleAstNode>
	localValues: Map<string, LocalValueDeclaration>
}): ResolveLocalValue {
	type ModuleValueScope = {
		values: Map<string, LocalValueDeclaration>
		imports: Array<ImportedTypeSpecifier>
	}
	const entryScope: ModuleValueScope = {
		values: input.localValues,
		imports: [
			...collectImportedTypeSpecifiers(input.body),
			...collectReExportSpecifiers(input.body),
		],
	}
	const scopes = new Map<string, ModuleValueScope | null>()
	if (input.sourcePath) scopes.set(input.sourcePath, entryScope)
	function getScope(path: string | null) {
		if (path == null) return entryScope
		if (scopes.has(path)) return scopes.get(path) ?? null
		const source = input.files?.[path]
		let scope: ModuleValueScope | null = null
		if (source != null) {
			try {
				const body = getProgramBody(input.parser.parseModuleSource(source))
				scope = {
					values: collectLocalValueDeclarations(source, body, path),
					imports: [
						...collectImportedTypeSpecifiers(body),
						...collectReExportSpecifiers(body),
					],
				}
			} catch {
				scope = null
			}
		}
		scopes.set(path, scope)
		return scope
	}
	return (fromPath, name) => {
		let path = fromPath ?? input.sourcePath
		let lookupName = name
		for (let hop = 0; hop <= maxValueImportHops; hop += 1) {
			const scope = getScope(path)
			if (!scope) return undefined
			const found = scope.values.get(lookupName)
			if (found) return found
			const specifier = scope.imports.find(
				(candidate) => candidate.localName === lookupName,
			)
			if (!specifier || !path || !input.files) return undefined
			const nextPath = resolveSamePackageTypeImportPath({
				files: input.files,
				fromPath: path,
				specifier: specifier.moduleSpecifier,
			})
			if (!nextPath) return undefined
			path = nextPath
			lookupName = specifier.importedName
		}
		return undefined
	}
}

function createImportedTypeMerger(input: {
	parser: ModuleSourceParser
	sourcePath: string | null
	files?: Record<string, string>
	body: Array<ModuleAstNode>
	localTypes: Map<string, LocalTypeDeclaration>
	localValues: Map<string, LocalValueDeclaration>
}) {
	const importedSpecifiers = collectImportedTypeSpecifiers(input.body)
	const resolvedModules = new Set<string>()
	return (typeNames: Array<string>) => {
		if (!input.sourcePath || !input.files || typeNames.length === 0) return
		const localNames = typeNames.map((name) =>
			name.startsWith(typeofReferencePrefix)
				? name.slice(typeofReferencePrefix.length)
				: name,
		)
		for (const specifier of importedSpecifiers) {
			if (!localNames.includes(specifier.localName)) continue
			if (!resolvedModules.has(specifier.moduleSpecifier)) {
				const resolvedPath = resolveSamePackageTypeImportPath({
					files: input.files,
					fromPath: input.sourcePath,
					specifier: specifier.moduleSpecifier,
				})
				if (!resolvedPath) continue
				const importedSource = input.files[resolvedPath]
				if (importedSource == null) continue
				let importedBody: Array<ModuleAstNode>
				try {
					importedBody = getProgramBody(
						input.parser.parseModuleSource(importedSource),
					)
				} catch {
					continue
				}
				resolvedModules.add(specifier.moduleSpecifier)
				for (const [name, declaration] of collectLocalTypeDeclarations(
					importedSource,
					importedBody,
				)) {
					if (!input.localTypes.has(name)) {
						input.localTypes.set(name, declaration)
					}
				}
				for (const [name, declaration] of collectLocalValueDeclarations(
					importedSource,
					importedBody,
					resolvedPath,
				)) {
					if (!input.localValues.has(name)) {
						input.localValues.set(name, declaration)
					}
				}
			}
			remapAliasedImport({ declarations: input.localTypes, specifier })
			remapAliasedImport({ declarations: input.localValues, specifier })
		}
	}
}

function projectDefaultExportIdentifier(input: {
	source: string
	statement: ModuleAstNode
	declaration: ModuleAstNode
	localFunctions: Map<string, LocalFunctionBinding>
	importedBindings: Set<string>
	referencedTypesFor: (
		typeNames: Array<string>,
	) => Array<PackageReferencedTypeProjection>
}): PackageExportFunctionProjection | null {
	const name = readIdentifierName(input.declaration)
	if (!name || input.importedBindings.has(name)) return null
	const binding = input.localFunctions.get(name)
	if (!binding) return null
	const typeDefinition =
		binding.kind === 'function'
			? getFunctionSignature({
					source: input.source,
					node: binding.node,
					exportKeyword: 'export default',
				})
			: getVariableFunctionSignature({
					source: input.source,
					declarator: binding.node,
					exportKind: 'export default',
				})
	const typeNames = typeDefinition
		? collectTypeReferenceNamesFromNodes(
				binding.kind === 'function'
					? getFunctionReferenceNodes(binding.node)
					: getVariableFunctionReferenceNodes(binding.node),
			)
		: []
	const bindingJsDoc =
		binding.jsDocStart == null
			? null
			: readLeadingJsDoc(input.source, binding.jsDocStart)
	const exportStart = getNodeStart(input.statement)
	const exportJsDoc =
		exportStart == null ? null : readLeadingJsDoc(input.source, exportStart)
	return {
		name: 'default',
		description: bindingJsDoc ?? exportJsDoc,
		typeDefinition,
		referencedTypes: typeDefinition ? input.referencedTypesFor(typeNames) : [],
	}
}

function collectExportedFunctionsFromSource(input: {
	parser: ModuleSourceParser
	source: string
	files: Record<string, string>
	sourcePath: string | null
}) {
	const { source } = input
	let body: Array<ModuleAstNode>
	try {
		body = getProgramBody(input.parser.parseModuleSource(source))
	} catch {
		return []
	}
	const localTypes = collectLocalTypeDeclarations(source, body)
	const localValues = collectLocalValueDeclarations(
		source,
		body,
		input.sourcePath ?? null,
	)
	const localFunctions = collectLocalFunctionBindings(body)
	const importedBindings = collectImportedBindingNames(body)
	const mergeImportedTypes = createImportedTypeMerger({
		parser: input.parser,
		sourcePath: input.sourcePath ?? null,
		files: input.files,
		body,
		localTypes,
		localValues,
	})
	const resolveValue = createLocalValueResolver({
		parser: input.parser,
		sourcePath: input.sourcePath ?? null,
		files: input.files,
		body,
		localValues,
	})
	function referencedTypesFor(typeNames: Array<string>) {
		mergeImportedTypes(typeNames)
		return collectReferencedTypes({
			typeNames,
			localTypes,
			localValues,
			resolveValue,
			mergeImportedTypes,
		})
	}
	const functions: Array<PackageExportFunctionProjection> = []
	for (const statement of body) {
		if (statement.type === 'ExportDefaultDeclaration') {
			const declaration = (statement as { declaration?: unknown })
				.declaration as ModuleAstNode | undefined
			if (isFunctionDeclaration(declaration)) {
				const declarationStart = getNodeStart(declaration)
				const typeDefinition = getFunctionSignature({
					source,
					node: declaration,
					exportKeyword: 'export default',
				})
				functions.push({
					name: 'default',
					description:
						(declarationStart == null
							? null
							: readLeadingJsDoc(source, declarationStart)) ??
						(getNodeStart(statement) == null
							? null
							: readLeadingJsDoc(source, getNodeStart(statement) ?? 0)),
					typeDefinition,
					referencedTypes: typeDefinition
						? referencedTypesFor(
								collectTypeReferenceNamesFromNodes(
									getFunctionReferenceNodes(declaration),
								),
							)
						: [],
				})
			} else if (declaration && getNodeType(declaration) === 'Identifier') {
				const bindingName = readIdentifierName(declaration)
				if (bindingName && hasNamedExportedFunction(body, bindingName)) {
					continue
				}
				const projected = projectDefaultExportIdentifier({
					source,
					statement,
					declaration,
					localFunctions,
					importedBindings,
					referencedTypesFor,
				})
				if (projected) functions.push(projected)
			}
			continue
		}
		if (statement.type !== 'ExportNamedDeclaration') continue
		const declaration = (statement as { declaration?: unknown }).declaration as
			| ModuleAstNode
			| undefined
		const statementStart = getNodeStart(statement)
		const description =
			statementStart == null ? null : readLeadingJsDoc(source, statementStart)
		if (isFunctionDeclaration(declaration)) {
			const name = readIdentifierName((declaration as { id?: unknown }).id)
			if (!name) continue
			const typeDefinition = getFunctionSignature({
				source,
				node: declaration,
				exportKeyword: 'export',
			})
			functions.push({
				name,
				description,
				typeDefinition,
				referencedTypes: typeDefinition
					? referencedTypesFor(
							collectTypeReferenceNamesFromNodes(
								getFunctionReferenceNodes(declaration),
							),
						)
					: [],
			})
			continue
		}
		if (!declaration || getNodeType(declaration) !== 'VariableDeclaration') {
			continue
		}
		const declarations = (declaration as { declarations?: unknown })
			.declarations
		if (!Array.isArray(declarations)) continue
		const exportKind = getVariableDeclarationExportKind(declaration)
		for (const declarator of (declarations as Array<ModuleAstNode>).filter(
			isFunctionDeclarator,
		)) {
			const name = readIdentifierName((declarator as { id?: unknown }).id)
			if (!name) continue
			const typeDefinition = getVariableFunctionSignature({
				source,
				declarator,
				exportKind,
			})
			functions.push({
				name,
				description,
				typeDefinition,
				referencedTypes: typeDefinition
					? referencedTypesFor(
							collectTypeReferenceNamesFromNodes(
								getVariableFunctionReferenceNodes(declarator),
							),
						)
					: [],
			})
		}
	}
	return functions
}

/** Package files plus a loaded parser, for projecting export signatures. */
export type PackageProjectionSource = {
	files: Record<string, string>
	parser: ModuleSourceParser
}

function summarizePackageExport(input: {
	exportName: string
	target: PackageExportTarget
	packageSource?: PackageProjectionSource
}): PackageExportProjection {
	const files = input.packageSource?.files
	const runtimeTarget = readTargetPath(input.target, 'runtime')
	const typesPath = readTargetPath(input.target, 'types')
	const runtimeSource = runtimeTarget
		? (files?.[normalizePackageWorkspacePath(runtimeTarget)] ?? null)
		: null
	const typesSource = typesPath
		? (files?.[normalizePackageWorkspacePath(typesPath)] ?? null)
		: null
	const source = typesSource ?? runtimeSource
	const sourcePath = typesSource
		? typesPath
			? normalizePackageWorkspacePath(typesPath)
			: null
		: runtimeTarget
			? normalizePackageWorkspacePath(runtimeTarget)
			: null
	const functions =
		source && input.packageSource
			? collectExportedFunctionsFromSource({
					parser: input.packageSource.parser,
					source,
					files: input.packageSource.files,
					sourcePath,
				})
			: []
	const [firstFunction] = functions
	return {
		subpath: normalizePackageExportKey(input.exportName),
		runtimeTarget: runtimeTarget
			? normalizePackageWorkspacePath(runtimeTarget)
			: null,
		typesPath: typesPath ? normalizePackageWorkspacePath(typesPath) : null,
		description: firstFunction?.description ?? null,
		typeDefinition:
			functions.length === 1 ? (firstFunction?.typeDefinition ?? null) : null,
		functions,
		referencedTypes: mergeReferencedTypes(
			functions.map((fn) => fn.referencedTypes),
		),
	}
}

export function buildPackageSearchProjection(
	manifest: AuthoredPackageJson,
	packageSource?: PackageProjectionSource,
): PackageSearchProjection {
	const appEntry = getPackageAppEntryPath(manifest)
	return {
		name: manifest.name,
		kodyId: manifest.kody.id,
		description: manifest.kody.description,
		tags: getPackageTags(manifest),
		searchText: manifest.kody.searchText?.trim() || null,
		hasApp: appEntry !== null,
		isPrivate: manifest.private === true,
		appEntry,
		exports: Object.entries(manifest.exports)
			.map(([exportName, target]) =>
				summarizePackageExport({ exportName, target, packageSource }),
			)
			.sort((left, right) => left.subpath.localeCompare(right.subpath)),
		jobs: Object.entries(manifest.kody.jobs ?? {})
			.map(([name, job]) => ({
				name,
				entry: normalizePackageWorkspacePath(job.entry),
				schedule:
					job.schedule.type === 'cron'
						? `cron:${job.schedule.expression}`
						: `interval:${job.schedule.every}`,
				enabled: job.enabled ?? true,
			}))
			.sort((left, right) => left.name.localeCompare(right.name)),
		subscriptions: listPackageSubscriptions(manifest),
		emits: listPackageEmittedEvents(manifest),
		webhooks: listPackageWebhooks(manifest),
	}
}

export function buildPackageSearchDocument(
	projection: PackageSearchProjection,
) {
	const jobLines = projection.jobs.map((job) =>
		[job.name, job.entry, job.schedule, job.enabled ? 'enabled' : 'disabled']
			.filter(
				(value): value is string =>
					typeof value === 'string' && value.length > 0,
			)
			.join(' '),
	)
	const subscriptionLines = (projection.subscriptions ?? []).map(
		(subscription) =>
			[
				`subscription:${subscription.topic}`,
				subscription.handler,
				subscription.description ?? '',
			]
				.filter((value) => value.length > 0)
				.join(' '),
	)
	const emitsLines = (projection.emits ?? []).map((event) =>
		[`emits:${event.topic}`, event.description]
			.filter((value) => value.length > 0)
			.join(' '),
	)
	const webhookLines = (projection.webhooks ?? []).map((webhook) =>
		[
			`webhook:${webhook.name}`,
			webhook.exportName,
			webhook.description ?? '',
			webhook.responseMode,
			webhook.inputMode === 'params' ? 'input:params' : '',
			webhook.rateLimitPerMinute !== webhookDefaultRateLimitPerMinute
				? `rate:${webhook.rateLimitPerMinute}`
				: '',
			webhook.verification?.type === 'url-secret' ||
			webhook.verification?.type === 'oidc-jwt'
				? `verify:${webhook.verification.type}`
				: webhook.verification
					? `verify:${webhook.verification.header}`
					: '',
			webhook.verification &&
			webhook.verification.type !== 'url-secret' &&
			webhook.verification.type !== 'oidc-jwt' &&
			webhook.verification.signedPayload
				? `signed:${webhook.verification.signedPayload}`
				: '',
			webhook.verification &&
			webhook.verification.type !== 'url-secret' &&
			webhook.verification.type !== 'oidc-jwt' &&
			webhook.verification.formFields
				? `form-fields:${webhook.verification.formFields}`
				: '',
			webhook.replay?.timestampHeader
				? `replay-timestamp:${webhook.replay.timestampHeader}:${webhook.replay.timestampFormat ?? ''}`
				: '',
			webhook.replay?.deliveryIdHeader
				? `replay-delivery:${webhook.replay.deliveryIdHeader}`
				: '',
		]
			.filter((value) => value.length > 0)
			.join(' '),
	)
	const exportLines = projection.exports.map((exportDetail) => {
		const functions = Array.isArray(exportDetail.functions)
			? exportDetail.functions
			: []
		const referencedTypes = Array.isArray(exportDetail.referencedTypes)
			? exportDetail.referencedTypes
			: []
		const values = [
			typeof exportDetail.subpath === 'string' ? exportDetail.subpath : '',
			typeof exportDetail.runtimeTarget === 'string'
				? exportDetail.runtimeTarget
				: '',
			typeof exportDetail.typesPath === 'string' ? exportDetail.typesPath : '',
			typeof exportDetail.description === 'string'
				? exportDetail.description
				: '',
			typeof exportDetail.typeDefinition === 'string'
				? exportDetail.typeDefinition
				: '',
			...functions.flatMap((fn) => [
				typeof fn.name === 'string' ? fn.name : '',
				typeof fn.description === 'string' ? fn.description : '',
				typeof fn.typeDefinition === 'string' ? fn.typeDefinition : '',
			]),
			...referencedTypes.flatMap((type) => [type.name, type.definition]),
		]
		return values.filter((value) => value.length > 0).join(' ')
	})
	return [
		`package ${projection.kodyId}`,
		projection.name,
		projection.description,
		projection.tags.join(' '),
		projection.searchText ?? '',
		exportLines.join('\n'),
		jobLines.join('\n'),
		subscriptionLines.join('\n'),
		emitsLines.join('\n'),
		webhookLines.join('\n'),
		projection.appEntry
			? `app ${projection.appEntry}`
			: projection.hasApp
				? 'app'
				: '',
	]
		.filter((value) => value.trim().length > 0)
		.join('\n')
}
