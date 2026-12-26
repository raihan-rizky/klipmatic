import { spawnSync } from 'node:child_process'
import { relative } from 'node:path'

// A file with any real PostgreSQL cases belongs to Integration, including mixed files.
const integrationFiles = [
  'apps/hyperframes-worker/test/cleanup.test.ts',
  'apps/hyperframes-worker/test/coordinator.test.ts',
  'apps/web/test/apiKeys.test.ts',
  'apps/web/test/browserLayerExports.test.ts',
  'apps/web/test/browserLayerUpload.test.ts',
  'apps/web/test/candidates.test.ts',
  'apps/web/test/clientRenderCutover.test.ts',
  'apps/web/test/clips.test.ts',
  'apps/web/test/clipSceneDatabase.test.ts',
  'apps/web/test/createProject.test.ts',
  'apps/web/test/generationPolicy.test.ts',
  'apps/web/test/history.test.ts',
  'apps/web/test/hyperframesLayers.test.ts',
  'apps/web/test/hyperframesPromotion.test.ts',
  'apps/web/test/hyperframesProjects.test.ts',
  'apps/web/test/hyperframesTimeline.test.ts',
  'apps/web/test/mediaAssets.test.ts',
  'apps/web/test/operator.test.ts',
  'apps/web/test/projectJobRetry.test.ts',
  'packages/db/test/browserRetrySchema.test.ts',
  'packages/db/test/hyperframeLayerMigration.test.ts',
  'packages/db/test/hyperframes.test.ts',
  'packages/db/test/layerGenerationProgress.test.ts',
  'packages/db/test/personalVideoFunding.test.ts',
  'packages/db/test/previewRenderSchema.test.ts',
  'packages/db/test/rls.test.ts',
  'packages/db/test/rlsRefresh.test.ts',
  'packages/db/test/schema.test.ts',
  'packages/db/test/workerJobLimits.test.ts',
  'packages/db/test/workerJobs.test.ts',
  'packages/hyperframes/test/style-reference-quality.test.mjs',
]

const [suite, ...args] = process.argv.slice(2)
if (suite !== 'unit' && suite !== 'integration') {
  throw new Error('Usage: node .github/ci/vitest-suite.mjs unit|integration [run|list] [Vitest options]')
}
const vitest = 'node_modules/vitest/vitest.mjs'
const inventory = spawnSync(process.execPath, [vitest, 'list', '--filesOnly', '--json'], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
})
if (inventory.error || inventory.status !== 0) throw new Error('Could not list Vitest files', { cause: inventory.error })
const discovered = new Set(JSON.parse(inventory.stdout)
  .map(({ file }) => relative(process.cwd(), file).replaceAll('\\', '/')))
const missing = integrationFiles.filter(path => !discovered.has(path))
if (missing.length) throw new Error('Update the integration test list for these missing paths\n' + missing.join('\n'))

const services = new Set(integrationFiles)
const selected = [...discovered].filter(path => services.has(path) === (suite === 'integration'))
if (!selected.length) throw new Error('No Vitest files selected for ' + suite)
const result = spawnSync(process.execPath, [vitest, ...args, ...selected], { stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
