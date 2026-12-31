import './globals.css'
import { AppShell } from '@/components/AppShell'

export const metadata = {
  title: {
    default: 'Klipmatic',
    template: '%s · Klipmatic',
  },
  description: 'Ubah video panjang jadi klip vertikal untuk Shorts, Reels, dan TikTok. Pilih sorotan AI, sesuaikan caption, edit dengan prompt, lalu ekspor ke MP4.',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id">
      <body><AppShell>{children}</AppShell></body>
    </html>
  )
}
