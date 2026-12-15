import { UUID } from './errors'

export function editorHref(projectId?: string, revisionId?: string, exportId?: string): string {
  if (!projectId) return '/editor'
  const query = new URLSearchParams({ project: projectId })
  if (revisionId) query.set('revision', revisionId)
  if (revisionId && exportId) query.set('export', exportId)
  return '/editor?' + query
}

export function editorReturnPath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/'
  const url = new URL(value, 'https://klipmatic.invalid')
  const clip = url.pathname.match(/^\/clips\/([^/]+)$/)
  if (clip && UUID.test(clip[1]!)) return '/clips/' + clip[1]
  if (url.pathname !== '/editor') return '/'
  const project = url.searchParams.get('project')
  const revision = url.searchParams.get('revision')
  if (project === null && revision === null) return '/editor'
  if (!project || !UUID.test(project) || (revision !== null && !UUID.test(revision))) return '/'
  const exportId = url.searchParams.get('export')
  return editorHref(project, revision ?? undefined, exportId && UUID.test(exportId) ? exportId : undefined)
}
