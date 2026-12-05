export function unitTestProjects(project: string) {
	switch (project) {
		case 'node-unit':
			return [project, 'node-unit-threads']
		case 'workers-unit':
			return [project, 'workers-unit-runtime']
		default:
			return [project]
	}
}

export function unitTestProjectArgs(project: string) {
	return unitTestProjects(project).flatMap((name) => ['--project', name])
}

export function unitTestSuite(project: string) {
	if (project === 'node-unit-threads') return 'node-unit'
	if (project === 'workers-unit-runtime') return 'workers-unit'
	return project
}
