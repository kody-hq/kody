export const htmlPreviewMaxBytes = 65_536
export const htmlTimelineMaxBytes = 16 * 1024 * 1024

export const htmlPreviewPath = (orgSlug: string) =>
	`/html-preview/${encodeURIComponent(orgSlug)}`

export const htmlPreviewCsp = [
	"default-src 'none'",
	"script-src 'unsafe-inline'",
	"style-src 'unsafe-inline'",
	'img-src data: blob:',
	'font-src data:',
	'media-src data: blob:',
	"connect-src 'none'",
	"frame-src 'none'",
	"worker-src 'none'",
	"object-src 'none'",
	"base-uri 'none'",
	"form-action 'none'",
	"frame-ancestors 'self'",
	'sandbox allow-scripts',
].join('; ')

export const htmlPreviewPermissions =
	'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(), display-capture=(), fullscreen=(), payment=(), usb=(), serial=(), hid=()'

const htmlTimelineBridge = `<style>
	[data-kody-timeline-inactive] { opacity: 0 !important; pointer-events: none !important; }
</style><script>
		let target;
		let rendered;
		let animation;
		function render(time) {
			const timeline = window.__deckTimeline ?? window.__timelines?.deck
			timeline?.pause(time)
			const composition = document.querySelector('[data-composition-id][data-width][data-height]')
			for (const scene of composition?.children ?? []) {
				if (!scene.matches('[data-composition-id][data-start][data-duration]')) continue
				const start = Number(scene.dataset.start)
				const duration = Number(scene.dataset.duration)
				scene.toggleAttribute('data-kody-timeline-inactive', time < start || time >= start + duration)
			}
			rendered = time
		}
		addEventListener('message', (event) => {
			const time = event.data?.time
			if (event.source !== parent || event.data?.type !== 'kody-timeline-seek' ||
				typeof time !== 'number' || !Number.isFinite(time) || time < 0) return
			if (target === time) return
			const previousTarget = target
			target = time
			document.fonts.ready.then(() => {
				if (target !== time) return
				cancelAnimationFrame(animation)
				if (rendered === undefined || previousTarget >= time ||
					matchMedia('(prefers-reduced-motion: reduce)').matches) {
					render(time)
					return
				}
				const composition = document.querySelector('[data-composition-id][data-width][data-height]')
				const scene = Array.from(composition?.children ?? []).find((child) => {
					const start = Number(child.dataset.start)
					return start <= time && time < start + Number(child.dataset.duration)
				})
				const sceneStart = Number(scene?.dataset.start ?? 0)
				const start = Math.max(rendered, sceneStart, time - 6)
				const startedAt = performance.now()
				function play(now) {
					const current = Math.min(time, start + (now - startedAt) / 1000)
					render(current)
					if (current < time) animation = requestAnimationFrame(play)
				}
				animation = requestAnimationFrame(play)
			})
		})
	</script>`

/** The wrapper contains no untrusted executable markup. Its frame-src policy also
 * constrains navigations of the inner frame, including window.location changes. */
export function htmlPreviewBootstrap(origin: string) {
	const trustedOrigin = JSON.stringify(origin).replaceAll('<', '\\u003c')
	const timelineBridge = JSON.stringify(htmlTimelineBridge).replaceAll(
		'<',
		'\\u003c',
	)
	return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0;background:white}</style></head><body><iframe title="Interactive HTML document" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe><script>
	const frame = document.querySelector('iframe');
	let time;
	let viewport;
	function fit() {
		if (!viewport) {
			frame.removeAttribute('style');
			return;
		}
		const {width, height} = viewport;
		const scale = Math.min(innerWidth / width, innerHeight / height);
		Object.assign(frame.style, {
			position: 'absolute', width: width + 'px', height: height + 'px',
			left: '50%', top: '50%', transform: 'translate(-50%, -50%) scale(' + scale + ')'
		});
	}
	addEventListener('resize', fit);
	function seek() {
		if (time !== undefined)
			frame.contentWindow.postMessage({ type: 'kody-timeline-seek', time }, '*');
	}
	frame.addEventListener('load', seek);
	addEventListener('message', (event) => {
		if (event.source !== parent || event.origin !== ${trustedOrigin}) return;
		const data = event.data;
		if (data?.type === 'kody-timeline-seek') {
			if (typeof data.time !== 'number' || !Number.isFinite(data.time) || data.time < 0) return;
			time = data.time;
			seek();
			return;
		}
		if (data?.type !== 'kody-html-preview' || typeof data.content !== 'string' ||
			new TextEncoder().encode(data.content).byteLength >
			(data.timeline === true ? ${htmlTimelineMaxBytes} : ${htmlPreviewMaxBytes})) return;
		const size = data.viewport;
		viewport = data.timeline === true && Number.isInteger(size?.width) && Number.isInteger(size?.height) &&
			size.width > 0 && size.width <= 8192 && size.height > 0 && size.height <= 8192 ? size : undefined;
		fit();
		frame.srcdoc = data.content + (data.timeline === true ? ${timelineBridge} : '');
	});
</script></body></html>`
}
