'use client'

import { useId } from 'react'
import { RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import type { AutosaveStatus } from './useEditorAutosave'

const STATUS_LABEL: Record<AutosaveStatus, string> = {
  saved: 'Tersimpan',
  unsaved: 'Belum tersimpan',
  saving: 'Menyimpan…',
  error: 'Gagal menyimpan',
  recovery: 'Draf lokal',
  conflict: 'Konflik versi',
}

const STATUS_CLASS: Record<AutosaveStatus, string> = {
  saved: 'text-muted',
  unsaved: 'text-warning',
  saving: 'text-warning',
  error: 'text-danger',
  recovery: 'text-warning',
  conflict: 'text-warning',
}

export function EditorHeader({
  title,
  duration,
  timingPrecision,
  saveStatus,
  onRetry,
  exporting,
  exportProgress,
  exportSupported,
  exportReason,
  exportBlockedReason,
  onExport,
  generated = false,
  uploading = false,
  returnAction,
}: {
  title: string
  duration: number
  timingPrecision: 'word' | 'estimated'
  saveStatus: AutosaveStatus
  onRetry: () => void
  exporting: boolean
  exportProgress: number
  exportSupported: boolean
  exportReason: string | null
  exportBlockedReason?: string
  onExport: () => void
  generated?: boolean
  uploading?: boolean
  returnAction?: { label: string; disabled: boolean; run: () => void }
}) {
  const exportHintId = useId()
  const action = exporting
    ? `${uploading ? 'Menyimpan video' : generated ? 'Merender' : 'Mengekspor'}… ${Math.round(exportProgress * 100)}%`
    : generated ? 'Render & simpan edit' : 'Ekspor MP4'
  return (
    <TooltipProvider delayDuration={200}>
      <header className="border-b border-border bg-surface px-4 py-3 sm:px-6 lg:px-8 lg:py-2">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 lg:flex lg:items-center lg:gap-3">
            {returnAction
              ? <Button type="button" size="sm" variant="ghost" onClick={returnAction.run}
                className="-ml-3 min-h-11 lg:shrink-0" disabled={returnAction.disabled}>{returnAction.label}</Button>
              : <p className="text-xs font-black uppercase tracking-[0.18em] text-primary lg:shrink-0">Video editor</p>}
            <h1 className="line-clamp-2 text-lg font-black tracking-normal sm:truncate sm:text-2xl">
              {title}
            </h1>
          </div>
          <div className="flex shrink-0 items-center gap-2 sm:max-w-[58%]">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 sm:justify-end">
              <span role="status" className={`text-sm font-bold ${STATUS_CLASS[saveStatus]}`}>
                {STATUS_LABEL[saveStatus]}
              </span>
              {saveStatus === 'error' && (
                <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
                  <RefreshCw className="size-4" aria-hidden="true" />
                  Coba simpan lagi
                </Button>
              )}
              <Badge variant="muted">{duration.toFixed(1)} detik</Badge>
              {!generated && <Badge variant={timingPrecision === 'estimated' ? 'warning' : 'default'}>
                {timingPrecision === 'estimated' ? 'Timing estimasi' : 'Timing presisi'}
              </Badge>}
              {!exportSupported ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Badge variant="warning">Ekspor tidak didukung</Badge>
                  </TooltipTrigger>
                  <TooltipContent>{exportReason}</TooltipContent>
                </Tooltip>
              ) : exportBlockedReason ? (
                <span id={exportHintId} role="status" className="text-xs font-medium text-muted">
                  {exportBlockedReason}
                </span>
              ) : null}
            </div>
            <Button
              type="button"
              className="max-w-[48%] shrink-0 whitespace-normal break-words text-center sm:max-w-[60%]"
              onClick={onExport}
              disabled={exporting || !exportSupported || Boolean(exportBlockedReason)}
              aria-describedby={exportSupported && exportBlockedReason ? exportHintId : undefined}
            >
              {action}
            </Button>
          </div>
        </div>
        {exporting ? (
          <Progress
            value={exportProgress * 100}
            aria-label="Progress ekspor"
            className="mt-2 h-1"
          />
        ) : null}
      </header>
    </TooltipProvider>
  )
}
