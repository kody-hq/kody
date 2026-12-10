/**
 * Typed registry of feature flags. Flags are created and removed only via
 * code review by editing `featureFlagDefinitions`. The database stores
 * runtime state (global toggles/rollouts and per-user overrides), not which
 * flags exist. Removing a key from this array leaves any leftover DB rows
 * visible as "stale" in the admin UI until an operator deletes them.
 *
 * Flags should declare a `successMetric`: the usage metric the flag is
 * expected to move, reviewed in the same PR that creates the flag. Flags
 * with one get exposure recording and an on/off cohort readout on the admin
 * surfaces (see `docs/contributing/architecture/feature-flags.md`). Optional
 * `exposureRecording` selects the write site (`evaluation` chokepoints by
 * default, or `mcp-events-clients` for MCP clients that call `events/*`
 * only). The
 * `successMetric` field stays optional for flags that are genuinely
 * unmeasurable (such as the permanent `demo-indicator`), and the admin UI and
 * MCP list surface a notice strongly recommending one everywhere else.
 */

import {
	defaultFeatureFlagAudience,
	type FeatureFlagAudience,
} from './audiences.ts'
import type { UsageEventType } from '#universal/usage-event-types.ts'

export type FeatureFlagSuccessMetricMeasure =
	| 'event_count'
	| 'error_rate'
	| 'avg_duration_ms'

export type FeatureFlagSuccessMetric = {
	/** The metered usage event stream this flag is expected to move. */
	eventType: UsageEventType
	/** Which aggregate of that stream the flag is judged against. */
	measure: FeatureFlagSuccessMetricMeasure
	/** The direction the flag is supposed to push the measure. */
	goal: 'increase' | 'decrease'
	/** One human sentence stating the hypothesis behind the flag. */
	hypothesis: string
	/**
	 * Optional numeric target in the same units as the admin comparison measure:
	 * `event_count` is per-user events in the readout window, `error_rate` is a
	 * 0-1 rate, `avg_duration_ms` is milliseconds. When set, the admin table and
	 * editor show progress of the fair on cohort toward this target. When
	 * omitted, they fall back to on vs off.
	 */
	target?: number
}

/**
 * Where success-metric exposures are written for a measured flag.
 *
 * - `evaluation` (default): app session cache + MCP caller flag resolver.
 * - `mcp-events-clients`: only from the `registerMcpEvents` `events/*`
 *   handlers; execute and other MCP callers stay out.
 */
export type FeatureFlagExposureRecording = 'evaluation' | 'mcp-events-clients'

/** Calendar date in `YYYY-MM-DD` form. */
type FeatureFlagReviewDate = `${number}-${number}-${number}`

/**
 * How the flag ends. `removeWhen` names the issue or metric that retires the
 * flag and its gate sites; `reviewBy` is the date someone decides again.
 * Every flag declares at least one, and `registry.node.test.ts` fails once a
 * `reviewBy` date has passed.
 */
type FeatureFlagLifecycle =
	| { removeWhen: string; reviewBy?: FeatureFlagReviewDate }
	| { removeWhen?: string; reviewBy: FeatureFlagReviewDate }

export type FeatureFlagDefinition = FeatureFlagLifecycle & {
	key: string
	description: string
	defaultEnabled: boolean
	globalOnly?: boolean
	/**
	 * Audience used when no global row exists, and as the first-insert
	 * default when an operator enables the flag without an explicit
	 * audience. Omit for `everyone`.
	 */
	defaultAudience?: FeatureFlagAudience
	successMetric?: FeatureFlagSuccessMetric
	/**
	 * Exposure write site for measured flags. Omit for `evaluation`.
	 * Only meaningful when `successMetric` is set.
	 */
	exposureRecording?: FeatureFlagExposureRecording
}

