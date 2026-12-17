import {
	getErrorCauseChain,
	getErrorMessage,
} from '@kody-internal/shared/error-message.ts'
import {
	formatBytes,
	formatHintList,
	formatPublishSizeHints,
	type LargePathHint,
	type PublishSizeHints,
} from './publish-size-hints.ts'

const heavyWorkOffloadGuideId = 'heavy_work_offload'

const publishLargePackagesDocsUrl =
	'https://kody.codes/docs/publish-large-packages'

export const publishSourceSizeLimitBuildAdvice =
	'For cloud build limits, use `--build local` or build on an execution context. ' +
	`Those options do not bypass source limits. See ${publishLargePackagesDocsUrl}.`

/**
 * How to publish when Kody cloud runs out of room: build on this machine or
 * on an execution context you operate. Not flag-gated: the docs page says
 * when those builds are available.
 */
const executionContextPublishDocsUrl =
	'https://kody.codes/docs/execution-contexts#try-publishing-from-a-context'

/** `--build local` and `--context` publishes need this experiment on; `dev check --build local` does not. */
export const executionContextsExperimentUrl =
	'https://kody.codes/account/experiments'

/**
 * The long-term path for packages that hit Kody cloud's compute limits:
 * build on this machine or on an execution context the publisher operates.
 * Every compute-limit failure in dev check and publish ends with this.
 */
/** What an agent runs to build and publish a package on its own machine. */
export const publishLocalBuildCommand =
	'npx -y @kodycodes/cli@latest package publish <package> --build local'

const publishOutsideCloudAdviceLead =
	"This package is near Kody cloud's build CPU or memory limit."

/** True for any failure that ends with `publishOutsideCloudAdvice()`. */
export function hasPublishOutsideCloudAdvice(message: string) {
	return message.includes(publishOutsideCloudAdviceLead)
}

export function publishOutsideCloudAdvice() {
	return (
		`${publishOutsideCloudAdviceLead} Build it on your machine with ` +
		`\`${publishLocalBuildCommand}\`, or on an execution context with ` +
		'`--context <name>`. Kody serves that build as is and ' +
		'does not build it again. Finalization still runs on Kody under its own compute limits. Both of ' +
		'those publish commands need the Execution contexts experiment: turn it ' +
		`on at ${executionContextsExperimentUrl} ` +
		`(docs: ${executionContextPublishDocsUrl}). ` +
		'`kody dev check --build local` runs the same build on your machine ' +
		'before you publish, and works without the experiment. ' +
		`More: ${publishLargePackagesDocsUrl}`
	)
}

/**
 * Publish refuses a Kody cloud build before it starts when the package's own
 * runtime source is over the cloud build size limit.
 */
export function cloudBuildRuntimeSourceTooLargeMessage(input: {
	runtime: PublishSizeHints['runtime']
	maxBytes: number
}) {
	return (
		`Repo checks stopped before the build: the runtime code reachable from ` +
		`the entry points is ${formatBytes(input.runtime.bytes)} in ` +
		`${input.runtime.fileCount} file(s), over the ` +
		`${formatBytes(input.maxBytes)} limit for a build in Kody cloud. The ` +
		`largest are ${formatHintList(input.runtime.largest)}. Shrink it, or ` +
		`build outside Kody cloud. ${publishOutsideCloudAdvice()}`
	)
}

const isolatedCheckRunnerLimitPhrase =
	"exceeded the isolated check runner's memory or CPU limits"
const authoringCheckRunnerLimitPhrase =
	'ran out of memory or CPU time in the check runner'

export function isolatedCheckRunnerLimitMessage(phaseLabel: string) {
	return `${phaseLabel} ${isolatedCheckRunnerLimitPhrase} even on its own.`
}

export function authoringCheckRunnerLimitLead(where: string) {
	return `The publish checks ${authoringCheckRunnerLimitPhrase}${where} before they finished.`
}

