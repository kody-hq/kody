/** @jsxImportSource @emotion/react */
import { useState, type CSSProperties, type ReactNode } from 'react'
import { usePrimitiveWidgetMotion } from '../../components/primitive-widget-motion.ts'

/**
 * Scene wrapper on the shared `.pw` stage look. `usePrimitiveWidgetMotion`
 * adds `data-motion` once the scene is on screen (never under reduced
 * motion); without it the scene is the finished still.
 */
function MotionScene(props: {
	className: string
	label?: string
	children: ReactNode
}) {
	const motion = usePrimitiveWidgetMotion()
	return (
		<div
			className={`pw pw-tanstack ${props.className}`}
			role={props.label ? 'img' : undefined}
			aria-label={props.label}
			ref={motion}
		>
			{props.children}
		</div>
	)
}

function sequence(index: number): CSSProperties {
	return { '--i': String(index) } as CSSProperties
}

const flowSteps = [
	{
		step: '01',
		name: 'Git repo',
		code: 'kody.codes/@you/my-app.git',
		body: 'Every package is a repo. Your agent edits it over MCP, or you clone it and push.',
	},
	{
		step: '02',
		name: 'Publish',
		code: 'kody package publish',
		body: 'Kody checks the source and bundles your TanStack dependencies. No build server.',
	},
	{
		step: '03',
		name: 'Live',
		code: 'my-app--you.kody.run',
		body: 'Your fetch handler renders the app on its own kody.run origin.',
	},
] as const

type ServiceId = 'storage' | 'jobs' | 'credentials' | 'signin'

/** Each line is the real API, from the starter or the package-app guides. */
const runtimeServices: ReadonlyArray<{
	id: ServiceId
	name: string
	code: string
	body: string
	example: string
}> = [
	{
		id: 'storage',
		name: 'Storage',
		code: 'packageStorage()',
		body: 'Durable data that stays with the package.',
		example: 'await packageStorage().set(`items:${userId}`, items)',
	},
	{
		id: 'jobs',
		name: 'Jobs',
		code: 'kody.jobs',
		body: 'Cron schedules declared in package.json.',
		example:
			'"jobs": { "digest": { "entry": "./src/digest.ts", "schedule": { "type": "cron", "expression": "0 8 * * *" } } }',
	},
	{
		id: 'credentials',
		name: 'Credentials',
		code: 'credential(key)',
		body: 'Kody fills keys at the network boundary.',
		example: "await (await credential('github')).fetch(url)",
	},
	{
		id: 'signin',
		name: 'Sign-in',
		code: 'X-Kody-Visitor',
		body: 'Kody signs visitors in and sets this header.',
		example: "const visitor = request.headers.get('X-Kody-Visitor')",
	},
]

export function RuntimeFlow() {
	const [service, setService] = useState<ServiceId>('storage')
	const [shot, setShot] = useState(0)
	return (
		<MotionScene className="ts-flow-scene">
			<ol className="ts-flow" aria-label="From Git repo to hosted app">
				{flowSteps.map((step, index) => (
					<li className="ts-node" key={step.step} style={sequence(index)}>
						{index > 0 ? (
							<span className="ts-wire" aria-hidden="true">
								<span className="ts-wire-dot"></span>
							</span>
						) : null}
						<span className="ts-node-card">
							<span className="ts-node-ring" aria-hidden="true"></span>
							<span className="ts-node-kicker">{step.step}</span>
							<strong>{step.name}</strong>
							<code>{step.code}</code>
							<span className="ts-node-body">{step.body}</span>
						</span>
					</li>
				))}
			</ol>
			<div className="ts-branch" aria-hidden="true">
				<span className="ts-branch-dot"></span>
				{shot > 0 ? <span className="ts-branch-shot" key={shot}></span> : null}
			</div>
			<div className="ts-runtime">
				<p className="ts-runtime-label" id="ts-runtime-label">
					Built into every package app. Pick one.
				</p>
				<div
					className="ts-services"
					role="group"
					aria-labelledby="ts-runtime-label"
				>
					{runtimeServices.map((item, index) => (
						// oxlint-disable-next-line kody-custom/prefer-shared-button -- a diagram node is the control
						<button
							type="button"
							className="ts-service"
							key={item.id}
							style={sequence(index)}
							aria-pressed={service === item.id}
							onClick={() => {
								setService(item.id)
								setShot((value) => value + 1)
							}}
						>
							<span className="ts-service-glow" aria-hidden="true"></span>
							<strong>{item.name}</strong>
							<code>{item.code}</code>
							<span>{item.body}</span>
						</button>
					))}
				</div>
				<div className="ts-service-detail" aria-live="polite">
					{runtimeServices.map((item) => (
						<code
							key={item.id}
							className="ts-service-example"
							data-show={service === item.id ? '' : undefined}
						>
							<span key={service === item.id ? shot : 0}>{item.example}</span>
						</code>
					))}
				</div>
			</div>
		</MotionScene>
	)
}
