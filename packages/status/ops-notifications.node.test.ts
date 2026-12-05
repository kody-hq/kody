import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest'

test.each([true, false])(
	'enabling browser push reuses the existing subscription only if the VAPID key matches (%s)',
	async (matches) => {
		const code = await readFile(
			new URL('./public/ops-notifications.js', import.meta.url),
			'utf8',
		)
		const key = new Uint8Array([251, 255])
		const publicKey = '-_8'
		const existing = {
			endpoint: 'https://push.example.com/existing',
			options: {
				applicationServerKey: matches ? key.buffer : new ArrayBuffer(1),
			},
			toJSON: () => ({ keys: {} }),
			unsubscribe: vi.fn().mockResolvedValue(true),
		}
		const next = {
			...existing,
			endpoint: 'https://push.example.com/new',
		}
		const subscribe = vi.fn().mockResolvedValue(next)
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(Response.json({ publicKey }))
			.mockResolvedValueOnce(new Response(null, { status: 200 }))
		const addEventListener = vi.fn()
		class Form {
			addEventListener = addEventListener
		}
		class Input {
			value = 'proof'
			addEventListener = vi.fn()
		}
		const result = { textContent: '' }
		runInNewContext(code, {
			document: {
				querySelector: vi
					.fn()
					.mockReturnValueOnce(new Form())
					.mockReturnValueOnce(new Input())
					.mockReturnValueOnce(result),
			},
			navigator: {
				serviceWorker: {
					register: vi.fn(),
					ready: Promise.resolve({
						pushManager: { getSubscription: () => existing, subscribe },
					}),
				},
			},
			window: { PushManager: {}, Notification: {} },
			Notification: { requestPermission: () => 'granted' },
			HTMLFormElement: Form,
			HTMLInputElement: Input,
			btoa,
			fetch,
		})
		const submit = addEventListener.mock.lastCall?.[1]
		await submit({ preventDefault() {} })
		expect(existing.unsubscribe).toHaveBeenCalledTimes(matches ? 0 : 1)
		if (matches) expect(subscribe).not.toHaveBeenCalled()
		else
			expect(subscribe).toHaveBeenCalledWith({
				userVisibleOnly: true,
				applicationServerKey: publicKey,
			})
		expect(JSON.parse(fetch.mock.calls[1]?.[1].body).endpoint).toBe(
			matches ? existing.endpoint : next.endpoint,
		)
		expect(result.textContent).toBe(
			'Ops notifications are enabled for this browser.',
		)
	},
)
