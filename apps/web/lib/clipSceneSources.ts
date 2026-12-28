import { createHash, randomUUID } from 'node:crypto'
import type { Sql } from 'postgres'
import { FRAME_ID, parseComposition, type Composition } from '../../../packages/hyperframes/src/layers'
import { layerAssets } from './hyperframes/layerAssets'
import { HyperframeError, notFound, requireId } from './hyperframes/errors'
import { deliverMedia, type MediaObject } from './mediaDelivery'
import { putPrivateR2Bytes, readR2Bytes } from './r2'
import { CLIP_LAYER_SOURCE } from './clipTimelineLayers'

type RetainedImage = MediaObject & { originalKey: string; sha256: string }
type Pin = { id: string; document: Composition; images: Record<string, RetainedImage> }
type Source = {
  id: string
  kind: 'revision' | 'export'
  title: string
  project_id: string
  revision_id: string
  document: Composition
}
const invalid = (message: string) => new HyperframeError('INVALID_SCENE', message)
const json = (value: unknown) => JSON.parse(JSON.stringify(value))
const imageIds = (scene: Composition) => [
  ...new Set(scene.layers.flatMap((layer) => (layer.kind === 'image' && layer.assetId ? [layer.assetId] : []))),
]

export function placementInterval(scene: Composition, groupId: string | null) {
  const group = groupId === null ? undefined : scene.groups.find((item) => item.id === groupId && item.scene)
  if (groupId !== null && !group) throw invalid('This scene group is unavailable.')
  const inFrame = group?.start ?? 0,
    outFrame = group?.end ?? scene.output.fps * scene.output.duration
  if (
    !scene.layers.some((layer) => {
      const parent = scene.groups.find((item) => item.id === layer.groupId)
      return (
        layer.kind !== 'effect' &&
        layer.kind !== 'sound' &&
        (layer.kind !== 'image' || layer.assetId) &&
        !layer.hidden &&
        layer.opacity > 0 &&
        !parent?.hidden &&
        (parent?.opacity ?? 1) > 0 &&
        Math.max(inFrame, layer.start, parent?.start ?? 0) < Math.min(outFrame, layer.end, parent?.end ?? outFrame)
      )
    })
  )
    throw invalid('This scene has no ready visual layers in the selected interval.')
  return { inFrame, outFrame }
}

function parsed(value: unknown) {
  try {
    return parseComposition(value)
  } catch {
    throw invalid('Invalid generated scene document.')
  }
}
export function validatePlacementSources(
  placements: Record<string, { sourceId: string; document: Composition }>,
  pins: Pin[],
) {
  for (const [id, entry] of Object.entries(placements)) {
    if (!id.startsWith('scene:')) throw invalid('Invalid scene placement.')
    if (entry?.sourceId === CLIP_LAYER_SOURCE) {
      if (imageIds(parsed(entry.document)).length) throw invalid('Use the clip media library to add images.')
      continue
    }
    const pin = pins.find((item) => item.id === entry?.sourceId)
    if (!pin) throw invalid('This generated scene is unavailable in this clip.')
    const scene = parsed(entry.document)
    if (
      Object.entries(scene.output).some(
        ([key, value]) => pin.document.output[key as keyof typeof scene.output] !== value,
      ) ||
      imageIds(scene).some((assetId) => !Object.hasOwn(pin.images, assetId))
    )
      throw invalid('Generated scene inputs must match the retained source.')
  }
}

export async function checkClipSceneSources(sql: Sql, owner: string, clipId: string, spec: unknown) {
  const entries = (
    spec as { timeline?: { scenePlacements?: Record<string, { sourceId: string; document: Composition }> } } | null
  )?.timeline?.scenePlacements
  if (entries === undefined) return
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw invalid('Invalid scene placements.')
  const ids = [...new Set(Object.values(entries).map((entry) => entry?.sourceId))].filter(id => id !== CLIP_LAYER_SOURCE)
  ids.forEach(requireId)
  const pins = ids.length ? await sql<
    Pin[]
  >`select s.id,s.document,s.images from clip_scene_sources s join clips c on c.id=s.clip_id
    join projects p on p.id=c.project_id where c.id=${clipId} and p.user_id=${owner} and s.ready and s.id=any(${ids}::uuid[])` : []
  validatePlacementSources(entries, pins)
}

async function destination(sql: Sql, owner: string, clipId: string, lock = false) {
  requireId(clipId)
  const [clip] =
    await sql`select c.project_id from clips c join projects p on p.id=c.project_id where c.id=${clipId}
    and p.user_id=${owner} ${lock ? sql`for no key update of c` : sql``}`
  if (!clip) notFound()
  return String(clip.project_id)
}
function eligible(sql: Sql, owner: string, id?: string) {
  return sql<Source[]>`select s.revision_id as id,'revision' as kind,p.title || ' / v' || r.number as title,
    s.project_id,s.revision_id,s.document from hyperframe_layer_scenes s
    join hyperframe_revisions r on r.id=s.revision_id join projects p on p.id=s.project_id
    where p.user_id=${owner} ${id ? sql`and s.revision_id=${id}` : sql``}
    union all select e.id,'export',p.title || ' / ' || e.label,e.project_id,e.revision_id,e.snapshot
    from hyperframe_exports e join projects p on p.id=e.project_id where e.user_id=${owner} and p.user_id=${owner}
    and e.kind='layers' and e.status='ready' ${id ? sql`and e.id=${id}` : sql``} order by title,id`
}
export async function listSceneSources(sql: Sql, owner: string, clipId: string) {
  await destination(sql, owner, clipId)
  return (await eligible(sql, owner)).flatMap((row) => {
    try {
      const doc = parsed(row.document)
      placementInterval(doc, null)
      const groups = doc.groups
        .filter((group) => group.scene)
        .flatMap((group) => {
          try {
            placementInterval(doc, group.id)
            return [{ id: group.id, name: group.name }]
          } catch {
            return []
          }
        })
      return [{ id: row.id, kind: row.kind, title: row.title, groups }]
    } catch {
      return []
    }
  })
}