const inIsolateMemoryLimitPattern = /exceeded (?:its )?memory limits?\b/i

/**
 * A target build that trips workerd's in-isolate memory guard throws a bare
 * platform string (for example "Dynamic import exceeded memory limits").
 * Name what the build holds and how to shrink it or build elsewhere.
 */
export function artifactBuildFailureMessage(
	message: string,
	runner: 'check' | 'rebuild',
) {
	if (!inIsolateMemoryLimitPattern.test(message)) return message
	return (
		`${message}: this build exceeded the isolated ${runner} runner's ` +
		'memory or CPU limits. One entry point build holds its own modules, ' +
		'the npm packages they import, and a copy of the published artifact ' +
		'of every kody:@ package the entry imports (including the kody:@ ' +
		'packages that one imports), so a large Kody dependency counts against ' +
		'every entry that imports it. Import it from fewer entry points, or ' +
		`import a smaller export of it. ${publishOutsideCloudAdvice()}`
	)
}

const credentialScanSizeLimitPhrase =
	'more source than the credential stamp scan reads in one publish'

/**
 * The credential stamp scan refused a tree before walking it. Its CPU time
 * grows with the syntax nodes it walks, so past the limit the runner would
 * be reset part way through, with nothing to say what it was reading.
 */
export function credentialScanSizeLimitMessage(input: {
	moduleCount: number
	maxAstNodes: number
	/** The heaviest modules read before the scan stopped. */
	largest: Array<LargePathHint>
}) {
	return (
		`The credential stamp scan stopped early: this package has ` +
		`${credentialScanSizeLimitPhrase}. It parses every JavaScript and ` +
		`TypeScript module the package's runtime can import ` +
		`(${input.moduleCount} here, committed build output included), and its ` +
		`cost grows with the amount of code in them. ` +
		`The limit is ${input.maxAstNodes.toLocaleString('en-US')} syntax ` +
		`nodes across those modules. The heaviest it read before stopping are ` +
		`${formatHintList(input.largest)}. ` +
		credentialScanShrinkAdvice
	)
}

/**
 * True for a check result that only says the check could not run within
 * the check runner's limits, so it found nothing either way.
 */
export function isRepoCheckResourceLimitMessage(message: string) {
	return (
		message.includes(isolatedCheckRunnerLimitPhrase) ||
		message.includes(authoringCheckRunnerLimitPhrase) ||
		message.includes(credentialScanSizeLimitPhrase)
	)
}

/**
 * Shared advice appended when a throwaway check/rebuild isolate hits a
 * Durable Object memory or CPU reset. The usual cause is the npm graph
 * (PDF.js-class libraries), not the author's source files.
 */
export function isolatedRunnerResourceLimitAdvice() {
	return (
		'This step bundles the modules reachable from the package exports, ' +
		'jobs, and handlers, plus any npm dependencies they import, so its ' +
		'cost grows with that import graph. Split very large entrypoints, ' +
		'drop heavy dependencies, or keep the Kody package as a thin ' +
		'orchestrator and offload the heavy work to a process you operate. Load ' +
		`\`search({ entity: "guide:${heavyWorkOffloadGuideId}" })\`.`
	)
}

/**
 * Coarse authoring-check step that was running when an isolate hit its
 * memory or CPU limit. Callers record it in Durable Object storage before
 * each step so a reset can still say which step blew the limit.
 */
export type RepoCheckStep =
	| 'clone'
	| 'staging'
	| 'source-walk'
	| 'credentials'
	| 'notices'
	| 'package-checks'
	| 'lint'
	| 'bundle'
	| 'typecheck'
	| 'app-profile-scan'
	| 'app-profile-grants'
	| 'source-snapshot'
	| 'finalize'
	| 'rebuild'

