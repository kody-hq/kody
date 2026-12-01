import { execFileSync } from 'node:child_process'
import process from 'node:process'
import {
	parseModule,
	walkAst,
} from '#worker/credentials/module-placeholder-scan.ts'
import {
	credentialScanMaxAstNodes,
	planCredentialTreeScan,
	scanCredentialTreeChunk,
} from '#worker/repo/credential-pattern-check.ts'
import { isExecutedDirectly } from './node-runtime.ts'

const KiB = 1024
export const benchSizes = [250 * KiB, 1024 * KiB, 2048 * KiB, 4096 * KiB]

/** A generated server module of about `bytes` bytes that fills credentials. */
export function generateServerModule(bytes: number): string {
	const parts: Array<string> = []
	let size = 0
	for (let index = 0; size < bytes; index++) {
		const part = `export async function handler${index}(input: { id: string }) {
	const response = await fetch('https://api.example.com/items/' + input.id, {
		headers: { authorization: 'Bearer {{secret:api-token-${index % 5}}}' },
	})
	const data = { id: input.id, index: ${index}, tags: ['a', 'b', 'c'], nested: { value: ${index} * 2 } }
	return { status: response.status, data }
}
`
		parts.push(part)
		size += Buffer.byteLength(part)
	}
	return parts.join('')
}

function benchFiles(bytes: number): Record<string, string> {
	return {
		'package.json': JSON.stringify({
			name: '@bench/credential-scan-bench',
			exports: { '.': './src/index.ts' },
			kody: { id: 'credential-scan-bench', description: 'Scan benchmark.' },
		}),
		'src/index.ts': generateServerModule(bytes),
	}
}

type Phase = 'parse' | 'scan'

type PhaseResult = {
	bytes: number
	phase: Phase
	cpuMs: number
	wallMs: number
	/** Peak resident memory of the whole process, the closest to an isolate's heap. */
	peakRssMiB: number
	/** `parse` phase: CPU of the node-count walk after the parse. */
	countWalkCpuMs: number | null
	astNodes: number | null
	chunks: number | null
	refused: string | null
}

async function runPhase(bytes: number, phase: Phase): Promise<PhaseResult> {
	const files = benchFiles(bytes)
	// Load the parser before timing so every phase measures warm parses only.
	await parseModule('export {}')
	const cpuStart = process.cpuUsage()
	const wallStart = performance.now()
	let countWalkCpuMs: number | null = null
	let astNodes: number | null = null
	let chunks: number | null = null
	let refused: string | null = null
	if (phase === 'parse') {
		const ast = await parseModule(files['src/index.ts']!)
		if (!ast) throw new Error('Generated module did not parse.')
		const walkStart = process.cpuUsage()
		let count = 0
		walkAst(ast, () => {
			count++
		})
		astNodes = count
		const walk = process.cpuUsage(walkStart)
		countWalkCpuMs = Math.round((walk.user + walk.system) / 1000)
	} else {
		const plan = await planCredentialTreeScan(files, credentialScanMaxAstNodes)
		if ('sizeLimitMessage' in plan) {
			refused = plan.sizeLimitMessage
		} else {
			const views = plan.full
				? ([
						['stamp', plan.stamp],
						['full', plan.full],
					] as const)
				: ([['stamp', plan.stamp]] as const)
			chunks = 0
			for (const [view, viewPlan] of views) {
				for (const visit of viewPlan.chunks) {
					chunks++
					await scanCredentialTreeChunk(files, {
						view,
						modulePaths: viewPlan.modulePaths,
						serverPaths: viewPlan.serverPaths,
						visit,
						fetchBodies: view === 'full' || plan.full == null,
					})
				}
			}
		}
	}
	const cpu = process.cpuUsage(cpuStart)
	const wallMs = performance.now() - wallStart
	const cpuMs = Math.round((cpu.user + cpu.system) / 1000)
	return {
		bytes,
		phase,
		cpuMs: countWalkCpuMs == null ? cpuMs : cpuMs - countWalkCpuMs,
		wallMs: Math.round(wallMs),
		peakRssMiB: round1(process.resourceUsage().maxRSS / 1024),
		countWalkCpuMs,
		astNodes,
		chunks,
		refused,
	}
}

function round1(value: number) {
	return Math.round(value * 10) / 10
}

function runInChild(bytes: number, phase: Phase): PhaseResult {
	const output = execFileSync(
		process.execPath,
		[import.meta.filename, '--child', String(bytes), phase],
		{ encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
	)
	return JSON.parse(output.trim().split('\n').at(-1)!) as PhaseResult
}

function formatTable(
	results: Array<{ parse: PhaseResult; scan: PhaseResult }>,
) {
	const lines = [
		'| Module | AST nodes | Parse CPU ms | Node count walk CPU ms | Credential scan CPU ms | Scan walk CPU ms (estimate: scan minus four parses) | Scan wall ms | Scan peak RSS MiB |',
		'| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
	]
	for (const { parse, scan } of results) {
		const label = `${Math.round(parse.bytes / KiB)} KiB`
		const scanCpu = scan.refused
			? `${scan.cpuMs} (refused)`
			: String(scan.cpuMs)
		lines.push(
			`| ${label} | ${parse.astNodes} | ${parse.cpuMs} | ${parse.countWalkCpuMs} | ${scanCpu} | ${scan.refused ? 'none' : Math.max(0, scan.cpuMs - 4 * parse.cpuMs)} | ${scan.wallMs} | ${scan.peakRssMiB} |`,
		)
	}
	return lines.join('\n')
}

async function main() {
	const [flag, bytesArg, phaseArg] = process.argv.slice(2)
	if (flag === '--child') {
		const result = await runPhase(Number(bytesArg), phaseArg as Phase)
		console.log(JSON.stringify(result))
		return
	}
	const results = benchSizes.map((bytes) => ({
		parse: runInChild(bytes, 'parse'),
		scan: runInChild(bytes, 'scan'),
	}))
	console.log(formatTable(results))
}

if (isExecutedDirectly(import.meta.url)) {
	await main()
}
