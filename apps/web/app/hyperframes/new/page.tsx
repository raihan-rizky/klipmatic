import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

export const metadata: Metadata = { title: 'Hyperframes' }
export const dynamic = 'force-dynamic'

export default function NewHyperframePage() {
  redirect('/editor')
}