const repoCheckStepLabels: Record<RepoCheckStep, string> = {
	clone: 'cloning the package repo',
	staging: 'staging the package files for the publish steps',
	'source-walk': 'reading the package source tree',
	credentials: 'storing the declared credential stamp',
	notices: 'preparing publish notices',
	'package-checks':
		'the package checks (credential needs, app surface, docs, and skills)',
	lint: 'the lint check',
	bundle: 'bundle validation',
	typecheck: 'the TypeScript typecheck',
	'app-profile-scan': 'scanning the app for profile grants',
	'app-profile-grants': 'reconciling the app profile grants',
	'source-snapshot': 'saving the published source snapshot',
	finalize: 'finalizing the publish',
	rebuild: 'the published artifact rebuild',
}

export function repoCheckStepLabel(step: RepoCheckStep) {
	return repoCheckStepLabels[step]
}

export function isRepoCheckStep(value: unknown): value is RepoCheckStep {
	return typeof value === 'string' && Object.hasOwn(repoCheckStepLabels, value)
}

const sourceTreeAdvice =
	'The checks read every file under the package source root that ' +
	'`.kodyignore` does not exclude (code, tests, and docs), and typecheck ' +
	'and bundle what the package exports, jobs, and handlers import, so ' +
	'their cost grows with that source even when the runtime code is small. ' +
	'Move scripts, fixtures, generated or vendored code, and examples out of ' +
	'the package source root or list them in a `.kodyignore` file next to ' +
	'package.json (keep README.md, AGENTS.md, and the declared app assets), ' +
	'then run `kody dev check` again.'

const credentialScanShrinkAdvice =
	'Keep the declared app assets in the published tree. Unreferenced static assets do not need credential scanning; assets imported as code still do. ' +
	'Reduce the executable code the scan reads: remove unused bundled code and dependencies, then run `kody dev check` again.'

const publishSourceFilesAdvice =
	'Remove files the published package does not need or list them in `.kodyignore` next to ' +
	'package.json. Keep README.md, AGENTS.md, and declared app assets. ' +
	'Building with `--build local` or on an execution context can offload the build, ' +
	`but Kody still processes the published source files. More: ${publishLargePackagesDocsUrl}`

/**
 * Isolate memory and CPU use is not exactly repeatable: garbage collection
 * timing and other work sharing the isolate move the peak between runs.
 */
export const resourceLimitVarianceNote =
	'Memory and CPU use vary between runs (garbage collection timing and ' +
	'other work sharing the isolate), so a tree near the limit can pass on ' +
	'one attempt and fail on the next. A retry can pass, but shrinking what ' +
	'the checks read is what makes every run pass.'

/** What the author can do when `step` hits the isolate memory/CPU limit. */
const offloadedPublishComputeAdvice =
	'This step still runs on Kody for local and execution context builds. ' +
	'Building outside Kody does not move this step.'

export function repoCheckStepResourceLimitAdvice(
	step: RepoCheckStep | null,
	offloadedBuild = false,
) {
	if (
		step === 'credentials' ||
		step === 'notices' ||
		step === 'source-snapshot' ||
		step === 'staging'
	) {
		return repoCheckStepShrinkAdvice(step)
	}
	if (step === 'finalize' && offloadedBuild) {
		return `${offloadedPublishComputeAdvice} If this keeps happening, report it with \`feedbackSubmit\`. More: ${publishLargePackagesDocsUrl}`
	}
	if (offloadedBuild) {
		return `${offloadedPublishComputeAdvice} ${sourceTreeAdvice}`
	}
	return `${repoCheckStepShrinkAdvice(step)} ${publishOutsideCloudAdvice()}`
}

