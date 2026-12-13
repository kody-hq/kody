const presenterPolicy = [
	"default-src 'none'",
	"script-src 'unsafe-inline'",
	"style-src 'unsafe-inline'",
	'frame-src about: blob: data:',
	'img-src data: blob:',
	'font-src data:',
	'media-src data: blob:',
	"base-uri 'none'",
	"form-action 'none'",
].join('; ')

export const hyperframesPresenterCsp =
	presenterPolicy + "; frame-ancestors 'self'"

const slideshowStyle = `
	hyperframes-slideshow{display:block;position:relative;height:100%;width:100%}
	hyperframes-player{position:absolute;inset:0}
	[data-hf-nav-cluster] {display:none!important}
`

const hostBody = `<style>
	html,body{margin:0;height:100%;overflow:hidden;background:var(--color-background);color:var(--color-text);font-family:var(--font-family)}
	${slideshowStyle}
</style><body><script>
	let host;
	let position;
	let activePosition;
	let positionReached = false;
	let reportedPosition;
	let mediaSettings;
	let lastMedia;
	let lastMediaAt = 0;
	let remoteMedia;
	let remoteReceivedAt = 0;
	let deckData;
	let appliedData;
	let dataDocument;
	let readyPosition;
	let settledPosition;
	function applyDeckData(player) {
		const doc = player.iframeElement?.contentDocument;
		const view = doc?.defaultView;
		if (!view?.kodyPresentationData || (appliedData === deckData && dataDocument === doc)) return;
		const values = view.kodyPresentationData;
		for (const name of Object.keys(values)) delete values[name];
		Object.assign(values, deckData);
		appliedData = deckData;
		dataDocument = doc;
		view.dispatchEvent(new view.Event('kody-presentation-data'));
		for (const frame of doc.querySelectorAll('iframe[data-kody-slide]')) {
			const scene = frame.contentDocument?.defaultView;
			if (scene) scene.dispatchEvent(new scene.Event('kody-presentation-data'));
		}
	}
	function configureMedia(data) {
		if (mediaSettings?.remote !== data.remote) {
			remoteMedia = data.remote;
			remoteReceivedAt = performance.now() - (data.elapsed ?? 0);
		}
		mediaSettings = data;
	}
	function applyTheme(theme) {
		for (const [key, value] of Object.entries(theme ?? {})) {
			if (/^--(?:color|font)-[a-z-]+$/.test(key) && typeof value === 'string')
				document.documentElement.style.setProperty(key, value);
		}
	}
	addEventListener('message', (event) => {
		if (event.source !== parent) return;
		const data = event.data;
		if (data?.type === 'theme') {
			applyTheme(data.theme);
			return;
		}
		if (data?.type === 'media') { configureMedia(data); return; }
		if (data?.type === 'deck-data') { deckData = data.values; return; }
		if (data?.type === 'position' && Number.isInteger(data.index) && Number.isInteger(data.fragment)) {
			position = data;
			return;
		}
		if (host || data?.type !== 'composition' || typeof data.html !== 'string') return;
		applyTheme(data.theme);
		host = document.createElement('hyperframes-slideshow');
		host.setAttribute('mode', 'audience');
		position ??= data;
		deckData ??= data.deckData;
		if (!mediaSettings && data.media) configureMedia(data.media);
		const player = document.createElement('hyperframes-player');
		if (!data.thumbnail) player.setAttribute('interactive', '');
		if (mediaSettings?.muted !== false) player.setAttribute('muted', '');
		player.setAttribute('srcdoc', data.html);
		const manifest = document.createElement('script');
		manifest.type = 'application/hyperframes-slideshow+json';
		manifest.textContent = JSON.stringify(data.manifest);
		host.append(player, manifest);
		if (data.staticFrame) {
			// Static captures should seek directly instead of activating deck code
			// that detects the live slideshow and animates between seeks.
			const surface = document.createElement('div');
			surface.style.height = '100%';
			const root = surface.attachShadow({ mode: 'open' });
			const style = document.createElement('style');
			style.textContent = ${JSON.stringify(slideshowStyle)};
			root.append(style, host);
			document.body.append(surface);
		} else document.body.append(host);
		const timer = setInterval(() => {
			const controller = host.controller;
			if (!controller) return;
			if (position) {
				const target = position;
				position = undefined;
				activePosition = target;
				positionReached = false;
				if (controller.position.slideIndex !== target.index) controller.goToSlide(target.index);
				const delta = target.fragment - controller.position.fragmentIndex;
				for (let i = 0; i < Math.abs(delta); i++) {
					if (delta > 0) controller.next();
					else controller.prev();
				}
			}
			const { slideIndex, fragmentIndex } = controller.position;
			if (activePosition && (slideIndex !== activePosition.index || fragmentIndex !== activePosition.fragment)) {
				if (activePosition.locked || !positionReached) position = activePosition;
				else {
					const key = slideIndex + ':' + fragmentIndex;
					if (reportedPosition !== key) {
						reportedPosition = key;
						parent.postMessage({ type: 'hyperframes-position', index: slideIndex, fragment: fragmentIndex, fromSlideId: activePosition.slideId, fromRevealId: activePosition.revealId }, '*');
					}
				}
			} else {
				positionReached = Boolean(activePosition);
				reportedPosition = undefined;
			}
			const doc = player.iframeElement?.contentDocument;
			const slide = doc?.querySelectorAll('iframe[data-kody-slide]')[controller.position.slideIndex];
			for (const view of [doc?.defaultView, slide?.contentDocument?.defaultView]) {
				if (!view || view.document.readyState === 'loading' || !activePosition?.slideId || view.kodyPresentationPosition?.slideId === activePosition.slideId &&
					view.kodyPresentationPosition?.revealId === activePosition.revealId &&
					view.kodyPresentationPosition?.index === activePosition.index &&
					view.kodyPresentationPosition?.fragment === activePosition.fragment) continue;
				const { slideId, revealId, index, fragment } = activePosition;
				view.kodyPresentationPosition = Object.freeze({ slideId, revealId, index, fragment });
				view.dispatchEvent(new view.Event('kody-presentation-position'));
			}
			applyDeckData(player);
			if (data.reportFrameReady && activePosition?.revealId &&
				activePosition.index === slideIndex && activePosition.fragment === fragmentIndex &&
				readyPosition !== activePosition && doc?.readyState === 'complete' &&
				doc.fonts?.status !== 'loading' && (!slide || (
					slide.contentDocument?.readyState === 'complete' && slide.contentDocument.fonts?.status !== 'loading'
				))) {
				if (data.staticFrame && (!player.ready || !player.assetsReady || !player.painted)) return;
				if (settledPosition === activePosition) {
					readyPosition = activePosition;
					const capturedPosition = readyPosition;
					const report = () => {
						if (capturedPosition === activePosition)
							parent.postMessage({ type: 'hyperframes-frame-ready', revealId: capturedPosition.revealId }, '*');
					};
					if (data.staticFrame) requestAnimationFrame(() => requestAnimationFrame(report));
					else report();
				} else {
					if (data.staticFrame) {
						const time = controller.currentSlide?.fragments[fragmentIndex];
						if (!Number.isFinite(time)) return;
						const renderer = doc.defaultView?.__player;
						if (!renderer?.renderSeek) return;
						// Commit an exact render frame instead of waiting for playback to seek.
						renderer.renderSeek(time);
					}
					settledPosition = activePosition;
				}
			}
			if (!mediaSettings) return;
			const clips = host.mediaEntries?.() ?? [];
			if (slide?.contentDocument) {
				const elements = slide.contentDocument.querySelectorAll('video,audio');
				elements.forEach((el, index) => clips.push({ el, key: slide.dataset.kodySlide + ':' + (el.id || index) }));
			}
			clips.splice(16);
			for (const { el } of clips) {
				el.muted = data.thumbnail || mediaSettings.muted || el.defaultMuted;
				if (data.thumbnail && !el.paused) el.pause();
			}
			if (remoteMedia) {
				const now = performance.now();
				for (const { key, el } of clips) {
					const target = remoteMedia.find((clip) => clip.key === key);
					if (!target || el.readyState < 1) continue;
					const time = target.time + (target.paused ? 0 : Math.max(0, now - remoteReceivedAt) / 1000 * target.rate);
					if (Math.abs(el.currentTime - time) > (target.paused ? 0.08 : 0.5))
						el.currentTime = Number.isFinite(el.duration) ? Math.min(el.duration, time) : time;
					el.playbackRate = target.rate;
					if (target.paused && !el.paused) el.pause();
					if (!target.paused && el.paused && !el.ended) void el.play().catch(() => {});
				}
			}
			const now = performance.now();
			if (mediaSettings.report && now - lastMediaAt >= 500) {
				lastMediaAt = now;
				const media = clips.filter(({ key, el }) => key.length <= 256 && Number.isFinite(el.currentTime))
					.map(({ key, el }) => ({ key, time: el.currentTime, paused: el.paused, rate: el.playbackRate }));
				const key = JSON.stringify(media);
				if (key !== lastMedia) {
					lastMedia = key;
					parent.postMessage({ type: 'hyperframes-media', media }, '*');
				}
			}
		}, 50);
		addEventListener('pagehide', () => clearInterval(timer), {once:true});
	});
	parent.postMessage({ type: 'hyperframes-ready' }, '*');
</script>`

