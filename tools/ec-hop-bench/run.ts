#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import {
	benchmarkClient,
	compare,
	report,
	reportRun,
	runBenchmark,
	type Benchmark,
} from './bench.ts'

const usage = `Usage:
  ec-hop-bench run --origin <url> --context <name> --package <@scope/name> [--org <slug>] [--cloud] [--writes] [--reps 5] --out <file.json>
  ec-hop-bench compare <before.json> <after.json> [--tolerance 0.2]
  ec-hop-bench report --org <slug> (--since <ISO timestamp> | --run <id>) [--origin <url>]

Set KODY_API_TOKEN for run and report. Use --writes only against local or PR preview origins.
Package export fixture setup: docs/contributing/execution-context-performance.md.`

async function main() {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			origin: { type: 'string' },
			context: { type: 'string' },
			package: { type: 'string' },
			org: { type: 'string' },
			cloud: { type: 'boolean' },
			writes: { type: 'boolean' },
			reps: { type: 'string', default: '5' },
			out: { type: 'string' },
			tolerance: { type: 'string', default: '0.2' },
			since: { type: 'string' },
			run: { type: 'string' },
			help: { type: 'boolean' },
		},
	})
	const [command, beforePath, afterPath] = positionals
	if (values.help || !command) {
		console.log(usage)
		return
	}
	if (command === 'compare') {
		const tolerance = Number(values.tolerance)
		if (
			!beforePath ||
			!afterPath ||
			positionals.length !== 3 ||
			!Number.isFinite(tolerance) ||
			tolerance < 0
		) {
			throw new Error(
				'Pass before.json and after.json with a non-negative tolerance fraction.',
			)
		}
		const read = async (path: string) => {
			const data = JSON.parse(await readFile(path, 'utf8')) as Benchmark
			if (data.version !== 1 || !Array.isArray(data.rows) || !data.rows.length)
				throw new Error('Expected a benchmark v1 JSON file with rows.')
			return data
		}
		const [before, after] = await Promise.all([
			read(beforePath),
			read(afterPath),
		])
		const { markdown, regressions } = compare(before, after, tolerance)
		console.log(markdown)
		if (regressions.length) {
			console.error(regressions.join('\n'))
			process.exitCode = 1
		}
		return
	}
	if (positionals.length !== 1 || (command !== 'run' && command !== 'report'))
		throw new Error(usage)
	const token = process.env.KODY_API_TOKEN
	if (!token) throw new Error('Set KODY_API_TOKEN for the target origin.')
	const client = benchmarkClient({
		origin:
			values.origin ?? process.env.KODY_API_URL ?? 'https://api.kody.codes',
		token,
		org: values.org,
	})
	if (command === 'report') {
		if (values.org && values.run && !values.since) {
			console.error(
				'Private operation names may follow. Do not share this output.',
			)
			console.log(JSON.stringify(await reportRun(client, values.run), null, 2))
			return
		}
		if (
			!values.org ||
			values.run ||
			!values.since ||
			Number.isNaN(Date.parse(values.since))
		) {
			throw new Error(
				'Report requires --org and exactly one of --since or --run.',
			)
		}
		console.error('Private job names may follow. Do not share this output.')
		console.log(
			JSON.stringify(
				await report(client, new Date(values.since).toISOString()),
				null,
				2,
			),
		)
		return
	}
	const reps = Number(values.reps)
	if (
		!values.origin ||
		!values.context ||
		!values.package ||
		!values.out ||
		!Number.isSafeInteger(reps) ||
		reps < 1
	) {
		throw new Error(usage)
	}
	const result = await runBenchmark({
		client,
		context: values.context,
		packageName: values.package,
		cloud: values.cloud ?? false,
		writes: values.writes ?? false,
		reps,
	})
	await writeFile(values.out, `${JSON.stringify(result, null, 2)}\n`)
}

await main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : String(error))
	process.exitCode = 1
})
