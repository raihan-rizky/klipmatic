export const MOTION_STYLES = [
  { id: 'animation-diagram', name: 'Diagram Animasi', description: 'Perlihatkan perubahan jarak, arah, atau isi dengan garis dan penanda yang mengikuti objek.' },
  { id: 'editorial-cutout', name: 'Editorial Cutout', description: 'Perbesar detail penting dan potong mengikuti aksi, dari gerakan pemicu ke reaksi atau hasilnya.' },
] as const

export type MotionStyleId = typeof MOTION_STYLES[number]['id']

export function findMotionStyle(id: unknown) {
  return MOTION_STYLES.find(style => style.id === id)
}
