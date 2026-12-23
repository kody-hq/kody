const assert = require('node:assert/strict')
const test = require('node:test')
const {
	allowShellMedia,
	requestedCapture,
	shellMediaGranted,
} = require('../shell-media.cjs')

function prefs(statuses, answers = {}) {
	const asked = []
	return {
		asked,
		getMediaAccessStatus: (kind) => statuses[kind],
		askForMediaAccess: async (kind) => {
			asked.push(kind)
			return answers[kind] ?? false
		},
	}
}
const camera = { isMainFrame: true, mediaTypes: ['video', 'audio'] }

test('only audio and video capture counts as a shell media request', () => {
	assert.deepEqual(requestedCapture(camera), ['video', 'audio'])
	assert.equal(requestedCapture({ mediaTypes: [] }), null)
	assert.equal(requestedCapture({}), null)
	assert.equal(requestedCapture({ mediaTypes: ['video', 'screen'] }), null)
})

test('denies frames that are not the Kody shell top frame', async () => {
	const systemPreferences = prefs({ camera: 'granted', microphone: 'granted' })
	const base = { platform: 'darwin', systemPreferences }
	assert.equal(
		await allowShellMedia({ ...base, details: camera, isShellPage: false }),
		false,
	)
	assert.equal(
		await allowShellMedia({
			...base,
			details: { ...camera, isMainFrame: false },
			isShellPage: true,
		}),
		false,
	)
	assert.equal(
		await allowShellMedia({ ...base, details: camera, isShellPage: true }),
		true,
	)
})

test('asks macOS for each device that is not decided yet', async () => {
	const systemPreferences = prefs(
		{ camera: 'not-determined', microphone: 'granted' },
		{ camera: true },
	)
	assert.equal(
		await allowShellMedia({
			details: camera,
			isShellPage: true,
			platform: 'darwin',
			systemPreferences,
		}),
		true,
	)
	assert.deepEqual(systemPreferences.asked, ['camera'])
})

test('a macOS denial denies the page without asking again', async () => {
	const systemPreferences = prefs({ camera: 'denied', microphone: 'granted' })
	assert.equal(
		await allowShellMedia({
			details: camera,
			isShellPage: true,
			platform: 'darwin',
			systemPreferences,
		}),
		false,
	)
	assert.deepEqual(systemPreferences.asked, [])
})

test('other platforms have no app-level system prompt', async () => {
	assert.equal(
		await allowShellMedia({
			details: { isMainFrame: true, mediaTypes: ['audio'] },
			isShellPage: true,
			platform: 'linux',
		}),
		true,
	)
})

test('denies when the page changes while macOS asks', async () => {
	const systemPreferences = prefs(
		{ camera: 'not-determined', microphone: 'not-determined' },
		{ camera: true, microphone: true },
	)
	assert.equal(
		await allowShellMedia({
			details: camera,
			isShellPage: true,
			stillShellPage: () => false,
			platform: 'darwin',
			systemPreferences,
		}),
		false,
	)
	assert.deepEqual(systemPreferences.asked, ['camera'])
})

test('permission checks report the macOS state', () => {
	const systemPreferences = prefs({ camera: 'denied', microphone: 'granted' })
	const check = (mediaType) =>
		shellMediaGranted({ mediaType, platform: 'darwin', systemPreferences })
	assert.equal(check('video'), false)
	assert.equal(check('audio'), true)
	assert.equal(check('unknown'), true)
	assert.equal(
		shellMediaGranted({ mediaType: 'video', platform: 'linux' }),
		true,
	)
})