function scriptLiteral(value: unknown) {
	return JSON.stringify(value).replaceAll('<', '\\u003c')
}

const hostDocumentStart =
	'<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
	presenterPolicy +
	'">'

export function hyperframesSnapshotDocument({
	composition,
	scripts,
	position,
	data,
}: {
	composition: ReturnType<
		typeof import('./hyperframes-composition.ts').prepareHyperframesComposition
	>
	scripts: readonly [string, string]
	position: { slideId: string; revealId: string; fragment: number }
	data: import('./workspace-presentation.ts').PresentationAudienceData
}) {
	const host =
		hostDocumentStart +
		scripts
			.map(
				(source) =>
					'<script>' +
					source.replace(/<\/script/gi, '<\\/script') +
					'</script>',
			)
			.join('') +
		hostBody
	const payload = {
		type: 'composition',
		...composition,
		...position,
		index: 0,
		locked: true,
		reportFrameReady: true,
		staticFrame: true,
		thumbnail: true,
		media: { muted: true },
		deckData: data,
	}
	return `<!doctype html><meta charset="utf-8">
		<meta http-equiv="Content-Security-Policy" content="${presenterPolicy}">
		<meta name="referrer" content="no-referrer">
		<style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block;overflow:hidden;background:#fff}</style>
		<body><script>
		const frame = document.createElement('iframe');
		frame.title = 'Presentation snapshot';
		frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
		frame.referrerPolicy = 'no-referrer';
		let composition = ${scriptLiteral(payload)};
		addEventListener('message', (event) => {
			if (event.source !== frame.contentWindow || event.origin !== 'null') return;
			if (event.data?.type === 'hyperframes-ready' && composition) {
				frame.contentWindow.postMessage(composition, '*');
				composition = undefined;
			}
			if (event.data?.type === 'hyperframes-frame-ready' &&
				event.data.revealId === ${scriptLiteral(position.revealId)}) {
				requestAnimationFrame(() => requestAnimationFrame(() => {
					document.body.dataset.frameReady = 'true';
				}));
			}
		});
		frame.src = ${scriptLiteral('data:text/html;charset=utf-8,' + encodeURIComponent(host))};
		document.body.append(frame);
	</script>`
}

