import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'

const root = 'experiments/tokenami/.local'
const names = (phase) =>
	readdirSync(join(root, phase)).filter((name) => name.endsWith('.png'))
const images = [...new Set([...names('emotion'), ...names('tokenami')])].sort()
const result = []
for (const name of images) {
	const [before, after] = ['emotion', 'tokenami'].map((phase) => {
		if (!names(phase).includes(name)) return null
		return PNG.sync.read(readFileSync(join(root, phase, name)))
	})
	if (!before || !after) {
		result.push({ name, missing: before ? 'tokenami' : 'emotion' })
		continue
	}
	const width = Math.max(before.width, after.width)
	const height = Math.max(before.height, after.height)
	const diff = new PNG({ width, height })
	let changed = 0
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const a = 4 * (y * before.width + x)
			const b = 4 * (y * after.width + x)
			const pixel = 4 * (y * width + x)
			const both =
				x < Math.min(before.width, after.width) &&
				y < Math.min(before.height, after.height)
			const same =
				both && before.data.readUInt32BE(a) === after.data.readUInt32BE(b)
			if (!same) changed++
			diff.data.set(same ? [225, 225, 225, 255] : [230, 60, 40, 255], pixel)
		}
	}
	if (changed) writeFileSync(join(root, `diff-${name}`), PNG.sync.write(diff))
	result.push({
		name,
		before: [before.width, before.height],
		after: [after.width, after.height],
		changed,
		total: width * height,
		percent: (100 * changed) / (width * height),
	})
}
writeFileSync(
	join(root, 'pixel-diffs.json'),
	JSON.stringify(result, null, 2) + '\n',
)
console.table(result)
