import {
	chatFlagKey,
	executionContextsFlagKey,
	featureFlagDefinitions,
	mcpEventsExtensionFlagKey,
	publishOffloadFlagKey,
	type FeatureFlagKey,
} from './registry.ts'

/**
 * Self-serve experiments: feature flags a signed-in person may turn on or off
 * for themselves. This list drives the `/account/experiments` catalog, the
 * docs-page callouts, the flag-off feature pages, and the `experimentList` /
 * `experimentSet` capabilities. Adding a self-serve experiment means adding an
 * entry here, a `docs/guides/<docsSlug>.md` page, and a
 * `docs/use/<docsSlug>.md` field reference (`experiments.node.test.ts` fails
 * otherwise).
 */
export type SelfServeExperiment = {
	/** Stable id used in URLs, server functions, and capabilities. */
	id: string
	flagKey: FeatureFlagKey
	title: string
	/** Plain-language one or two sentences: what you get. */
	summary: string
	/** `/docs/<docsSlug>` user doc. */
	docsSlug: string
	/** How finished it is, in words a person can act on. */
	stage: string
	/**
	 * Where the feature lives once on, as an org section (`/@slug/-/<section>`)
	 * when it has a page of its own.
	 */
	orgSection?: string
	/**
	 * Flags the same toggle turns on and off with it, so one opt-in covers a
	 * feature split across flags.
	 */
	linkedFlagKeys?: ReadonlyArray<FeatureFlagKey>
}

export const selfServeExperiments = [
	{
		id: 'chat',
		flagKey: chatFlagKey,
		title: 'Kody Chat',
		summary:
			'Share messages, files and live context with people and agents. Follow a thread, ask for approval or subscribe a package to room events.',
		docsSlug: 'chat',
		stage:
			'Experimental. Room access and notifications are separate. Turning Chat off stops access and delivery. Stored files still count toward the hosting workspace’s usage.',
		orgSection: 'chat',
	},
	{
		id: 'execution-contexts',
		flagKey: executionContextsFlagKey,
		title: 'Execution contexts',
		summary:
			'Run execute and automations on your own machine or a build server instead of Kody cloud, with access to the folders and local network you allow. Credentials stay in Kody cloud.',
		docsSlug: 'execution-contexts',
		stage:
			'Early access: register a machine, set a chain, and fall back to Kody cloud.',
		orgSection: 'execution-contexts',
		linkedFlagKeys: [publishOffloadFlagKey],
	},
	{
		id: 'mcp-events',
		flagKey: mcpEventsExtensionFlagKey,
		title: 'MCP Events',
		summary:
			'Let MCP clients such as ChatGPT subscribe to events your packages emit, so the agent wakes up when something happens.',
		docsSlug: 'mcp-events',
		stage: 'Draft MCP extension: webhook delivery only.',
	},
	{
		id: 'files',
		flagKey: 'files-workspace',
		title: 'Files',
		summary:
			'Keep documents, pages, spreadsheets and folders in your workspace. You and your agents can edit them, comment and see who else is there, with agent tools for every file.',
		docsSlug: 'files',
		stage:
			'Early access. Public share links and signed asset URLs also need Files turned on for the whole workspace; only Kody can turn that on (there is no workspace owner setting, ask via /support or metaPlatformFeedbackSubmit). Turning Files off keeps your stored files, which still count toward the workspace’s storage.',
		orgSection: 'files',
	},
	{
		id: 'mcp-tasks',
		flagKey: 'mcp-tasks',
		title: 'MCP Tasks',
		summary:
			'Let a compatible MCP client start a long execute call as a task and poll for the result instead of waiting on one request.',
		docsSlug: 'mcp-tasks',
		stage:
			'Compatibility pilot: cloud execute only, for OAuth clients that declare MCP Tasks.',
	},
] as const satisfies ReadonlyArray<SelfServeExperiment>

export type SelfServeExperimentId = (typeof selfServeExperiments)[number]['id']

/**
 * `you`: the person turned it on or off themselves (a per-user override).
 * `kody`: an operator, org, or rollout decided; the person has not chosen.
 */
type SelfServeExperimentChoice = 'you' | 'kody'

/** One experiment as one person sees it. */
export type SelfServeExperimentState = {
	id: SelfServeExperimentId
	title: string
	summary: string
	stage: string
	docsPath: string
	enabled: boolean
	choice: SelfServeExperimentChoice
	/** Org section path suffix when the feature has its own page. */
	orgSection: string | null
}

export const selfServeExperimentIds = selfServeExperiments.map(
	(experiment) => experiment.id,
) as unknown as readonly [
	SelfServeExperimentId,
	...Array<SelfServeExperimentId>,
]

/**
 * Flags that target the experiments audience but are not self-serve, with
 * why. Every `experiments_opt_in` flag must be in `selfServeExperiments` or
 * here, so a new experiment flag has to decide.
 */
export const notSelfServeExperimentFlags: Partial<
	Record<FeatureFlagKey, string>
> = {
	'ci-oidc-exchange':
		'Gates a credential authority boundary (CI tokens become profile tokens), so orgs are enrolled deliberately rather than self-serve.',
	'publish-offload':
		'Turned on and off with the execution-contexts experiment (its linkedFlagKeys), so publishing from a context needs no second opt-in.',
}

export function getSelfServeExperimentForDoc(
	docsSlug: string,
): (typeof selfServeExperiments)[number] | null {
	return (
		selfServeExperiments.find(
			(experiment) => experiment.docsSlug === docsSlug,
		) ?? null
	)
}

/** Flag keys that target the experiments audience by default. */
export function experimentAudienceFlagKeys(): Array<FeatureFlagKey> {
	return featureFlagDefinitions
		.filter(
			(definition) =>
				'defaultAudience' in definition &&
				definition.defaultAudience === 'experiments_opt_in',
		)
		.map((definition) => definition.key)
}

/**
 * Error text when a request needs a self-serve experiment that is off. Names
 * every way to turn it on so a person or an agent can act on it.
 */
export function experimentOffMessage(id: SelfServeExperimentId) {
	const experiment = selfServeExperiments.find((entry) => entry.id === id)
	if (!experiment) throw new Error(`Unknown experiment: ${id}`)
	return `${experiment.title} is an experiment that is off for this account. Turn it on at /account/experiments, or ask your agent to call experimentSet with { "experiment": "${experiment.id}", "enabled": true }. Guide: /docs/${experiment.docsSlug}`
}
