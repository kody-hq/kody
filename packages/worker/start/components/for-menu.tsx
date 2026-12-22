/** @jsxImportSource @emotion/react */
import { NavMenu } from './nav-menu.tsx'
import { solutionGroups } from '#universal/solutions.ts'

type Props = { currentPathname: string; mobile?: boolean }

export function ForMenu(props: Props) {
	return (
		<NavMenu
			id="for"
			label="Solutions"
			labelHref="/solutions"
			pathPrefix="/for"
			content={{ groups: solutionGroups }}
			currentPathname={props.currentPathname}
			mobile={props.mobile}
		/>
	)
}
