import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { supabaseCookieOptions } from './config'

export async function supabaseServer() {
  const store = await cookies()
  return createServerClient(
    process.env.SUPABASE_INTERNAL_URL || process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookieOptions: supabaseCookieOptions,
      // Parameter setAll dianotasi eksplisit: opsi `cookies` bertipe union
      // dengan bentuk deprecated, sehingga TypeScript tidak dapat memilih
      // anggota union untuk pengetikan kontekstual dan parameternya jatuh
      // ke implicit any.
      cookies: {
        getAll() {
          return store.getAll()
        },
        setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => store.set(name, value, options))
          } catch {
            // Server Components can read cookies but cannot persist refreshes.
            // Middleware owns that response-level cookie update.
          }
        },
      },
    },
  )
}
