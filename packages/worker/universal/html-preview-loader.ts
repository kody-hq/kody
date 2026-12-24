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
	async function srcsetUrls(srcset) {
		const candidates = [];
		const paths = {};
		let remaining = srcset;
		while ((remaining = remaining.replace(/^[\s,]+/, ''))) {
			const token = remaining.match(/^\S+/)[0];
			remaining = remaining.slice(token.length);
			const path = token.replace(/,+$/, '');
			const descriptor = token === path ? remaining.split(',', 1)[0] : '';
			remaining = remaining.slice(descriptor.length);
			candidates.push(assetUrl(path).then((url) => {
				if (url && relative(path)) paths[url] = path;
				return (url ?? path) + descriptor;
			}));
		}
		return { srcset: (await Promise.all(candidates)).join(', '), paths };
	}
	async function rewrite(content) {
		const parsed = new DOMParser().parseFromString(content, 'text/html');
		const work = [];
		for (const [selector, attr] of [
			['img[src], script[src], audio[src], video[src], source[src], track[src], input[type=image][src]', 'src'],
			['link[rel~=stylesheet][href]', 'href'],
			['video[poster]', 'poster'],
			['img[srcset], source[srcset]', 'srcset'],
		]) {
			for (const node of parsed.querySelectorAll(selector)) {
				const value = node.getAttribute(attr);
				if (attr === 'src' && node.localName === 'img' && relative(value)) {
					node.setAttribute('data-kody-asset-path', value);
				}
				work.push((async () => {
					if (attr === 'srcset') {
						const rewritten = await srcsetUrls(value);
						if (rewritten.srcset) node.setAttribute(attr, rewritten.srcset);
						if (Object.keys(rewritten.paths).length) {
							node.setAttribute('data-kody-srcset-paths', JSON.stringify(rewritten.paths));
						}
						return;
					}
					const url = await assetUrl(value, attr === 'href');
					if (url) node.setAttribute(attr, url);
				})());
			}
		}
		for (const node of parsed.querySelectorAll('style, [style]')) {
			if (node.localName === 'style') work.push(cssUrls(node.textContent, '').then((css) => { node.textContent = css; }));
			if (node.hasAttribute('style')) work.push(cssUrls(node.getAttribute('style'), '').then((css) => node.setAttribute('style', css)));
		}
		await Promise.all(work);
		const doctype = parsed.doctype ? new XMLSerializer().serializeToString(parsed.doctype) : '';
		return doctype + parsed.documentElement.outerHTML;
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
		const html = await rewrite(content);
		document.open();
		addEventListener('message', receiveAsset);
		installReaders();
		document.write(html);
		document.close();
	});
`
