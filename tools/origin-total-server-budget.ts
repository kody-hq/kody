import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import {
	attributeGeneratedBytes,
	formatAttributedSources,
	type AttributedSourceBytes,
} from './startup-bundle-attribution.ts'

const serverModulePattern = /\.(?:js|mjs|cjs)$/

type OriginServerModuleFile = {
	relPath: string
	fullPath: string
	bytes: number
}

export type OriginServerModulesMeasurement = {
	totalBytes: number
	moduleCount: number
	modules: Array<OriginServerModuleFile>
}

export type OriginTotalServerBudgetResult = {
	totalBytes: number
	moduleCount: number
	maxBytes: number
}

async function collectOriginServerModules(
	rootDir: string,
	currentDir: string,
): Promise<Array<OriginServerModuleFile>> {
	const entries = await readdir(currentDir, { withFileTypes: true })
	const results = await Promise.all(
		entries.map(async (entry) => {
			const fullPath = path.join(currentDir, entry.name)
			if (entry.isDirectory()) {
				return collectOriginServerModules(rootDir, fullPath)
			}
			if (!entry.isFile() || !serverModulePattern.test(entry.name)) {
				return []
			}
			const { size } = await stat(fullPath)
			return [
				{
					relPath: path.relative(rootDir, fullPath).replaceAll('\\', '/'),
					fullPath,
					bytes: size,
				},
			]
		}),
	)
	return results.flat()
}

export async function measureOriginServerModules(
	serverDir: string,
): Promise<OriginServerModulesMeasurement> {
	const modules = (await collectOriginServerModules(serverDir, serverDir)).sort(
		(left, right) => left.relPath.localeCompare(right.relPath),
	)
	const totalBytes = modules.reduce((sum, item) => sum + item.bytes, 0)
	return {
		totalBytes,
		moduleCount: modules.length,
		modules,
	}
}

async function attributeOriginServerModules(
	modules: ReadonlyArray<OriginServerModuleFile>,
): Promise<Array<AttributedSourceBytes>> {
	const totals = new Map<string, number>()
	await Promise.all(
		modules.map(async (module) => {
			const mapPath = `${module.fullPath}.map`
			let sourceMapText: string | null = null
			try {
				sourceMapText = await readFile(mapPath, 'utf8')
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
			}
			if (!sourceMapText) {
				totals.set(
					module.relPath,
					(totals.get(module.relPath) ?? 0) + module.bytes,
				)
				return
			}
			const generated = await readFile(module.fullPath, 'utf8')
			for (const entry of attributeGeneratedBytes(generated, sourceMapText)) {
				if (entry.bytes <= 0) continue
				totals.set(entry.source, (totals.get(entry.source) ?? 0) + entry.bytes)
			}
		}),
	)
	return [...totals.entries()]
		.map(([source, bytes]) => ({ source, bytes }))
		.sort(
			(left, right) =>
				right.bytes - left.bytes || left.source.localeCompare(right.source),
		)
}

export async function checkOriginTotalServerBudget({
	serverDir,
	maxBytes,
	topLimit = 25,
}: {
	serverDir: string
	maxBytes: number
	topLimit?: number
}): Promise<OriginTotalServerBudgetResult> {
	const measurement = await measureOriginServerModules(serverDir)
	if (measurement.totalBytes <= maxBytes) {
		return {
			totalBytes: measurement.totalBytes,
			moduleCount: measurement.moduleCount,
			maxBytes,
		}
	}
	const overage = measurement.totalBytes - maxBytes
	const contributors = await attributeOriginServerModules(measurement.modules)
	const formattedContributors = formatAttributedSources(contributors, topLimit)
	const largestModules = [...measurement.modules]
		.sort(
			(left, right) =>
				right.bytes - left.bytes || left.relPath.localeCompare(right.relPath),
		)
		.slice(0, 10)
		.map(
			(module) =>
				`  ${module.bytes.toLocaleString('en-US').padStart(10)}  ${module.relPath}`,
		)
		.join('\n')
	throw new Error(
		`origin total dist/server JS modules (${measurement.totalBytes.toLocaleString('en-US')} bytes across ${String(measurement.moduleCount)} modules) ` +
			`exceeded the ${maxBytes.toLocaleString('en-US')}-byte budget by ${overage.toLocaleString('en-US')} bytes.\n` +
			`workerd retains every uploaded server module's source on the isolate heap, including lazy import() chunks.\n` +
			`Largest attributed source contributors:\n${formattedContributors}\n` +
			`Largest dist/server chunks:\n${largestModules}\n` +
			`Move heavy server-only dependencies into a Worker Loader isolate or keep browser-only modules out of SSR, ` +
			`or if the increase is intentional, update originTotalServerBytes in tools/worker-startup-bundle-budget.json ` +
			`and record the measurement in tools/worker-startup-bundle-notes.md.`,
	)
}