function repoCheckStepShrinkAdvice(step: RepoCheckStep | null) {
	switch (step) {
		case 'clone':
			return (
				'The clone holds every file git tracks at the commit in memory, ' +
				'and `.kodyignore` applies only after the clone, so large tracked ' +
				'files (media, build output, vendored dependencies, data files) ' +
				'are the usual cause. List them with ' +
				'`git ls-tree -r -l HEAD | sort -k4 -n | tail`, remove the ones ' +
				'the package does not need from git, and push again.'
			)
		case 'staging':
			return `Kody stages the published source files for the publish steps. ${publishSourceFilesAdvice}`
		case 'source-walk':
		case 'package-checks':
		case 'lint':
		case 'typecheck':
		case 'app-profile-scan':
		case 'app-profile-grants':
			return sourceTreeAdvice
		case 'credentials':
		case 'notices':
			return 'This step runs on Kody during publish, including with a local build. If the limit persists, report the step with `feedbackSubmit`.'
		case 'bundle':
		case 'rebuild':
		case 'finalize':
			return isolatedRunnerResourceLimitAdvice()
		case 'source-snapshot':
			return `Kody saves the published source tree in this step. ${publishSourceFilesAdvice}`
		case null:
			return `${sourceTreeAdvice} ${isolatedRunnerResourceLimitAdvice()}`
		default: {
			const exhaustive: never = step
			throw new Error(`Unexpected repo check step: ${String(exhaustive)}`)
		}
	}
}

/**
 * Caller-facing copy when `packagePublishExternalPush` dies on a Durable
 * Object isolate memory/CPU reset (or DO SQLite SQLITE_NOMEM). A tree near
 * the limit fails most attempts, so the publish path must not burn retries
 * as if they were deploy-time code-updated blips.
 */
export function externalPublishResourceLimitMessage(
	step: RepoCheckStep | null = null,
	offloadedBuild = false,
) {
	const manifestStep = step === 'credentials' || step === 'notices'
	const where = step
		? `during ${repoCheckStepLabel(step)}`
		: 'while cloning, checking, or rebuilding this package'
	return (
		'packagePublishExternalPush hit the Durable Object isolate memory or ' +
		`CPU limit ${where}, so the publish stopped instead of retrying the ` +
		'same limit. ' +
		(manifestStep ? '' : resourceLimitVarianceNote + ' ') +
		`${repoCheckStepResourceLimitAdvice(step, offloadedBuild)}` +
		(offloadedBuild || manifestStep
			? ''
			: ' `kody dev check` runs the same checks under the same limits, so use it to confirm a fix before publishing again.')
	)
}

/**
 * Caller-facing copy when one batch of an uploaded local or context build
 * still hits the Durable Object limit while it is stored. Batches run in
 * their own isolate, so the batch's targets are the cause, not the package
 * size. Nothing is built in that step, so building outside Kody cloud is not
 * the way out.
 */
const uploadedBuildPersistLimitPhrase =
	'Kody ran out of CPU time or memory while storing this uploaded build'

export function uploadedBuildPersistLimitMessage(input: {
	/** The failed batch's targets and the bytes uploaded for each. */
	batch: Array<LargePathHint>
	distinctBuilds: number
}) {
	const largest = [...input.batch].sort((a, b) => b.bytes - a.bytes).slice(0, 6)
	const remaining = input.batch.length - largest.length
	const scope =
		input.distinctBuilds > 1
			? 'These targets were processed together in one batch, so this does not mean any target exceeds the limit on its own'
			: input.batch.length === 1
				? 'This target hit the limit on its own'
				: 'One build shared by these targets hit the limit on its own'
	return [
		`${uploadedBuildPersistLimitPhrase}, so the publish stopped.`,
		'Your build was not rebuilt. Finalization still runs on Kody for local and execution context builds.',
		`${scope} (uploaded size, before linked \`kody:@\` modules): ${formatHintList(largest)}${remaining > 0 ? `, and ${remaining} more` : ''}.`,
		input.distinctBuilds === 1
			? 'A smaller build or fewer large `kody:@` imports can reduce the work. If this keeps happening, report it with `feedbackSubmit` and include this message.'
			: 'Retrying the same upload skips targets already stored. If this keeps happening, report it with `feedbackSubmit` and include this message.',
	].join(' ')
}

const publishComputeLimitPhrase = 'exceeded a Kody compute limit'

