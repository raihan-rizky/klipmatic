// Render the worker's local composition and wait for the painter's explicit result.
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import puppeteer from 'puppeteer-core'

const [chrome, folder, mode] = process.argv.slice(2)
const local = name => pathToFileURL(join(folder, name)).href
const allowed = new Set(['index.html', 'player.js', 'data.js'].map(local))
const graphicsArgs = mode === '--webgl' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []
const browser = await puppeteer.launch({
  executablePath: chrome, headless: true, pipe: true, userDataDir: join(folder, 'profile'),
  args: ['--disable-background-networking', '--disable-dev-shm-usage', ...graphicsArgs,
    ...(process.env.BROWSER_ALLOW_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])],
})
try {
  const page = await browser.newPage()
  await page.setRequestInterception(true)
  page.on('request', request => {
    const url = request.url()
    return allowed.has(url) || url.startsWith('data:') ? request.continue() : request.abort()
  })
  await page.goto(local('index.html'), { waitUntil: 'domcontentloaded', timeout: 45000 })
  const result = await page.waitForSelector('pre[id]', { timeout: 90000 })
  const output = await result.evaluate(node => ({ id: node.id, value: node.textContent }))
  process.stdout.write(JSON.stringify(output))
} finally {
  await browser.close()
}
