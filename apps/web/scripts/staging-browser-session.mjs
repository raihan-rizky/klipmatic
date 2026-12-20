import { randomUUID } from 'node:crypto'
import { createServerClient } from '@supabase/ssr'
import puppeteer from 'puppeteer-core'

export async function signUpStagingOwner(origin) {
  const jar = new Map()
  const auth = createServerClient(origin.origin, process.env.SUPABASE_ANON_KEY, {
    cookieOptions: { name: 'klipmatic-auth' },
    cookies: {
      getAll: () => [...jar.values()],
      setAll: cookies => cookies.forEach(({ name, value }) => jar.set(name, { name, value })),
    },
  })
  const { data, error } = await auth.auth.signUp({ email: randomUUID() + '@klipmatic.test', password: randomUUID() })
  if (error || !data.session) throw new Error('Could not sign into the isolated browser fixture.')
  return [...jar.values()]
}

export function launchStagingBrowser(origin) {
  // Puppeteer request interception can stall fetches from the export worker.
  return puppeteer.launch({
    executablePath: process.env.BROWSER_EXECUTABLE, headless: true, pipe: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--proxy-server=' + origin.origin,
      '--proxy-bypass-list=<-loopback>;' + origin.host],
    defaultViewport: { width: 1440, height: 900 },
  })
}
