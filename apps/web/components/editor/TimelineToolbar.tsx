'use client'

import {
  Keyboard,
  Pause,
  Play,
  Redo2,
  Scissors,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TimelineFitButton } from '../hyperframes/TimelineFitButton'
import styles from '../hyperframes/layerEditor.module.css'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'

function KbdHint({ keys }: { keys: string }) {
  return (
    <span className="ml-1 rounded border border-border bg-surface-soft px-1 font-mono text-[10px]">
      {keys}
    </span>
  )
}

function ToolButton({
  label,
  keys,
  children,
  ...buttonProps
}: React.ComponentProps<typeof Button> & { label: string; keys?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" {...buttonProps}>{children}</Button>
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {keys ? <KbdHint keys={keys} /> : null}
      </TooltipContent>
    </Tooltip>
  )
}

export function TimelineToolbar({
  playing,
  canEdit,
  canDelete = canEdit,
  canUndo,
  canRedo,
  fitted,
  onTogglePlay,
  onSplit,
  onDelete,
  onUndo,
  onRedo,
  onZoomIn,
  onZoomOut,
  onFit,
  onShowShortcuts,
}: {
  canDelete?: boolean
  playing: boolean
  canEdit: boolean
  canUndo: boolean
  canRedo: boolean
  fitted: boolean
  onTogglePlay: () => void
  onSplit: () => void
  onDelete: () => void
  onUndo: () => void
  onRedo: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onFit: () => void
  onShowShortcuts: () => void
}) {
  return (
    <TooltipProvider delayDuration={200}>
      <div className={styles.clipTimelineTransport} role="group" aria-label="Kontrol timeline">
        <ToolButton label={playing ? 'Pause' : 'Play'} keys="Spasi" size="icon" variant="ghost" aria-label={playing ? 'Pause' : 'Play'} onClick={onTogglePlay}>
          {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
        </ToolButton>
        <ToolButton label="Split" keys="S" size="sm" className="min-h-11 min-w-11" variant="ghost" aria-label="Split" disabled={!canEdit} onClick={onSplit}>
          <Scissors className="size-4" />
          <span className="hidden sm:inline">Split</span>
        </ToolButton>
        <ToolButton label="Hapus" keys="Del" size="sm" className="min-h-11 min-w-11" variant="ghost" aria-label="Hapus" disabled={!canDelete} onClick={onDelete}>
          <Trash2 className="size-4" />
          <span className="hidden sm:inline">Hapus</span>
        </ToolButton>
        <span className="mx-1 hidden h-6 w-px bg-border md:block" aria-hidden="true" />
        <ToolButton label="Undo" keys="Ctrl+Z" size="icon" variant="ghost" aria-label="Undo" disabled={!canUndo} onClick={onUndo}>
          <Undo2 className="size-4" />
        </ToolButton>
        <ToolButton label="Redo" keys="Ctrl+Shift+Z" size="icon" variant="ghost" aria-label="Redo" disabled={!canRedo} onClick={onRedo}>
          <Redo2 className="size-4" />
        </ToolButton>
        <div className="ml-auto flex items-center gap-0.5">
          <ToolButton label="Perkecil timeline" size="icon" variant="ghost" aria-label="Perkecil timeline" disabled={fitted} onClick={onZoomOut}>
            <ZoomOut className="size-4" />
          </ToolButton>
          <TimelineFitButton fitted={fitted} onFit={onFit} />
          <ToolButton label="Perbesar timeline" size="icon" variant="ghost" aria-label="Perbesar timeline" onClick={onZoomIn}>
            <ZoomIn className="size-4" />
          </ToolButton>
          <ToolButton label="Daftar shortcut" keys="?" size="icon" variant="ghost" aria-label="Shortcut keyboard" onClick={onShowShortcuts}>
            <Keyboard className="size-4" />
          </ToolButton>
        </div>
      </div>
    </TooltipProvider>
  )
}
