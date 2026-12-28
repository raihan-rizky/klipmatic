'use client'

import type { ReactNode } from 'react'
import { Library, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import styles from '../hyperframes/layerEditor.module.css'

export interface EditorWorkspaceProps {
  promptPanel?: ReactNode
  header: ReactNode
  preview: ReactNode
  mediaLibrary: ReactNode
  inspector: ReactNode
  timeline: ReactNode
}

export function EditorWorkspace({
  promptPanel,
  header,
  preview,
  mediaLibrary,
  inspector,
  timeline,
}: EditorWorkspaceProps) {
  return (
    <section data-clip-workspace className="editor-workspace -mx-4 min-w-0 border-y border-border bg-background sm:-mx-6 lg:-mx-8">
      {header}
      <div data-clip-work-area className="grid min-h-0 lg:grid-cols-[clamp(11rem,15vw,14rem)_minmax(0,1fr)_clamp(15rem,22vw,20rem)]">
        <aside
          aria-label="Media"
          className={`grid min-w-0 gap-2 border-b border-border bg-surface p-2 lg:block lg:max-h-[60vh] lg:overflow-y-auto lg:border-r lg:border-b-0 lg:p-0 ${
            promptPanel ? 'grid-cols-3' : 'grid-cols-2'
          }`}
        >
          <div className="contents lg:hidden">
            <Sheet>
              <SheetTrigger asChild>
                <Button type="button" variant="secondary" className="w-full px-2" aria-label="Buka media">
                  <Library className="size-4 shrink-0" aria-hidden="true" />
                  Media
                </Button>
              </SheetTrigger>
              <SheetContent aria-label="Media" closeLabel="Tutup media">
                <SheetTitle className="mb-4 pr-12 text-xl font-black">Media</SheetTitle>
                {mediaLibrary}
              </SheetContent>
            </Sheet>
            <Sheet>
              <SheetTrigger asChild>
                <Button type="button" variant="secondary" className="w-full px-2" aria-label="Buka inspector">
                  <SlidersHorizontal className="size-4 shrink-0" aria-hidden="true" />
                  Inspector
                </Button>
              </SheetTrigger>
              <SheetContent aria-label="Inspector" className={styles.clipProperties} aria-describedby={undefined}>
                <SheetTitle className="sr-only">Inspector</SheetTitle>
                {inspector}
              </SheetContent>
            </Sheet>
          </div>
          {promptPanel && <div className="min-w-0 lg:border-b lg:border-border lg:p-3">{promptPanel}</div>}
          <div className="hidden lg:block">{mediaLibrary}</div>
        </aside>
        <div data-clip-preview-column className="min-w-0">{preview}</div>
        <aside
          aria-label="Inspector"
          className={`${styles.clipProperties} hidden max-h-[60vh] overflow-y-auto border-l border-border lg:block`}
        >
          {inspector}
        </aside>
      </div>
      {timeline}
    </section>
  )
}
