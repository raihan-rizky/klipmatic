import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabaseBrowser } from './client'

export function subscribeWithSession(open: (client: ReturnType<typeof supabaseBrowser>) => RealtimeChannel) {
  let stopped = false
  let close: (() => void) | undefined

  async function subscribe() {
    const client = supabaseBrowser()
    const { data: { session } } = await client.auth.getSession()
    if (stopped || !session) return

    // The jobs publication only exposes records to the authenticated owner.
    await client.realtime.setAuth(session.access_token)
    if (stopped) return

    const channel = open(client)
    close = () => { void client.removeChannel(channel) }
  }

  // Both consumers refresh by polling while the session or socket is unavailable.
  void subscribe().catch(() => {})
  return () => {
    stopped = true
    close?.()
  }
}
