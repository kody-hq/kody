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
 * default, `mcp-events-clients` for MCP clients that call `events/*` only,
 * or `repo-push-owners` for repo owners on each git push). The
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
}

/**
 * Where success-metric exposures are written for a measured flag.
 *
 * - `evaluation` (default): app session cache + MCP caller flag resolver.
 * - `mcp-events-clients`: only from the `registerMcpEvents` `events/*`
 *   handlers; execute and other MCP callers stay out.
 * - `repo-push-owners`: only from the plain-repo git proxy on each
 *   receive-pack, attributed to the repo owner (repo-scoped flags).
 */
export type FeatureFlagExposureRecording =
	| 'evaluation'
	| 'mcp-events-clients'
	| 'repo-push-owners'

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
			'Browser page GET and HEAD loads read the app database from the nearest D1 read replica; every other request reads the primary. Only the global switch and rollout percent apply (audience and per-user or per-org overrides are ignored), and a change takes up to 30 seconds to reach every Worker instance.',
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
		key: 'profiles',
		removeWhen: 'Profiles graduate (ADR 0092); delete the flag and gate sites.',
		reviewBy: '2027-02-01',
		defaultEnabled: false,
		defaultAudience: 'experiments_opt_in',
		description:
			'Profiles (ADR 0092): scoped identities a person creates for agents and bots, with snapshot grants capped by the parent chain, shorten-only expiry, and terminal revoke. Off by default; experimenters opt in at /account/experiments. Delete the flag and gate sites when profiles graduate.',
		successMetric: {
			eventType: 'execute',
			measure: 'event_count',
			goal: 'increase',
			hypothesis:
				'Experimenters who create profiles give their agents narrower identities and keep executing through them.',
		},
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
		key: 'repo-push-queue',
		removeWhen:
			'Two clean weeks on the queue by git_push error_rate; remove the isolate-local proxy with this flag.',
		reviewBy: '2026-12-15',
		defaultEnabled: true,
		description:
			'Per-repo Durable Object write queue for plain-repo git pushes (git-receive-pack): pushes land in the kody-push-queue Worker (RepoPushQueueV1) and reach Artifacts one at a time in FIFO order, with a 90s per-push budget and a clean 503 + Retry-After instead of a raw busy error. Evaluated per repo: repo allowlist (adminFeatureFlagRepoOverride), then the repo owner override, then the global switch with percentage rollout bucketed by repo, then the audience gate on the repo owner. On for everyone; off repos keep the isolate-local wait-and-retry proxy, which is removed (with this flag) after two clean weeks on the queue. Every push records an observe-only git_push usage event (path, outcome, Durable Object wall time, wait, queue depth, attempts) and an exposure for the repo owner; read queue cost with adminRepoPushQueueCost.',
		exposureRecording: 'repo-push-owners',
		successMetric: {
			eventType: 'git_push',
			measure: 'error_rate',
			goal: 'decrease',
			hypothesis:
				'Pushes to repos on the per-repo push queue fail with busy, timeout, or other errors less often than pushes through the isolate-local wait-and-retry proxy.',
		},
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
		key: 'credential-allowed-packages-safety-window',
		removeWhen:
			'The issue #4129 30-day safety window has closed; delete the flag and gate sites.',
		reviewBy: '2026-12-01',
		defaultEnabled: true,
		description:
			"Global switch (audience and rollout are ignored) for the issue #4129 30-day safety window before allowed-packages enforcement cutover. While on and inside the window, nothing is refused for a self-authored or adopted package that a user credential's non-empty allowed-packages list leaves out. The use is allowed with a log line (credential_allowed_packages_safety_window_allow) and keeps its would-block marker; the allowed-packages list is never written, so an owner's removal sticks. The owner is never notified. From cutover the rule is strict whether or not this flag is on. Delete the flag and gate sites once the window has closed.",
		// Intentionally no successMetric: a credential authority boundary, not
		// a product experiment; the readout is the safety_window_allow log lines and would-block markers.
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
] as const satisfies ReadonlyArray<FeatureFlagDefinition>

export type FeatureFlagKey = (typeof featureFlagDefinitions)[number]['key']

export const mcpEventsExtensionFlagKey =
	'mcp-events-extension' satisfies FeatureFlagKey

export const packageCredentialSuppliersFlagKey =
	'package-credential-suppliers' satisfies FeatureFlagKey

export const repoPushQueueFlagKey = 'repo-push-queue' satisfies FeatureFlagKey

export const executionContextsFlagKey =
	'execution-contexts' satisfies FeatureFlagKey

export const profilesFlagKey = 'profiles' satisfies FeatureFlagKey

export const publishOffloadFlagKey = 'publish-offload' satisfies FeatureFlagKey
export const packageWasmModulesFlagKey =
	'package-wasm-modules' satisfies FeatureFlagKey

export const credentialNeedEnforcementFlagKey =
	'credential-need-enforcement' satisfies FeatureFlagKey

export const credentialAllowedPackagesSafetyWindowFlagKey =
	'credential-allowed-packages-safety-window' satisfies FeatureFlagKey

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
