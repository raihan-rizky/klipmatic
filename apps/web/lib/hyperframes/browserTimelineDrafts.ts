import type { EncodedTimelineExport } from './browserSave'
import { deleteRecovery, listRecovery, putRecovery, type RecoveryRecord } from './editorRecoveryStore'

export interface TimelineDraftScope {
  ownerId: string
  projectId: string
  clipId: string
}

type TimelineDraft = EncodedTimelineExport & RecoveryRecord

function recoveryScope({ ownerId, projectId, clipId }: TimelineDraftScope) {
  return { ownerId, projectId, revisionId: clipId }
}

export async function readTimelineDrafts(scope: TimelineDraftScope): Promise<EncodedTimelineExport[]> {
  return listRecovery<TimelineDraft>('timeline-exports', recoveryScope(scope))
}

export async function storeTimelineDraft(scope: TimelineDraftScope, file: EncodedTimelineExport): Promise<void> {
  const entry: TimelineDraft = { ...recoveryScope(scope), ...file, id: file.requestKey, updatedAt: Date.now() }
  await putRecovery('timeline-exports', entry)
}

export async function deleteTimelineDraft(scope: TimelineDraftScope, requestKey: string): Promise<void> {
  await deleteRecovery('timeline-exports', recoveryScope(scope), requestKey)
}
