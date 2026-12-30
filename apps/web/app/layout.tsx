import './globals.css'
import { AppShell } from '@/components/AppShell'

export const metadata = {
  title: {
    default: 'Klipmatic',
    template: '%s · Klipmatic',
  },
  description: 'Buat video dari prompt, temukan sorotan dari video panjang, dan tambahkan adegan buatanmu ke klip.',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id">
      <body><AppShell>{children}</AppShell></body>
    </html>
  )
}
