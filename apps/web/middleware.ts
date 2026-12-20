import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { GUEST_COOKIE } from '@/lib/auth/currentUser'
import { supabaseCookieOptions } from '@/lib/supabase/config'

export async function middleware(request: NextRequest) {
  const newGuestId = process.env.NODE_ENV !== 'production' && process.env.ALLOW_GUEST_ACCESS === 'true' && !request.cookies.get(GUEST_COOKIE)?.value
    ? crypto.randomUUID()
    : null
  if (newGuestId) request.cookies.set(GUEST_COOKIE, newGuestId)
  let response = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.SUPABASE_INTERNAL_URL || process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookieOptions: supabaseCookieOptions,
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          response = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          )
        },
      },
    },
  )

  // API routes validate once, using their own cookie-writing server client.
  if (!request.nextUrl?.pathname.startsWith('/api/')) await supabase.auth.getUser()
  if (newGuestId) {
    response.cookies.set(GUEST_COOKIE, newGuestId, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 30,
    })
  }
  return response
}

export const config = {
  matcher: [
    '/((?!api/health$|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
