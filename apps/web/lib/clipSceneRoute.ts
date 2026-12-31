import { currentAppUser } from './auth/currentUser'
import { sql } from './db'
import { clipAllowed, networkAdmission, policyFailure, privateHeaders, sameOrigin } from './generation/access'
import { asCreator, type Creator } from './generation/creator'
import { HyperframeError } from './hyperframes/errors'

export async function sceneResponse(
  request: Request,
  action: 'manual' | 'preview' | 'generate',
  run: (owner: string, account: Creator) => Promise<Response>,
) {
  try {
    const account = await currentAppUser()
    if (!account) throw new HyperframeError('UNAUTHORIZED', 'Sign in to open this scene.', 401)
    if (request.method === 'POST' && request.headers.has('origin') && !sameOrigin(request))
      throw new HyperframeError('ORIGIN_DENIED', 'Use the editor to insert a scene.', 403)
    if (!account.operator && !(await clipAllowed(sql, account.guest, action)))
      throw new HyperframeError('ACTION_PAUSED', 'This editor action is paused.', 403)
    if (action === 'generate' && !account.operator && !(await networkAdmission(sql, request, 'networkBurst')))
      throw new HyperframeError('BURST_LIMIT', 'Terlalu banyak permintaan. Coba lagi dalam satu menit.', 429)
    const result = await asCreator(account, () => run(account.id, account))
    result.headers.set('Cache-Control', privateHeaders['Cache-Control'])
    return result
  } catch (error) {
    const problem =
      error instanceof HyperframeError
        ? error
        : policyFailure(error) ?? new HyperframeError('SCENE_UNAVAILABLE', 'The scene could not be loaded. Try again.', 503)
    return Response.json(
      { error: { code: problem.code, message: problem.message } },
      { status: problem.status, headers: privateHeaders },
    )
  }
}
