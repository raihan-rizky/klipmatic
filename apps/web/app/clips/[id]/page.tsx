import Link from 'next/link'
import { LogIn } from 'lucide-react'
import { ClipEditor } from '@/components/ClipEditor'
import { StatePanel } from '@/components/StatePanel'
import { Button } from '@/components/ui/button'
import { currentAppUser } from '@/lib/auth/currentUser'
import { editorReturnPath } from '@/lib/hyperframes/editorLocation'
import { hyperframeExportMode } from '@/lib/hyperframes/exportMode'

export const dynamic = 'force-dynamic'

export default async function ClipPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await currentAppUser()
  const { id } = await params
  if (!user) {
    const login = '/login?' + new URLSearchParams({ returnTo: editorReturnPath('/clips/' + id) })
    return <StatePanel title="Silakan masuk dulu." description="Masuk ke akun untuk membuka editor klip ini." action={<Button asChild><Link href={login}><LogIn className="mr-2 size-4" />Masuk</Link></Button>} />
  }
  return <ClipEditor clipId={id} ownerId={user.id} exportMode={hyperframeExportMode()} generationEnabled={process.env.HYPERFRAMES_ENABLED === 'true'} />
}
