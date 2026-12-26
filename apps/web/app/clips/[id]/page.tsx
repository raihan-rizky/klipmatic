import Link from 'next/link'
import { LogIn } from 'lucide-react'
import { redirect } from 'next/navigation'
import { ClipEditor } from '@/components/ClipEditor'
import { StatePanel } from '@/components/StatePanel'
import { Button } from '@/components/ui/button'
import { currentAppUser } from '@/lib/auth/currentUser'
import { sql } from '@/lib/db'
import { tierFor } from '@/lib/generation/access'
import { editorHref, editorReturnPath } from '@/lib/hyperframes/editorLocation'
import { hyperframeExportMode } from '@/lib/hyperframes/exportMode'
import { findCandidatePromotion } from '@/lib/hyperframes/promotion'

export const dynamic = 'force-dynamic'

export default async function ClipPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await currentAppUser()
  const { id } = await params
  if (!user) {
    const login = '/login?' + new URLSearchParams({ returnTo: editorReturnPath('/clips/' + id) })
    return <StatePanel title="Silakan masuk dulu." description="Masuk ke akun untuk membuka editor klip ini." action={<Button asChild><Link href={login}><LogIn className="mr-2 size-4" />Masuk</Link></Button>} />
  }
  const tier = user.operator ? { access: true, manual: true, export: true, generate: true } : await tierFor(sql, user.guest)
  if (!tier.access || !tier.manual) return <p>Editor klip sedang dinonaktifkan.</p>
  const promotion = await findCandidatePromotion(sql, user.id, id)
  if (promotion) redirect(editorHref(promotion.projectId, promotion.revisionId))
  return <ClipEditor clipId={id} ownerId={user.id} exportMode={tier.export ? hyperframeExportMode() : 'paused'}
    generationEnabled={tier.generate && process.env.HYPERFRAMES_ENABLED === 'true'} />
}