export function hyperframesPresenterBootstrap(
	origin: string,
	printPreview = false,
) {
	return `<!doctype html><meta charset="utf-8"><style>
		html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block}
	</style><body><script>
		const origin = ${scriptLiteral(origin)};
		const controlWindow = ${printPreview ? 'parent.parent' : 'parent'};
		const scripts = ${scriptLiteral(hostBody)};
		const escapeScript = (source) => source.replace(/<\\/script/gi, '<\\\\/script');
		let frame;
		let composition;
		addEventListener('message', (event) => {
			const data = event.data;
			if (event.source === controlWindow && event.origin === origin) {
				if (data?.type === 'media' && composition) composition.media = data;
				if (data?.type === 'deck-data' && composition) composition.deckData = data.values;
				if (data?.type === 'theme' && composition) composition.theme = data.theme;
				if (data?.type === 'position' && composition)
					Object.assign(composition, { index: data.index, fragment: data.fragment, slideId: data.slideId, revealId: data.revealId, locked: data.locked });
				if (data?.type === 'theme' || data?.type === 'position' || data?.type === 'media' || data?.type === 'deck-data')
					frame?.contentWindow.postMessage(data, '*');
				if (frame || data?.type !== 'composition' ||
					typeof data.html !== 'string' || !Array.isArray(data.scripts) ||
					data.scripts.length !== 2 || data.scripts.some((value) => typeof value !== 'string')) return;
				const { scripts: vendor, ...payload } = data;
				composition = payload;
				frame = document.createElement('iframe');
				frame.title = 'HyperFrames console';
				frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
				frame.referrerPolicy = 'no-referrer';
				const markup = ${scriptLiteral(hostDocumentStart)} +
					vendor.map((source) => '<script>' + escapeScript(source) + '</' + 'script>').join('') + scripts;
				frame.src = 'data:text/html;charset=utf-8,' + encodeURIComponent(markup);
				document.body.append(frame);
			} else if (frame && event.source === frame.contentWindow && event.origin === 'null') {
				if (data?.type === 'hyperframes-ready' && composition) {
					frame.contentWindow.postMessage(composition, '*');
					composition = undefined;
				}
				if (data?.type === 'hyperframes-media' || data?.type === 'hyperframes-position' || data?.type === 'hyperframes-frame-ready') parent.postMessage(data, origin);
			}
		});
	</script>`
}
