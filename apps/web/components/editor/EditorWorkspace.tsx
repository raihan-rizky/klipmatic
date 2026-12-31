'use client'

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { FileText, Library, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import styles from '../hyperframes/layerEditor.module.css'
import workspace from './clipWorkspace.module.css'

export interface EditorWorkspaceProps {
  promptPanel?: ReactNode
  header: ReactNode
  preview: ReactNode
  mediaLibrary: ReactNode
  analysis?: ReactNode
  inspector: ReactNode
  inspectorKey?: string
  timeline: ReactNode
}

export function EditorWorkspace({
  promptPanel,
  header,
  preview,
  mediaLibrary,
  analysis,
  inspector,
  inspectorKey,
  timeline,
}: EditorWorkspaceProps) {
  const [showAnalysis, setShowAnalysis] = useState(Boolean(analysis))
  const inspectorPane = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (inspectorPane.current) inspectorPane.current.scrollTop = 0
  }, [inspectorKey])
  return (
    <section data-clip-workspace className="editor-workspace -mx-4 min-w-0 border-y border-border bg-background sm:-mx-6 lg:-mx-8">
      {header}
      <div data-clip-work-area className="grid min-h-0 md:grid-cols-[minmax(0,1fr)_minmax(17rem,34%)] lg:grid-cols-[clamp(13rem,18vw,17rem)_minmax(0,1fr)_clamp(17rem,22vw,22rem)]">
        <aside
          aria-label="Media"
          className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(6rem,100%),1fr))] gap-2 border-b border-border bg-surface p-2 md:col-span-2 lg:col-span-1 lg:block lg:max-h-[60vh] lg:overflow-y-auto lg:border-r lg:border-b-0 lg:p-0"
        >
          <div className="contents lg:hidden">
            {analysis && <Sheet>
              <SheetTrigger asChild>
                <Button type="button" variant="secondary" className="w-full px-2">
                  <FileText className="size-4 shrink-0" aria-hidden="true" /> Analisis
                </Button>
              </SheetTrigger>
              <SheetContent aria-label="Analisis klip" closeLabel="Tutup analisis" aria-describedby={undefined}>
                <SheetTitle className="pr-12 text-lg font-bold">Analisis klip</SheetTitle>
                {analysis}
              </SheetContent>
            </Sheet>}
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
                <Button type="button" variant="secondary" className="w-full px-2 md:hidden" aria-label="Buka inspector">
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
          <div className="hidden lg:block">
            {analysis && <div className={workspace.resourceTabs} role="group" aria-label="Panel kiri">
              <button type="button" aria-pressed={showAnalysis} onClick={() => setShowAnalysis(true)}>Analisis</button>
              <button type="button" aria-pressed={!showAnalysis} onClick={() => setShowAnalysis(false)}>Media</button>
            </div>}
            {analysis && <div hidden={!showAnalysis}>{analysis}</div>}
            <div hidden={Boolean(analysis) && showAnalysis}>{mediaLibrary}</div>
          </div>
        </aside>
        <div data-clip-preview-column className="min-w-0">{preview}</div>
        <aside
          ref={inspectorPane}
          aria-label="Inspector"
          className={`${styles.clipProperties} hidden max-h-[60vh] overflow-y-auto border-l border-border md:block`}
        >
          {inspector}
        </aside>
      </div>
      <div data-clip-timeline-shell className="min-w-0">{timeline}</div>
    </section>
  )
}