export async function pinSceneSource(sql: Sql, owner: string, clipId: string, input: Record<string, unknown>) {
  const { kind, id, requestKey } = input
  requireId(id)
  requireId(requestKey)
  const groupId = input.groupId ?? null
  if (
    (kind !== 'revision' && kind !== 'export') ||
    (groupId !== null && (typeof groupId !== 'string' || !FRAME_ID.test(groupId)))
  )
    throw invalid('Choose a layered revision or saved layer export.')
  const reserved = await sql.begin(async (tx) => {
    const db = tx as unknown as Sql
    const project = await destination(db, owner, clipId, true)
    const [existing] =
      await tx`select * from clip_scene_sources where clip_id=${clipId} and request_key=${requestKey}`
    if (existing) {
      if (existing.origin_id !== id || existing.origin_kind !== kind || existing.group_id !== groupId)
        throw invalid('This insertion key belongs to another source.')
      if (!existing.ready)
        for (const image of Object.values(existing.images as Pin['images'])) {
          await tx`insert into hyperframe_artifact_gc (object_key,project_id,delete_after) values
          (${image.key},${project},now()+interval '24 hours') on conflict (object_key) do update set delete_after=excluded.delete_after`
        }
      return { id: String(existing.id), project }
    }
    const source = (await eligible(db, owner, id)).find((item) => item.kind === kind)
    if (!source) notFound()
    const document = parsed(source.document)
    placementInterval(document, groupId)
    const sourceId = randomUUID()
    const assets = await layerAssets(db, owner, source.project_id, source.revision_id)
    const images = Object.fromEntries(
      imageIds(document).map((assetId) => {
        const image = assets.find((item) => item.assetId === assetId)
        if (!image) throw invalid('A source image is missing.')
        return [
          assetId,
          {
            key: ['clip-scenes', owner, clipId, sourceId, assetId].join('/'),
            originalKey: image.key,
            bytes: Number(image.bytes),
            mimeType: image.mimeType,
            sha256: image.sha256,
          },
        ]
      }),
    )
    await tx`insert into clip_scene_sources (id,clip_id,request_key,origin_kind,origin_id,group_id,document,images)
      values (${sourceId},${clipId},${requestKey},${kind},${id},${groupId},${tx.json(json(document))},${tx.json(json(images))})`
    for (const image of Object.values(images))
      await tx`insert into hyperframe_artifact_gc (object_key,project_id,delete_after)
      values (${image.key},${project},now()+interval '24 hours')`
    return { id: sourceId, project }
  })
  return sql.begin(async (tx) => {
    const [pin] =
      await tx`select s.* from clip_scene_sources s join clips c on c.id=s.clip_id join projects p on p.id=c.project_id
      where s.id=${reserved.id} and c.id=${clipId} and p.user_id=${owner} for update of s`
    if (!pin) notFound()
    const images = pin.images as Pin['images']
    if (!pin.ready) {
      for (const image of Object.values(images)) {
        // Lock the staged cleanup entry throughout copying and publication.
        await tx`insert into hyperframe_artifact_gc (object_key,project_id,delete_after) values
          (${image.key},${reserved.project},now()+interval '24 hours') on conflict (object_key) do update set delete_after=excluded.delete_after`
        const bytes = await readR2Bytes(image.originalKey, 10 * 1024 * 1024)
        if (bytes.length !== image.bytes || createHash('sha256').update(bytes).digest('hex') !== image.sha256)
          throw invalid('The retained source image changed.')
        await putPrivateR2Bytes(image.key, bytes, image.mimeType)
        await tx`update hyperframe_artifact_gc set delete_after=null where object_key=${image.key}`
      }
      await tx`update clip_scene_sources set ready=true where id=${reserved.id}`
    }
    return {
      sourceId: reserved.id,
      document: pin.document as Composition,
      ...placementInterval(pin.document, groupId),
      images: Object.fromEntries(
        Object.keys(images).map((asset) => [
          asset,
          `/api/clips/${clipId}/scene-sources/${reserved.id}/images/${asset}`,
        ]),
      ),
    }
  })
}

export async function deliverSceneImage(
  sql: Sql,
  owner: string,
  clip: string,
  source: string,
  asset: string,
  req: Request,
) {
  ;[clip, source, asset].forEach(requireId)
  const [pin] =
    await sql`select s.images from clip_scene_sources s join clips c on c.id=s.clip_id join projects p on p.id=c.project_id
    where c.id=${clip} and s.id=${source} and p.user_id=${owner} and s.ready`
  const image = pin?.images?.[asset] as RetainedImage | undefined
  if (!image) notFound()
  return deliverMedia(req, image)
}