export const featureFlagDefinitions = [
	{
		key: 'browser-account-switching',
		removeWhen: 'Browser account switching is available to everyone.',
		defaultEnabled: false,
		description: 'Keep multiple signed-in accounts in the same web browser.',
	},
	{
		key: 'authuser-links',
		defaultEnabled: false,
		removeWhen: 'Account-targeted browser links are available to everyone.',
		description:
			'Allow account-targeted web links to switch an existing browser session.',
	},
	{
		key: 'run-worker-logs',
		removeWhen:
			'Scoped Worker hop diagnostics are available to all org members.',
		defaultEnabled: false,
		description:
			'Read-only Worker hop diagnostics for execution-context runs the caller started. Off by default for a controlled rollout to ship agents.',
	},
	{
		key: 'files-workspace',
		removeWhen:
			'Workspace Files is on for everyone; delete the flag and gate sites.',
		reviewBy: '2027-02-15',
		defaultEnabled: false,
		defaultAudience: 'experiments_opt_in',
		description:
			'Workspace Files, including comments, presence, and agent tools. Off by default for controlled rollout.',
		successMetric: {
			eventType: 'execute',
			measure: 'event_count',
			goal: 'increase',
			hypothesis:
				'A shared file workspace lets teams complete more useful agent work.',
		},
	},
	{
		key: 'd1-replica-reads',
		removeWhen:
			'Factory plan plan_b06be7edb75a49ef ships replica reads to everyone or drops them; delete the flag and its rollout read.',
		reviewBy: '2027-02-01',
		defaultEnabled: false,
		description:
			'Read-only requests read the app database from the nearest D1 read replica: plain page GET and HEAD loads, GET server functions, POST server functions marked read-only, and read-only /mcp calls (search, tools/list) on the stateless lane. Writes, and every other request, read the primary. Only the global switch and rollout percent apply (audience and per-user or per-org overrides are ignored), and a change takes up to 30 seconds to reach every Worker instance.',
		// Intentionally no successMetric: judged by the d1 Server-Timing
		// fields per region, which no usage event stream records.
	},
	{
		key: 'demo-indicator',
		reviewBy: '2027-05-19',
		defaultEnabled: false,
		description:
			'Reserved for exercising the feature flag system end-to-end. When enabled it shows a small demo indicator in the app UI. Safe to toggle.',
		// Intentionally no successMetric: this permanent flag exists to
		// exercise the flag system itself (including the "no success metric"
		// admin notice), not to move a product metric.
	},
	{
		key: 'package-wasm-modules',
		removeWhen:
			'Direct WebAssembly imports in packages ship to every org; delete the flag and the publish gate.',
		reviewBy: '2027-03-01',
		defaultEnabled: false,
		description:
			'Lets packages owned by an org publish `.wasm` imports (server bundles). Enable per org with an org override on the owning org; readers in every Worker hydrate stored Wasm, so turning it off never strands a published package.',
		// Intentionally no successMetric yet: the production probe decides
		// whether the flag widens past the first org.
	},
	{
		key: 'mcp-events-extension',
		removeWhen:
			'The MCP Events experiment ends; delete the flag and gate sites.',
		reviewBy: '2027-01-15',
		defaultEnabled: false,
		defaultAudience: 'experiments_opt_in',
		description:
			'MCP Events extension (draft, webhook delivery only) on the stateless /mcp lane: advertise the events capability and serve events/list, events/subscribe, and events/unsubscribe for package kody.emits topics that opt in with mcp: true. OAuth callers only; clients declare nothing. Off by default; enable with audience experiments_opt_in. Signed-in users can also turn it on from /docs/mcp-events. Delete the flag and gate sites when the experiment ends.',
		exposureRecording: 'mcp-events-clients',
		successMetric: {
			eventType: 'execute',
			measure: 'event_count',
			goal: 'increase',
			hypothesis:
				'Experimenters whose MCP clients subscribe to package events run more event-driven execute calls than comparable flag-off users.',
		},
	},
	{
		key: 'mcp-tasks',
		removeWhen:
			'The MCP Tasks compatibility pilot ends or the extension is generally available.',
		reviewBy: '2027-03-01',
		defaultEnabled: false,
		description:
			'Pilot for SEP-2663 MCP Tasks on modern OAuth hosted execute. Requires an explicit user override; global disable overrides all user opt-ins.',
	},
	{
		key: 'package-credential-suppliers',
		removeWhen: 'The follow-up removes supplier aliases and legacy paths.',
		reviewBy: '2027-01-15',
		defaultEnabled: false,
		description:
			'Gate publisher- and executor-supplied package credentials, including visitor grant mappings. Off by default. Delete this flag after the follow-up removes supplier aliases and legacy paths.',
		// Intentionally no successMetric: a credential authority boundary, not
		// a product experiment.
	},
	{
		key: 'execution-contexts',
		removeWhen:
			'Execution contexts ship to everyone; delete the flag and gate sites.',
		reviewBy: '2027-02-01',
		defaultEnabled: false,
		defaultAudience: 'experiments_opt_in',
		description:
			'Execution contexts: run execute on a machine the user registered (their laptop or a build server) instead of Kody cloud, with package-style sharing and a per-user chain. Off by default; enable with audience experiments_opt_in. Delete the flag and gate sites when the feature ships.',
		successMetric: {
			eventType: 'dynamic_worker_day',
			measure: 'event_count',
			goal: 'decrease',
			hypothesis:
				'Runs that go to a registered execution context do not start a cloud Dynamic Worker, so experiment users burn fewer unique worker-days.',
		},
	},
	{
		key: 'publish-offload',
		removeWhen:
			'Publish offload ships to everyone; delete the flag and gate sites.',
		reviewBy: '2027-02-01',
		defaultEnabled: false,
		defaultAudience: 'experiments_opt_in',
		description:
			"Publish offload: build a package on the CLI machine or an execution context the publisher runs, upload the bundles, and let the server verify them before it serves the commit. Off by default. Publishing on an execution context (by chain, a named context, or a package's kody.publish.execution.context binding) also needs execution-contexts; `--build local` needs only this flag. Product choices live in #worker/publish-offload/policy.ts.",
	},
	{
		key: 'ci-oidc-exchange',
		removeWhen:
			'CI OIDC token exchange ships to everyone; delete the flag and gate sites.',
		reviewBy: '2027-03-01',
		defaultEnabled: false,
		defaultAudience: 'experiments_opt_in',
		description:
			'CI OIDC token exchange (trusted publishing): a CI job trades a short-lived OIDC JWT from its issuer for a short-lived profile token when a trust rule on that profile matches. Gates the exchange endpoint and the issuer and trust rule capabilities. Off by default; enable with audience experiments_opt_in.',
		// Intentionally no successMetric: a credential authority boundary, not
		// a product experiment.
	},
	{
		key: 'credential-need-enforcement',
		removeWhen:
			'Enforcement is on for everyone with no new credential_need_undeclared regressions; delete the flag and gate sites.',
		reviewBy: '2027-01-15',
		defaultEnabled: false,
		description:
			'Global switch (audience and rollout are ignored) for packages that have no credential stamp. When on, a package run by anyone but its author (a team-org package, a Use collaborator, an unadopted community fork, or any internet-visible package) may fill {{secret:…}}, {{integration-token:…}}, and vault placeholders and call credential(key) only for credentials its kody.credentials closure declares; anything else fails with credential_need_undeclared. Packages that stored a credential stamp are limited to those slots whether or not this flag is on (issue #3836). Do not flip this flag to enforce stamped packages: it would also change unstamped packages. Self-publish auto-approval also waits for this flag.',
		// Intentionally no successMetric: a security boundary, not a product
		// metric; the readout is the codemod rescan and credential_need_undeclared errors.
	},
	{
		key: 'desktop-install-package-apps',
		removeWhen:
			'Installing package apps as desktop apps is on for everyone, or we drop it; delete the flag and every gate site.',
		reviewBy: '2027-02-25',
		defaultEnabled: false,
		description:
			'Install package apps as desktop apps: the Install control on package pages and hosted apps, per-app windows and OS launchers in the Kody desktop shell, kody://app links, and the permissioned app desktop bridge. Off by default; dogfood with org overrides. Anonymous visitors always see it off. When off, Install is hidden, kody://app install links are ignored, and installed app windows get no desktop bridge.',
		// Intentionally no successMetric yet: no usage event records installs.
		// Add one when install is instrumented.
	},
	{
		key: 'search-confident-match-detail',
		removeWhen:
			'search_followup_entity_lookups per session drops with the flag on and marked items stay correct; make exact-match detail always on and delete the flag.',
		reviewBy: '2027-01-31',
		defaultEnabled: false,
		description:
			'In the Jev call ranked search already makes, every item Jev judges very likely exactly what was searched for (its own score and confidence, any entity kind) is marked, and the response includes the full search({ entity }) detail for each marked item. When Jev skips, nothing is marked. Results and ranking do not change. Off by default (no inlined detail); dogfood with org overrides.',
		successMetric: {
			eventType: 'search_followup_entity_lookup',
			measure: 'event_count',
			goal: 'decrease',
			hypothesis:
				'Including full detail for Jev-marked exact matches means fewer follow-up search({ entity }) calls per session without worse results.',
		},
	},
] as const satisfies ReadonlyArray<FeatureFlagDefinition>

