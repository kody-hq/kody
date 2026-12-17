/**
 * Catch misspelled `steps.<id>.outputs.*` and `needs.<id>` references in
 * GitHub Actions workflows before they silently resolve to empty strings on
 * a production deploy. Also refuses deploy.yml ↔ deploy-workflow-contract
 * version drift.
 *
 * Usage:
 *   node tools/check-workflow-refs.ts
 */
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import {
	isMap,
	isNode,
	LineCounter,
	parseDocument,
	visit,
	type Node,
} from 'yaml'
import { checkDeployWorkflowContractDrift } from './ci/deploy-workflow-contract.ts'
import { checkServerJsonVersionBump } from './ci/mcp-registry-publish.ts'
import { isExecutedDirectly } from './node-runtime.ts'

export const defaultWorkflowDirectory = path.join('.github', 'workflows')

const stepOutputRefPattern =
	/\bsteps\.([A-Za-z0-9_-]+)\.(?:outputs|outcome|conclusion)\b/g
const needsRefPattern = /\bneeds\.([A-Za-z0-9_-]+)\b/g

export type WorkflowRefIssue = {
	file: string
	line: number
	message: string
}

export type WorkflowRefCheckResult = {
	ok: boolean
	issues: Array<WorkflowRefIssue>
}

type Job = {
	needs?: string | Array<string>
	steps?: Array<{ id?: string }>
}

export function checkWorkflowSource(
	file: string,
	source: string,
): Array<WorkflowRefIssue> {
	const lineCounter = new LineCounter()
	const doc = parseDocument(source, { lineCounter })
	if (doc.errors.length) {
		return doc.errors.map((error) => ({
			file,
			line: lineCounter.linePos(error.pos[0]).line,
			message: error.message,
		}))
	}

	// Resolve anchors before comparing ids. A reused step or condition must
	// make sense in each consuming job, even when the source appears only once.
	let jobs: Record<string, Job>
	try {
		jobs = doc.toJS()?.jobs
	} catch (error) {
		return [{ file, line: 1, message: String(error) }]
	}
	if (!jobs || !isMap(doc.get('jobs')))
		return [{ file, line: 1, message: 'Expected a workflow jobs map.' }]

	const issues: Array<WorkflowRefIssue> = []
	const lineOf = (node: Node) => lineCounter.linePos(node.range?.[0] ?? 0).line
	for (const [id, job] of Object.entries(jobs)) {
		const node = doc.getIn(['jobs', id], true)
		if (!isNode(node)) continue
		if (
			!job ||
			typeof job !== 'object' ||
			Array.isArray(job) ||
			(job.steps !== undefined &&
				(!Array.isArray(job.steps) ||
					job.steps.some((step) => !step || typeof step !== 'object')))
		) {
			issues.push({
				file,
				line: lineOf(node),
				message: `Invalid job or steps in "${id}".`,
			})
			continue
		}
		const needs = new Set([job.needs ?? []].flat())
		const steps = new Set(job.steps?.map((step) => step.id))
		for (const needed of needs) {
			if (!Object.hasOwn(jobs, needed)) {
				const declaration = doc.getIn(['jobs', id, 'needs'], true)
				issues.push({
					file,
					line: lineOf(isNode(declaration) ? declaration : node),
					message: `needs: ${needed} references a job id that does not exist in this workflow.`,
				})
			}
		}

		const seen = new Set<Node>()
		function checkRefs(root: Node) {
			if (seen.has(root)) return
			seen.add(root)
			visit(root, {
				Alias(_, alias) {
					const target = alias.resolve(doc)
					if (target) checkRefs(target)
				},
				Scalar(_, scalar) {
					if (typeof scalar.value !== 'string') return
					for (const [, step] of scalar.value.matchAll(stepOutputRefPattern)) {
						if (steps.has(step)) continue
						issues.push({
							file,
							line: lineOf(scalar),
							message: `Step "${step}" does not exist in job "${id}".`,
						})
					}
					for (const [, needed] of scalar.value.matchAll(needsRefPattern)) {
						if (!needed || needs.has(needed)) continue
						issues.push({
							file,
							line: lineOf(scalar),
							message: `needs.${needed} is not declared in job "${id}" needs.`,
						})
					}
				},
			})
		}
		checkRefs(node)
	}
	return issues
}

export async function checkWorkflowRefs(
	cwd: string = process.cwd(),
	workflowDirectory: string = defaultWorkflowDirectory,
): Promise<WorkflowRefCheckResult> {
	const directory = path.join(cwd, workflowDirectory)
	const filenames = (await readdir(directory))
		.filter(
			(filename) => filename.endsWith('.yml') || filename.endsWith('.yaml'),
		)
		.toSorted()
	const issues: Array<WorkflowRefIssue> = []
	for (const filename of filenames) {
		const file = path.join(workflowDirectory, filename)
		const source = await readFile(path.join(cwd, file), 'utf8')
		issues.push(...checkWorkflowSource(file, source))
	}
	return { ok: issues.length === 0, issues }
}

function formatIssue(issue: WorkflowRefIssue) {
	return `${issue.file}:${String(issue.line)}: ${issue.message}`
}

export async function main(cwd: string = process.cwd()): Promise<void> {
	const result = await checkWorkflowRefs(cwd)
	if (result.ok) {
		console.log('Workflow YAML, step references and job references passed.')
	} else {
		console.error(
			[
				`Workflow ref check failed (${String(result.issues.length)} issue(s)).`,
				'GitHub resolves unknown step and job ids to empty strings instead of failing the workflow.',
				'',
				...result.issues.map(formatIssue),
			].join('\n'),
		)
		process.exitCode = 1
	}

	const contractDrift = await checkDeployWorkflowContractDrift(cwd)
	if (contractDrift.ok) {
		console.log(
			`Deploy workflow contract ok: EXPECTED_DEPLOY_WORKFLOW_CONTRACT=${String(contractDrift.version)}.`,
		)
	} else {
		console.error(contractDrift.message)
		process.exitCode = 1
	}

	const versionBump = await checkServerJsonVersionBump({ cwd })
	if (versionBump.ok) {
		console.log(versionBump.message)
		return
	}
	console.error(versionBump.message)
	process.exitCode = 1
}

if (isExecutedDirectly(import.meta.url)) {
	await main()
}
