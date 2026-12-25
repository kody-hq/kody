export const htmlPreviewLoader = String.raw`
	const pending = new Map();
	const assets = new Map();
	let nextId = 0;
	function receiveAsset(event) {
		const data = event.data;
		if (event.source !== parent || data?.type !== 'kody-preview-asset-response') return;
		const resolve = pending.get(data.id);
		if (!resolve) return;
		pending.delete(data.id);
		resolve(data.ok === true && data.bytes instanceof ArrayBuffer && typeof data.mediaType === 'string'
			? new Blob([data.bytes], {type: data.mediaType}) : null);
	}
	function relative(path) {
		return path && !/^[a-z][a-z0-9+.-]*:|^[/#?]/i.test(path.trimStart());
	}
	function asset(path) {
		const key = path.split(/[?#]/, 1)[0];
		if (!assets.has(key)) {
			assets.set(key, new Promise((resolve) => {
				const id = ++nextId;
				pending.set(id, resolve);
				parent.postMessage({type: 'kody-preview-asset', id, path}, '*');
			}));
		}
		return assets.get(key);
	}
	const urls = new Map();
	async function assetUrl(path, stylesheet = false) {
		if (!relative(path)) return null;
		const key = (stylesheet ? 'css:' : 'file:') + path.split(/[?#]/, 1)[0];
		if (!urls.has(key)) {
			urls.set(key, (async () => {
				let file = await asset(path);
				if (!file) return null;
				if (stylesheet) {
					const filename = path.split(/[?#]/, 1)[0];
					const directory = filename.slice(0, filename.lastIndexOf('/') + 1);
					const css = await cssUrls(await file.text(), directory);
					file = new Blob([css], {type: 'text/css'});
				}
				return URL.createObjectURL(file);
			})());
		}
		const url = await urls.get(key);
		const fragment = path.indexOf('#');
		return url && fragment !== -1 ? url + path.slice(fragment) : url;
	}
	async function replaceMatches(value, pattern, replace) {
		const matches = Array.from(value.matchAll(pattern));
		const replacements = await Promise.all(matches.map(replace));
		let result = '';
		let last = 0;
		for (const [index, match] of matches.entries()) {
			result += value.slice(last, match.index) + replacements[index];
			last = match.index + match[0].length;
		}
		return result + value.slice(last);
	}
	function cssUrls(css, directory) {
		return replaceMatches(css, /\/\*[\s\S]*?\*\/|url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)'"]+))\s*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gi, async (match) => {
			const path = match[1] ?? match[2] ?? match[3];
			if (!relative(path)) return match[0];
			const url = await assetUrl(directory + path);
			return url ? 'url("' + url.replace(/["\\]/g, '\\$&') + '")' : match[0];
		});
	}
	function parseSrcset(srcset) {
		const entries = [];
		let remaining = srcset;
		while ((remaining = remaining.replace(/^[\s,]+/, ''))) {
			const token = remaining.match(/^\S+/)[0];
			remaining = remaining.slice(token.length);
			const path = token.replace(/,+$/, '');
			const descriptor = token === path ? remaining.split(',', 1)[0] : '';
			remaining = remaining.slice(descriptor.length);
			entries.push({path, descriptor});
		}
		return entries;
	}
	async function srcsetUrls(srcset) {
		const paths = {};
		const candidates = parseSrcset(srcset).map(({path, descriptor}) =>
			assetUrl(path).then((url) => {
				if (url && relative(path)) paths[url] = path;
				return (url ?? path) + descriptor;
			}));
		return {srcset: (await Promise.all(candidates)).join(', '), paths};
	}
	function isDeferredAttr(attr, value) {
		if (!value) return false;
		return attr === 'srcset'
			? parseSrcset(value).some((entry) => relative(entry.path))
			: relative(value);
	}
	function parsePositiveDimension(value) {
		if (!value) return null;
		const trimmed = value.trim();
		if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
		const numeric = Number(trimmed);
		return Number.isFinite(numeric) && numeric > 0 ? trimmed : null;
	}
	function placeholderSvg(node) {
		const width = parsePositiveDimension(node.getAttribute('width'));
		const height = parsePositiveDimension(node.getAttribute('height'));
		const attrs = width && height
			? ' viewBox="0 0 ' + width + ' ' + height + '" width="' + width + '" height="' + height + '"'
			: ' width="1" height="1"';
		return 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"' + attrs + '/>');
	}
	function imageTarget(node) {
		if (node.localName === 'img') return node;
		if (node.localName === 'source' && node.parentElement?.localName === 'picture') {
			return node.parentElement.querySelector('img');
		}
		return null;
	}
	const deferAttr = 'data-kody-preview-asset-' + Math.random().toString(36).slice(2);
	async function rewrite(content) {
		const parsed = new DOMParser().parseFromString(content, 'text/html');
		const work = [];
		const deferred = new Map();
		const placeholders = new Map();
		let nextDeferredId = 0;
		function ensureDeferredId(node) {
			let id = node.getAttribute(deferAttr);
			if (!id) {
				id = String(++nextDeferredId);
				node.setAttribute(deferAttr, id);
				deferred.set(id, []);
			}
			return id;
		}
		function stageDeferred(node, attr, value) {
			const id = ensureDeferredId(node);
			deferred.get(id).push({attr, value});
			node.removeAttribute(attr);
		}
		for (const [selector, attr] of [
			['script[src]', 'src'],
			['link[rel~=stylesheet][href]', 'href'],
		]) {
			for (const node of parsed.querySelectorAll(selector)) {
				const value = node.getAttribute(attr);
				work.push((async () => {
					const url = await assetUrl(value, attr === 'href');
					if (url) node.setAttribute(attr, url);
				})());
			}
		}
		for (const [selector, attr] of [
			['img[src], audio[src], video[src], source[src], track[src], input[type=image][src]', 'src'],
			['video[poster]', 'poster'],
			['img[srcset], source[srcset]', 'srcset'],
		]) {
			for (const node of parsed.querySelectorAll(selector)) {
				const value = node.getAttribute(attr);
				if (attr === 'src' && node.localName === 'img' && relative(value)) {
					node.setAttribute('data-kody-asset-path', value);
				}
				if (attr === 'srcset' && value) {
					const rawPaths = parseSrcset(value).map((entry) => entry.path).filter(relative);
					if (rawPaths.length) {
						node.setAttribute('data-kody-srcset-candidates', JSON.stringify(rawPaths));
					}
				}
				if (isDeferredAttr(attr, value)) stageDeferred(node, attr, value);
			}
		}
		for (const node of parsed.querySelectorAll('[' + deferAttr + ']')) {
			const img = imageTarget(node);
			if (!img || img.hasAttribute('src')) continue;
			const imgId = ensureDeferredId(img);
			const svg = placeholderSvg(img);
			img.setAttribute('src', svg);
			placeholders.set(imgId, svg);
		}
		for (const node of parsed.querySelectorAll('style, [style]')) {
			if (node.localName === 'style') work.push(cssUrls(node.textContent, '').then((css) => { node.textContent = css; }));
			if (node.hasAttribute('style')) work.push(cssUrls(node.getAttribute('style'), '').then((css) => node.setAttribute('style', css)));
		}
		await Promise.all(work);
		const doctype = parsed.doctype ? new XMLSerializer().serializeToString(parsed.doctype) : '';
		return {html: doctype + parsed.documentElement.outerHTML, deferred, placeholders};
	}
	function isLazyImage(node) {
		return node?.localName === 'img' && (node.getAttribute('loading') ?? '').trim().toLowerCase() === 'lazy';
	}
	function lazyTarget(node) {
		const img = imageTarget(node);
		return isLazyImage(img) ? img : null;
	}
	function isStillStaged(node, attr, placeholder) {
		return placeholder == null
			? !node.hasAttribute(attr)
			: node.getAttribute(attr) === placeholder;
	}
	function hydrateNode(node, attrs, placeholder, activePlaceholders, releaseSynthetic) {
		for (const {attr, value} of attrs) {
			const attrPlaceholder = attr === 'src' ? placeholder : null;
			if (!isStillStaged(node, attr, attrPlaceholder)) {
				if (attrPlaceholder != null) activePlaceholders.delete(node);
				releaseSynthetic?.();
				continue;
			}
			void (async () => {
				try {
					if (attr === 'srcset') {
						const rewritten = await srcsetUrls(value);
						if (!isStillStaged(node, attr, null)) return;
						if (Object.keys(rewritten.paths).length) {
							node.setAttribute('data-kody-srcset-paths', JSON.stringify(rewritten.paths));
						}
						node.setAttribute(attr, rewritten.srcset || value);
					} else {
						const url = await assetUrl(value);
						if (!isStillStaged(node, attr, attrPlaceholder)) return;
						if (attrPlaceholder != null) activePlaceholders.delete(node);
						node.setAttribute(attr, url || value);
					}
					if (node.localName === 'source' && (node.parentElement?.localName === 'audio' || node.parentElement?.localName === 'video')) {
						node.parentElement.load();
					}
				} finally {
					releaseSynthetic?.();
				}
			})();
		}
	}
	function hydrateDeferred(deferred, placeholders, activePlaceholders) {
		if (deferred.size === 0) return;
		const items = [];
		const syntheticHolders = new WeakMap();
		for (const node of document.querySelectorAll('[' + deferAttr + ']')) {
			const id = node.getAttribute(deferAttr);
			node.removeAttribute(deferAttr);
			const attrs = deferred.get(id);
			if (!attrs) continue;
			const placeholder = placeholders.get(id) ?? null;
			if (placeholder && node.getAttribute('src') === placeholder) {
				activePlaceholders.set(node, placeholder);
			}
			if (placeholder && !attrs.some((entry) => entry.attr === 'src')) {
				syntheticHolders.set(node, {placeholder, remaining: 0});
			}
			items.push({node, attrs, placeholder});
		}
		deferred.clear();
		placeholders.clear();
		for (const item of items) {
			const img = imageTarget(item.node);
			const holder = img ? syntheticHolders.get(img) : null;
			if (holder && item.attrs.length > 0) {
				holder.remaining += item.attrs.length;
				item.releaseSynthetic = () => {
					holder.remaining -= 1;
					if (holder.remaining === 0) {
						activePlaceholders.delete(img);
						if (img.getAttribute('src') === holder.placeholder) {
							img.removeAttribute('src');
						}
					}
				};
			}
		}
		const lazyTargets = new Map();
		for (const {node, attrs, placeholder, releaseSynthetic} of items) {
			if (attrs.length === 0) continue;
			const target = lazyTarget(node);
			if (target && typeof IntersectionObserver === 'function') {
				let tasks = lazyTargets.get(target);
				if (!tasks) {
					tasks = [];
					lazyTargets.set(target, tasks);
				}
				tasks.push(() => hydrateNode(node, attrs, placeholder, activePlaceholders, releaseSynthetic));
			} else {
				hydrateNode(node, attrs, placeholder, activePlaceholders, releaseSynthetic);
			}
		}
		if (lazyTargets.size === 0) return;
		const observer = new IntersectionObserver((entries) => {
			for (const entry of entries) {
				if (!entry.isIntersecting) continue;
				observer.unobserve(entry.target);
				const tasks = lazyTargets.get(entry.target);
				if (!tasks) continue;
				lazyTargets.delete(entry.target);
				for (const task of tasks) task();
			}
		}, {rootMargin: '200px 0px'});
		for (const target of lazyTargets.keys()) observer.observe(target);
	}
	function installReaders() {
		window.fetch = async (path, options) => {
			if (typeof path !== 'string' || !relative(path) ||
				(options?.method ?? 'GET').toUpperCase() !== 'GET') throw new TypeError('Blocked preview request');
			options?.signal?.throwIfAborted();
			const file = await asset(path);
			options?.signal?.throwIfAborted();
			return file ? new Response(file) : new Response(null, {status: 404});
		};
		window.XMLHttpRequest = class extends EventTarget {
			static UNSENT = 0;
			static OPENED = 1;
			static HEADERS_RECEIVED = 2;
			static LOADING = 3;
			static DONE = 4;
			UNSENT = 0;
			OPENED = 1;
			HEADERS_RECEIVED = 2;
			LOADING = 3;
			DONE = 4;
			readyState = 0;
			status = 0;
			statusText = '';
			response = null;
			responseType = '';
			responseURL = '';
			upload = new EventTarget();
			#operation;
			#type;
			#path;
			#method;
			get responseText() {
				if (this.responseType && this.responseType !== 'text') throw new DOMException('Not a text response', 'InvalidStateError');
				return this.response ?? '';
			}
			getResponseHeader(name) {
				return name.toLowerCase() === 'content-type' ? this.#type ?? null : null;
			}
			getAllResponseHeaders() {
				return this.#type ? 'content-type: ' + this.#type + '\r\n' : '';
			}
			setRequestHeader() {}
			#emit(type) {
				const event = new Event(type);
				this.dispatchEvent(event);
				this['on' + type]?.call(this, event);
			}
			#state(state) {
				this.readyState = state;
				this.#emit('readystatechange');
			}
			open(method, path, async = true) {
				if (!async) throw new DOMException('Synchronous preview requests are unavailable', 'NotSupportedError');
				this.#operation = undefined;
				this.#type = undefined;
				this.#method = String(method).toUpperCase();
				this.#path = String(path);
				this.status = 0;
				this.statusText = '';
				this.response = null;
				this.responseURL = '';
				this.#state(1);
			}
			send() {
				if (this.readyState !== 1 || this.#operation) throw new DOMException('Request is not open', 'InvalidStateError');
				const operation = this.#operation = {};
				this.#emit('loadstart');
				void this.#read(operation);
			}
			async #read(operation) {
				let file;
				try {
					if (this.#method !== 'GET' || !relative(this.#path)) throw new TypeError('Blocked preview request');
					file = await asset(this.#path);
					let response = null;
					if (file) {
						switch (this.responseType) {
							case 'arraybuffer': response = await file.arrayBuffer(); break;
							case 'blob': response = file; break;
							case 'json':
								try { response = JSON.parse(await file.text()); } catch {}
								break;
							case '':
							case 'text': response = await file.text(); break;
						}
					}
					if (this.#operation !== operation) return;
					this.#type = file?.type;
					this.status = file ? 200 : 404;
					this.statusText = file ? 'OK' : 'Not Found';
					this.responseURL = this.#path;
					this.#state(2);
					if (this.#operation !== operation) return;
					this.response = response;
					this.#state(3);
				} catch {
					if (this.#operation !== operation) return;
					this.#state(4);
					this.#emit('error');
					this.#emit('loadend');
					return;
				}
				if (this.#operation !== operation) return;
				this.#state(4);
				this.#emit('load');
				this.#emit('loadend');
			}
			abort() {
				if (!this.#operation || this.readyState === 4) return;
				this.#operation = undefined;
				this.status = 0;
				this.statusText = '';
				this.response = null;
				this.#state(4);
				this.#emit('abort');
				this.#emit('loadend');
				this.readyState = 0;
			}
		};
	}
	addEventListener('message', receiveAsset);
	setTimeout(async () => {
		const {html, deferred, placeholders} = await rewrite(content);
		const activePlaceholders = new WeakMap();
		document.open();
		addEventListener('message', receiveAsset);
		if (placeholders.size > 0) {
			document.addEventListener('load', (event) => {
				const target = event.target;
				if (target?.localName !== 'img') return;
				const id = target.getAttribute(deferAttr);
				const svg = id ? placeholders.get(id) : activePlaceholders.get(target);
				if (svg && (target.currentSrc || target.getAttribute('src')) === svg) {
					event.stopImmediatePropagation();
				}
			}, true);
		}
		installReaders();
		if (deferred.size > 0) {
			document.addEventListener('DOMContentLoaded', () => hydrateDeferred(deferred, placeholders, activePlaceholders), {once: true});
		}
		document.write(html);
		document.close();
		if (document.readyState !== 'loading') hydrateDeferred(deferred, placeholders, activePlaceholders);
	});
`