export const searchConfidentMatchDetailFlagKey =
	'search-confident-match-detail' satisfies FeatureFlagKey

export type FeatureFlagKey = (typeof featureFlagDefinitions)[number]['key']

export const mcpEventsExtensionFlagKey =
	'mcp-events-extension' satisfies FeatureFlagKey

export const packageCredentialSuppliersFlagKey =
	'package-credential-suppliers' satisfies FeatureFlagKey

export const executionContextsFlagKey =
	'execution-contexts' satisfies FeatureFlagKey

export const publishOffloadFlagKey = 'publish-offload' satisfies FeatureFlagKey
export const packageWasmModulesFlagKey =
	'package-wasm-modules' satisfies FeatureFlagKey

export const ciOidcExchangeFlagKey = 'ci-oidc-exchange' satisfies FeatureFlagKey

export const credentialNeedEnforcementFlagKey =
	'credential-need-enforcement' satisfies FeatureFlagKey

export const featureFlagKeys: ReadonlyArray<FeatureFlagKey> =
	featureFlagDefinitions.map((definition) => definition.key)

const featureFlagDefinitionByKey = new Map<
	FeatureFlagKey,
	FeatureFlagDefinition
>(
	featureFlagDefinitions.map((definition) => [
		definition.key,
		definition as FeatureFlagDefinition,
	]),
)

