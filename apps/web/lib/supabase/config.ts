// Keep browser and server sessions on the same cookie when the server reaches
// self-hosted Supabase through its private Docker address.
export const supabaseCookieOptions = { name: 'klipmatic-auth' }
