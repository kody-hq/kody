import { afterEach, expect, test, vi } from 'vitest'
import { preparePublicPresentation } from './presentation-compute.ts'

const { redactPresentationTimeline, originRedactPresentationTimeline } =
	vi.hoisted(() => ({
		redactPresentationTimeline: vi.fn(),
		originRedactPresentationTimeline: vi.fn(),
	}))

vi.mock('#worker/app-compute-binding.ts', () => ({
	appCompute: () => ({ redactPresentationTimeline }),
}))

vi.mock('./origin-engine-loader.ts', () => ({
	presentationEngine: () => ({
		redactPresentationTimeline: originRedactPresentationTimeline,
	}),
}))

afterEach(() => {
	vi.unstubAllGlobals()
	redactPresentationTimeline.mockReset()
	originRedactPresentationTimeline.mockReset()
})

const slideId = '918ee113-0673-4bae-9661-2a53c5587943'
const content = JSON.stringify({
	version: 1,
	slides: [{ id: slideId, title: 'Welcome', html: '', notes: 'Private slide' }],
	timelineHtml:
		'<script type="application/hyperframes-slideshow+json">{}</script>',
})

test('the front sends only inline timeline HTML to compute', async () => {
	vi.stubGlobal('__KODY_APP_FRONT__', true)
	redactPresentationTimeline.mockResolvedValue({
		ok: true,
		value: '<p>Public</p>',
	})
	expect(
		JSON.parse(await preparePublicPresentation(content, { score: 1 })),
	).toEqual({
		version: 1,
		audienceData: { score: 1 },
		timelineHtml: '<p>Public</p>',
		slides: [{ id: slideId, title: 'Welcome', html: '' }],
	})
	expect(redactPresentationTimeline.mock.calls).toEqual([
		[JSON.parse(content).timelineHtml],
	])
})

test('the front does not return an unredacted timeline if compute denies it', async () => {
	vi.stubGlobal('__KODY_APP_FRONT__', true)
	redactPresentationTimeline.mockResolvedValue({
		ok: false,
		message: 'The presentation timeline manifest is incomplete.',
	})
	await expect(preparePublicPresentation(content)).rejects.toThrow(
		'The presentation timeline manifest is incomplete.',
	)
})

test('origin production routes timeline redaction to the presentation-engine isolate', async () => {
	vi.stubGlobal('__KODY_ORIGIN_ENGINE_LOADER__', true)
	originRedactPresentationTimeline.mockResolvedValue({
		ok: true,
		value: '<p>Origin Public</p>',
	})
	expect(
		JSON.parse(await preparePublicPresentation(content, { score: 2 })),
	).toEqual({
		version: 1,
		audienceData: { score: 2 },
		timelineHtml: '<p>Origin Public</p>',
		slides: [{ id: slideId, title: 'Welcome', html: '' }],
	})
	expect(originRedactPresentationTimeline.mock.calls).toEqual([
		[JSON.parse(content).timelineHtml],
	])
})
