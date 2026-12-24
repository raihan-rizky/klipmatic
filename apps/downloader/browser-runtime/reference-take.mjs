// Render the worker's local composition and wait for the painter's explicit result.
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import puppeteer from 'puppeteer-core'

const [chrome, folder, mode] = process.argv.slice(2)
const local = name => pathToFileURL(join(folder, name)).href
const allowed = new Set(['index.html', 'player.js', 'data.js'].map(local))
const graphicsArgs = mode === '--webgl' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []
const budgetMs = Number(process.env.KLIPMATIC_REFERENCE_BUDGET_MS || 180000)
const deadline = performance.now() + budgetMs - Math.min(5000, budgetMs / 4)
const timeout = maximum => {
  const remaining = Math.floor(deadline - performance.now())
  if (remaining <= 0) {
    const error = new Error('The browser review budget expired.')
    error.name = 'TimeoutError'
    throw error
  }
  return Math.min(maximum, remaining)
}

let browser
let phase = 'launch'
let output
try {
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, pipe: true, userDataDir: join(folder, 'profile'),
    timeout: timeout(30000), protocolTimeout: timeout(90000),
    args: ['--disable-background-networking', '--disable-dev-shm-usage', ...graphicsArgs,
      ...(process.env.BROWSER_ALLOW_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])],
  })
  phase = 'page'
  const page = await browser.newPage()
  await page.setRequestInterception(true)
  page.on('request', request => {
    const url = request.url()
    return allowed.has(url) || url.startsWith('data:') ? request.continue() : request.abort()
  })
  phase = 'navigate'
  await page.goto(local('index.html'), { waitUntil: 'domcontentloaded', timeout: timeout(45000) })
  phase = 'frames'
  const result = await page.waitForSelector('pre[id]', { timeout: timeout(90000) })
  output = await result.evaluate(node => ({ id: node.id, value: node.textContent }))
} catch (error) {
  output = {
    id: 'driver-error',
    phase,
    reason: error?.name === 'TimeoutError' ? 'browser_timeout' : 'browser_unavailable',
  }
} finally {
  await browser?.close().catch(() => browser.process()?.kill())
}
process.stdout.write(JSON.stringify(output))
