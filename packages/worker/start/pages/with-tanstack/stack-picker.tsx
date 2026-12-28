/** @jsxImportSource @emotion/react */
import { useRef, useState } from 'react'
import { Button } from '../../components/button.tsx'
import { useResourceLifetime } from '../../lib/primitives.ts'
import {
	starterLibraryIds,
	tanstackLibraries,
	type TanStackLibraryId,
} from './libraries.ts'

type PublishState = 'draft' | 'publishing' | 'live' | 'changed'

const publishMs = 1600

function prefersReducedMotion() {
	return (
		typeof matchMedia === 'function' &&
		matchMedia('(prefers-reduced-motion: reduce)').matches
	)
}

/**
 * Hero widget: a `package.json` whose TanStack dependency lines toggle, and a
 * Publish button that plays build, bundle, live. Every line and every status
 * is always rendered (unselected lines dim; statuses share one grid cell), so
 * no click changes the widget's size.
 */
export function StackPicker() {
	const [selected, setSelected] = useState<ReadonlySet<TanStackLibraryId>>(
		() => new Set(starterLibraryIds),
	)
	const [lastToggled, setLastToggled] = useState<{
		id: TanStackLibraryId
		shot: number
	} | null>(null)
	const [publish, setPublish] = useState<PublishState>('draft')
	const [publishShot, setPublishShot] = useState(0)
	const [liveCount, setLiveCount] = useState(0)
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
	// Bumped on every toggle, so a publish that finishes after the selection
	// changed reports "Unpublished changes" instead of going live.
	const revision = useRef(0)

	useResourceLifetime(
		() => () => {
			if (timer.current) clearTimeout(timer.current)
		},
		[],
	)

	function toggle(id: TanStackLibraryId) {
		const next = new Set(selected)
		if (next.has(id)) next.delete(id)
		else next.add(id)
		setSelected(next)
		setLastToggled((value) => ({ id, shot: (value?.shot ?? 0) + 1 }))
		revision.current += 1
		// Read the queued state: a publish that just finished may not be
		// committed yet when this click runs.
		setPublish((state) =>
			state === 'live' || state === 'changed' ? 'changed' : state,
		)
	}

	function runPublish() {
		if (timer.current) clearTimeout(timer.current)
		setPublishShot((value) => value + 1)
		const count = selected.size
		if (prefersReducedMotion()) {
			setLiveCount(count)
			setPublish('live')
			return
		}
		setPublish('publishing')
		const publishedRevision = revision.current
		timer.current = setTimeout(() => {
			setLiveCount(count)
			setPublish(revision.current === publishedRevision ? 'live' : 'changed')
		}, publishMs)
	}

	const count = selected.size
	return (
		<div className="ui-window ts-picker">
			<div className="ui-title">
				<span className="ts-picker-file">package.json</span>
				<span className="ts-picker-name">@you/my-app</span>
				<span className="ui-state" aria-live="polite">
					{count} TanStack {count === 1 ? 'library' : 'libraries'}
				</span>
			</div>
			<p className="ts-picker-hint" id="ts-picker-hint">
				Click a line to add or remove a library.
			</p>
			<div className="ts-picker-code">
				<span className="ts-code-dim">{'"dependencies": {'}</span>
				<ul aria-describedby="ts-picker-hint">
					{tanstackLibraries.map((library) => {
						const on = selected.has(library.id)
						const shot = lastToggled?.id === library.id ? lastToggled.shot : 0
						return (
							<li key={library.id}>
								{/* oxlint-disable-next-line kody-custom/prefer-shared-button -- a code line is the toggle */}
								<button
									type="button"
									className="ts-dep"
									aria-pressed={on}
									aria-label={`${library.name}: ${library.packageName}${library.inStarter ? ', in the starter' : ''}`}
									onClick={() => {
										toggle(library.id)
									}}
								>
									<span className="ts-dep-gutter" aria-hidden="true">
										{on ? '+' : ' '}
									</span>
									<span className="ts-dep-text">
										<span className="ts-dep-key">{`"${library.packageName}"`}</span>
										<span className="ts-code-dim">: </span>
										<span className="ts-dep-version">{`"${library.version}"`}</span>
									</span>
									{library.inStarter ? (
										<span className="ts-dep-tag" aria-hidden="true">
											starter
										</span>
									) : null}
									{shot > 0 ? (
										<span
											key={shot}
											className="ts-dep-flash"
											data-on={on ? '' : undefined}
											aria-hidden="true"
										></span>
									) : null}
								</button>
							</li>
						)
					})}
				</ul>
				<span className="ts-code-dim">{'}'}</span>
			</div>
			<div className="ts-picker-foot">
				<Button
					type="button"
					size="sm"
					className="ts-publish"
					onClick={runPublish}
					disabled={publish === 'publishing' || count === 0}
					pending={publish === 'publishing'}
					pendingLabel="Publishing…"
				>
					Publish
				</Button>
				<div className="ts-picker-status" aria-live="polite">
					<span
						className="ts-status"
						data-show={publish === 'draft' ? '' : undefined}
					>
						Draft. Kody bundles these on publish.
					</span>
					<span
						className="ts-status ts-status-run"
						data-show={publish === 'publishing' ? '' : undefined}
					>
						<span className="ts-status-bar" aria-hidden="true">
							<span key={publishShot}></span>
						</span>
						Checking and bundling…
					</span>
					<span
						className="ts-status ts-status-live"
						data-show={publish === 'live' ? '' : undefined}
					>
						<span className="ts-live-dot" aria-hidden="true"></span>
						Live at my-app--you.kody.run with {liveCount}{' '}
						{liveCount === 1 ? 'library' : 'libraries'}
					</span>
					<span
						className="ts-status"
						data-show={publish === 'changed' ? '' : undefined}
					>
						Unpublished changes. Publish again.
					</span>
				</div>
			</div>
		</div>
	)
}
