import { spawnSync } from 'node:child_process'
import {
	mkdirSync,
	openSync,
	closeSync,
	readFileSync,
	readdirSync,
	writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const [label] = process.argv.slice(2)
if (!['emotion', 'tokenami'].includes(label))
	throw new Error('Pass emotion or tokenami')
const output = 'experiments/tokenami/.local'
mkdirSync(output, { recursive: true })
const times = []
for (let run = 1; run <= 3; run++) {
	const file = join(output, `${label}-build-${run}.log`)
	const log = openSync(file, 'w')
	const start = performance.now()
	const result = spawnSync('npm', ['run', 'build'], {
		stdio: ['ignore', log, log],
	})
	closeSync(log)
	if (result.status !== 0) throw new Error(`Build failed; see ${file}`)
	times.push((performance.now() - start) / 1000)
	console.log(`Build ${run}: ${times.at(-1).toFixed(2)}s`)
}

function files(directory) {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name)
		return entry.isDirectory() ? files(path) : [path]
	})
}

function sizes(paths) {
	return paths.reduce(
		(total, path) => {
			const content = readFileSync(path)
			total.raw += content.length
			total.gzip += gzipSync(content).length
			return total
		},
		{ count: paths.length, raw: 0, gzip: 0 },
	)
}

const client = files('dist/client')
const js = client.filter((path) => /\.(?:m?js)$/.test(path))
const server = files('dist/server').filter((path) =>
	/\.(?:m?js|wasm)$/.test(path),
)
const runtimeChunks = (name) =>
	js.filter((path) => {
		try {
			return JSON.parse(readFileSync(`${path}.map`, 'utf8')).sources.some(
				(source) => source.includes(`/node_modules/${name}/`),
			)
		} catch (error) {
			if (error.code === 'ENOENT') return false
			throw error
		}
	})

const result = {
	times,
	medianSeconds: times.toSorted((a, b) => a - b)[1],
	css: sizes(client.filter((path) => path.endsWith('.css'))),
	clientJs: sizes(js),
	workerJsAndWasm: sizes(server),
	emotionContainingChunks: sizes(runtimeChunks('@emotion/react')),
	tokenamiContainingChunks: sizes(runtimeChunks('@tokenami/css')),
}
writeFileSync(
	join(output, `${label}-build.json`),
	JSON.stringify(result, null, 2) + '\n',
)
console.log(result)
