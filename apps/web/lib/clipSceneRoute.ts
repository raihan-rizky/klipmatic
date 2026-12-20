import { currentAppUser } from './auth/currentUser'
import { sql } from './db'
import { clipAllowed, privateHeaders, sameOrigin } from './generation/access'
import { HyperframeError } from './hyperframes/errors'

export async function sceneResponse(
  request: Request,
  action: 'manual' | 'preview',
  run: (owner: string) => Promise<Response>,
) {
  try {
    const account = await currentAppUser()
    if (!account) throw new HyperframeError('UNAUTHORIZED', 'Sign in to open this scene.', 401)
    if (request.method === 'POST' && request.headers.has('origin') && !sameOrigin(request))
      throw new HyperframeError('ORIGIN_DENIED', 'Use the editor to insert a scene.', 403)
    if (!account.operator && !(await clipAllowed(sql, account.guest, action)))
      throw new HyperframeError('ACTION_PAUSED', 'This editor action is paused.', 403)
    const result = await run(account.id)
    result.headers.set('Cache-Control', privateHeaders['Cache-Control'])
    return result
  } catch (error) {
    const problem =
      error instanceof HyperframeError
        ? error
        : new HyperframeError('SCENE_UNAVAILABLE', 'The scene could not be loaded. Try again.', 503)
    return Response.json(
      { error: { code: problem.code, message: problem.message } },
      { status: problem.status, headers: privateHeaders },
    )
  }
}