/**
 * Registry flags that declare a success metric. Only these flags get
 * exposure recording and admin metric readouts.
 */
const measuredFeatureFlagDefinitions: ReadonlyArray<
	FeatureFlagDefinition & { successMetric: FeatureFlagSuccessMetric }
> = (featureFlagDefinitions as ReadonlyArray<FeatureFlagDefinition>).filter(
	(
		definition,
	): definition is FeatureFlagDefinition & {
		successMetric: FeatureFlagSuccessMetric
	} => definition.successMetric !== undefined,
)

export const measuredFeatureFlagKeys: ReadonlySet<FeatureFlagKey> = new Set(
	measuredFeatureFlagDefinitions.map(
		(definition) => definition.key as FeatureFlagKey,
	),
)

/**
 * Shared notice shown by the admin UI and the `adminFeatureFlagList`
 * capability for registry flags that do not declare a success metric.
 */
export const missingSuccessMetricNotice =
	'No success metric declared. Strongly recommended: add a successMetric to this flag in packages/worker/universal/feature-flags/registry.ts so exposures are recorded and the on/off cohort readout can show whether the flag is moving the metric it exists for.'

export function isFeatureFlagKey(value: string): value is FeatureFlagKey {
	return featureFlagDefinitionByKey.has(value as FeatureFlagKey)
}

export function isGlobalOnlyFeatureFlag(key: string) {
	return (
		isFeatureFlagKey(key) && getFeatureFlagDefinition(key).globalOnly === true
	)
}

export function getFeatureFlagDefinition(
	key: FeatureFlagKey,
): FeatureFlagDefinition {
	const definition = featureFlagDefinitionByKey.get(key)
	if (!definition) {
		throw new Error(`Unknown feature flag key: ${key}`)
	}
	return definition
}

export function getFeatureFlagDefaultAudience(
	key: FeatureFlagKey,
): FeatureFlagAudience {
	return (
		getFeatureFlagDefinition(key).defaultAudience ?? defaultFeatureFlagAudience
	)
}

/**
 * Where exposures are written for a measured flag. Unmeasured flags never
 * record exposures; measured flags default to the evaluation chokepoints.
 */
export function getFeatureFlagExposureRecording(
	key: FeatureFlagKey,
): FeatureFlagExposureRecording {
	const definition = getFeatureFlagDefinition(key)
	if (!definition.successMetric) return 'evaluation'
	return definition.exposureRecording ?? 'evaluation'
}

/**
 * True when the app/MCP evaluation chokepoints should write an exposure for
 * this measured flag. Flags with a dedicated recording site (for example
 * events-capable MCP clients) return false here and record only on that path.
 */
export function recordsFeatureFlagExposureAtEvaluation(
	key: FeatureFlagKey,
): boolean {
	return (
		measuredFeatureFlagKeys.has(key) &&
		getFeatureFlagExposureRecording(key) === 'evaluation'
	)
}
