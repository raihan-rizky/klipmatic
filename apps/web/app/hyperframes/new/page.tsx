import type { Metadata } from 'next'
import { HyperframeWorkspace } from '@/components/hyperframes/HyperframeWorkspace'

export const metadata: Metadata = { title: 'Hyperframes' }
export const dynamic = 'force-dynamic'

export default function NewHyperframePage() {
  return <HyperframeWorkspace generationEnabled={process.env.HYPERFRAMES_ENABLED === 'true'} />
}