/**
 * Caller-facing copy when one publish step, already running in its own
 * throwaway isolate, still hits the Durable Object CPU time or memory limit.
 * A plain retry of the same tree usually hits the same limit; this is never
 * a storage outage. `sizeHints` names what the step had to process.
 */
export function publishComputeLimitMessage(
	step: RepoCheckStep | null = null,
	sizeHints: PublishSizeHints | null = null,
	offloadedBuild = false,
) {
	const where = step ? ` during ${repoCheckStepLabel(step)}` : ''
	const manifestStep = step === 'notices' || step === 'credentials'
	return [
		`This publish ${publishComputeLimitPhrase} (Durable Object CPU time or ` +
			`memory)${where}, so it stopped before it finished. This is not a ` +
			'storage outage.',
		step && !manifestStep && resourceLimitVarianceNote,
		step
			? repoCheckStepResourceLimitAdvice(step, offloadedBuild)
			: 'Kody could not confirm the publish step. If the limit persists, report this message with `feedbackSubmit`.',
		formatPublishSizeHints(sizeHints, step),
		!offloadedBuild &&
			step &&
			!manifestStep &&
			step !== 'clone' &&
			step !== 'staging' &&
			step !== 'source-snapshot' &&
			step !== 'finalize' &&
			'`kody dev check` runs the same checks under the same limits, so use ' +
				'it to confirm a fix before publishing again.',
	]
		.filter(Boolean)
		.join(' ')
}

/** True for {@link publishComputeLimitMessage} and the external push copy. */
export function isPublishComputeLimitMessage(message: string) {
	return (
		message.includes(publishComputeLimitPhrase) ||
		message.includes(uploadedBuildPersistLimitPhrase) ||
		message.includes(
			'packagePublishExternalPush hit the Durable Object isolate memory or CPU limit',
		)
	)
}

const publishUserComputeLimitLead = new RegExp(
	`^(?:(?:[\\w$]*Error|Failed while [^:]+|Publish workflow|kody-terminal): )*(?:${[
		`This publish ${publishComputeLimitPhrase}`,
		uploadedBuildPersistLimitPhrase,
		'packagePublishExternalPush hit the Durable Object isolate memory or CPU limit',
	].join('|')})`,
)

/** The first compute limit copy in the cause chain, from any publish step. */
export function publishComputeLimitCauseMessage(error: unknown) {
	for (const entry of getErrorCauseChain(error)) {
		const message = getErrorMessage(entry)
		if (isPublishComputeLimitMessage(message)) return message
	}
	return null
}

const publishCloneLimitWhere = ` during ${repoCheckStepLabel('clone')},`

/**
 * The one classification for every publish phase (checks, persist,
 * finalize): those phases run the package's own work in a throwaway isolate,
 * and when it runs out of compute they fail with copy that leads with the
 * limit (after the error-name and phase prefixes callers add), names the
 * step, and ends with what to do. That failure is the
 * package's outcome, not a platform fault. Error classes do not survive RPC,
 * so this keys on that copy anywhere in the cause chain. A bare isolate
 * reset or a storage error does not match, and neither does a rebuild
 * summary that only quotes a limit next to other causes: the rebuild keeps
 * its own per-target classification. A clone reset does not match either:
 * the clone refuses an oversized repo before inflating it
 * (`externalPublishCloneMaxResponseBytes`), so running out of memory past
 * that guard is a platform fault to fix, not the package's size.
 */
export function isPublishUserComputeLimitFailure(error: unknown) {
	return publishUserComputeLimitMessage(error) !== null
}

/** The copy {@link isPublishUserComputeLimitFailure} matched, or null. */
export function publishUserComputeLimitMessage(error: unknown) {
	for (const entry of getErrorCauseChain(error)) {
		const message = getErrorMessage(entry)
		if (
			publishUserComputeLimitLead.test(message) &&
			!message.includes(publishCloneLimitWhere)
		) {
			return message
		}
	}
	return null
}
