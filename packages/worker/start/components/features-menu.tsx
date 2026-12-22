/** @jsxImportSource @emotion/react */
import { publicAsset } from '../public-assets.ts'
import { NavMenu } from './nav-menu.tsx'

export const featureMenuItems = [
	{
		id: 'memory',
		name: 'Memory',
		description: 'Context that comes with you.',
	},
	{
		id: 'packages',
		name: 'Packages',
		description: 'Keep the software your agent builds.',
	},
	{
		id: 'triggers',
		name: 'Triggers',
		description: 'Run work when something happens.',
	},
	{
		id: 'credentials',
		name: 'Credentials',
		description: 'Keys and OAuth your agents use, never see.',
	},
	{
		id: 'apps',
		name: 'Apps',
		description: 'Give your work an interface.',
	},
	{
		id: 'skills',
		name: 'Skills',
		description: 'Playbooks that ship with your packages.',
	},
	{
		id: 'agent-profiles',
		name: 'Agent profiles',
		description: 'A scoped identity for each agent.',
	},
	{
		id: 'context',
		name: 'Execution contexts',
		description: 'Run work on your own machine.',
	},
	{
		id: 'email',
		name: 'Email',
		description: 'An inbox your agents can work from.',
	},
	{
		id: 'files',
		name: 'Files',
		description: 'Pages and files you edit together.',
	},
] as const

type Props = { currentPathname: string; mobile?: boolean }

export function FeaturesMenu(props: Props) {
	return (
		<NavMenu
			id="features"
			label="Features"
			labelHref="/features"
			pathPrefix="/features"
			overview={{ href: '/features', label: 'Explore all features' }}
			content={{
				items: featureMenuItems.map((feature) => ({
					href: `/features/${feature.id}`,
					name: feature.name,
					description: feature.description,
					visual: (
						<img
							src={publicAsset(`/images/features/${feature.id}.svg`)}
							width="40"
							height="40"
							alt=""
						/>
					),
				})),
			}}
			currentPathname={props.currentPathname}
			mobile={props.mobile}
		/>
	)
}
