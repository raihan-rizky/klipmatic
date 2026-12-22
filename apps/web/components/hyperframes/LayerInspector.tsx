'use client'
import { useBalance, AllowanceStatus } from './Allowance'

import { Eye, EyeOff, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { EFFECTS, LAYER_FONTS, SHAPES, SUBTITLE_ANIMATIONS, type Composition, type Layer, type LayerGroup, type Presentation } from '../../../../packages/hyperframes/src/layers'
import { CAMERA_MOVES } from '../../../../packages/hyperframes/src/scene-camera'
import { ACTORS, GESTURES } from '../../../../packages/hyperframes/src/reference-art/data'
import { actionPoses, actionShots, actionStages, type ActionActor, type ActionKey, type ActionScene } from '../../../../packages/hyperframes/src/action-scene/data'
import type { LayerGroupSuggestion, LayerSuggestion, PromptReviewChoice } from '@/lib/hyperframes/layers'
import type { LayerGenerationRun } from '@/lib/hyperframes/generationProgress'
import { LAYER_EASINGS, LINK_STYLES, type ArtLink, type TransformKey } from '../../../../packages/hyperframes/src/layer-art'
import { LayerRunStatus } from './LayerGenerationStrip'
import { layerNames } from './LayerTimeline'
import { getSoundEffect } from '../../../../packages/hyperframes/src/sound-catalog'
import { moveSound, trimSoundStart, type WaitingLayer } from './layerTimelineState'
import styles from './layerEditor.module.css'

function StarterPromptReview({ result, members, busy, onApply }: {
  result: LayerGroupSuggestion; members: Layer[]; busy: boolean; onApply: InspectorProps['onApplyStarterPrompt']
}) {
  const [checked, setChecked] = useState<string[]>([])
  const sets = result.changes.flatMap(change => {
    const member = members.find(layer => layer.id === change.layer.id)
    if (!member || member.kind !== change.layer.kind) return []
    const current = new Map(Object.entries(member))
    const proposed = new Map(Object.entries(change.layer))
    const fields = change.fields.includes('start')
      ? [['start', 'end'], ...change.fields.filter(field => !['start', 'end'].includes(field)).map(field => [field])]
      : change.fields.map(field => [field])
    return fields.map(group => ({ id: member.id, name: member.name, fields: group,
      key: JSON.stringify([member.id, group, group.map(field => current.get(field))]),
      values: Object.fromEntries(group.map(field => [field, current.get(field)])),
      before: group.map(field => String(current.get(field) ?? 'Empty')).join(' – '),
      after: group.map(field => String(proposed.get(field) ?? 'Empty')).join(' – ') }))
  })
  const selected = new Map<string, PromptReviewChoice>()
  for (const item of sets) if (checked.includes(item.key)) {
    const prior = selected.get(item.id)
    selected.set(item.id, { id: item.id, fields: [...(prior?.fields ?? []), ...item.fields], current: { ...prior?.current, ...item.values } })
  }
  return <fieldset className={styles.inspectorNote}>
    <legend>Review starter changes</legend>
    {sets.map(item => <label key={item.key} className={styles.visibilityField}>
      <span>{item.name} · {item.fields.length === 2 ? 'Timing' : item.fields[0]}
        <small>{item.before} → {item.after}</small>
      </span>
      <input type="checkbox" checked={checked.includes(item.key)} onChange={event => {
        const checked = event.currentTarget.checked
        setChecked(current => checked ? [...current, item.key] : current.filter(key => key !== item.key))
      }} />
    </label>)}
    {sets.length > 0 && <button type="button" className={styles.inspectorAction} disabled={busy || selected.size === 0}
      onClick={() => onApply(result, [...selected.values()])}>Apply selected changes</button>}
    {!sets.length && <p>The proposed layers are no longer available.</p>}
  </fieldset>
}

function Numeric({ label, value, min, max, step = 1, disabled, commitOnBlur, onChange, onBlur }: {
  label: string; value: number; min: number; max: number; step?: number | 'any'; disabled?: boolean; commitOnBlur?: boolean
  onChange: (value: number) => void; onBlur?: () => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return <label className={styles.label}>{label}
    <input className={styles.field} type="number" min={min} max={max} step={step} disabled={disabled}
      value={draft ?? value} onChange={event => {
        const input = event.currentTarget
        setDraft(input.value)
        if (!commitOnBlur && input.value && input.validity.valid) onChange(input.valueAsNumber)
      }} onBlur={event => {
        const input = event.currentTarget
        if (commitOnBlur && draft !== null && input.value && input.validity.valid) onChange(input.valueAsNumber)
        setDraft(null)
        onBlur?.()
      }} onKeyDown={event => {
        if (commitOnBlur && event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }} />
  </label>
}

function ActorKeyControls({ actor, onChange, onEndEdit }: {
  actor: ActionActor; onChange: (actor: ActionActor, session?: string) => void; onEndEdit: (session: string) => void
}) {
  const [keyIndex, setKeyIndex] = useState(0)
  const index = Math.min(keyIndex, actor.keys.length - 1)
  const [percent, x, z, yaw, pose] = actor.keys[index]!
  const session = (field: string) => `${actor.id}:${index}:${field}`
  function changeKey(next: ActionKey, field?: string) {
    onChange({ ...actor, keys: actor.keys.map((entry, position) => position === index ? next : entry) }, field && session(field))
  }
  return <>
    <div className={styles.fields}>
      <label className={styles.label}>Keyframe<select className={styles.field} value={index}
        onChange={event => setKeyIndex(Number(event.target.value))}>
        {actor.keys.map(([at], position) => <option key={position} value={position}>{at}% of layer</option>)}
      </select></label>
      <label className={styles.label}>Pose<select className={styles.field} value={pose}
        onChange={event => changeKey([percent, x, z, yaw, event.target.value as ActionKey[4]])}>
        {actionPoses[actor.model].map(value => <option key={value} value={value}>{value}</option>)}
      </select></label>
    </div>
    <div className={styles.fields} key={actor.id + ':' + index}>
      {index > 0 && index < actor.keys.length - 1 && <Numeric label="Time (%)" value={percent}
        min={actor.keys[index - 1]![0] + 1} max={actor.keys[index + 1]![0] - 1}
        onChange={value => changeKey([value, x, z, yaw, pose], 'time')} onBlur={() => onEndEdit(session('time'))} />}
      <Numeric label="Horizontal position" value={x} min={-2.6} max={2.6} step="any"
        onChange={value => changeKey([percent, value, z, yaw, pose], 'x')} onBlur={() => onEndEdit(session('x'))} />
      <Numeric label="Depth" value={z} min={-1.6} max={1.6} step="any"
        onChange={value => changeKey([percent, x, value, yaw, pose], 'depth')} onBlur={() => onEndEdit(session('depth'))} />
      <Numeric label="Facing (°)" value={yaw} min={-180} max={180} step="any"
        onChange={value => changeKey([percent, x, z, value, pose], 'facing')} onBlur={() => onEndEdit(session('facing'))} />
    </div>
  </>
}

const motionFields = [
  { name: 'Horizontal offset', index: 1, min: -.8, max: .8 },
  { name: 'Vertical offset', index: 2, min: -.8, max: .8 },
  { name: 'Key scale', index: 3, min: .1, max: 3 },
  { name: 'Rotation (°)', index: 4, min: -360, max: 360 },
  { name: 'Key opacity', index: 5, min: 0, max: 1 },
  { name: 'Reveal', index: 6, min: 0, max: 1 },
] as const

function ArtKeyControls({ layer, keys, onChange, onEndEdit }: {
  layer: Layer; keys: TransformKey[]; onChange: (patch: Partial<Layer>, session?: string) => void; onEndEdit: (session: string) => void
}) {
  const [selected, setSelected] = useState(0)
  const index = Math.min(selected, keys.length - 1)
  const key = keys[index]!
  function edit(field: number, value: number) {
    const next = [...key] as TransformKey
    next[field] = value
    onChange({ keyframes: keys.map((item, i) => i === index ? next : item) }, session(field))
  }
  const session = (field: number) => layer.id + ':transform:' + index + ':' + field
  return <details className={styles.inspectorDetails}>
    <summary>Object keyframes</summary>
    <div className={styles.fields}>
      <label className={styles.label}>Object keyframe<select className={styles.field} value={index}
        onChange={event => setSelected(Number(event.target.value))}>
        {keys.map(([at], i) => <option key={i} value={i}>{at}% of layer</option>)}
      </select></label>
      <label className={styles.label}>Interpolation<select className={styles.field} value={layer.easing ?? 'smooth'}
        onChange={event => {
          const easing = LAYER_EASINGS.find(value => value === event.target.value)
          if (easing) onChange({ easing })
        }}>{LAYER_EASINGS.map(easing => <option key={easing}>{easing}</option>)}</select></label>
    </div>
    <div className={styles.fields} key={index}>
      {index > 0 && index < keys.length - 1 && <Numeric label="Key time (%)" value={key[0]}
        min={keys[index - 1]![0] + 1} max={keys[index + 1]![0] - 1} onChange={value => edit(0, value)} onBlur={() => onEndEdit(session(0))} />}
      {motionFields.map(field => <Numeric key={field.index} label={field.name} value={key[field.index]}
        min={field.min} max={field.max} step="any" onChange={value => edit(field.index, value)}
        onBlur={() => onEndEdit(session(field.index))} />)}
    </div>
  </details>
}

function ActionControls({ visual, onChange, onEndEdit }: {
  visual: ActionScene; onChange: (visual: ActionScene, session?: string) => void; onEndEdit: (session: string) => void
}) {
  const [actorId, setActorId] = useState(visual.subject)
  const actor = visual.actors.find(item => item.id === actorId) ?? visual.actors[0]!
  const changeActor = (next: ActionActor, session?: string) =>
    onChange({ ...visual, actors: visual.actors.map(item => item.id === actor.id ? next : item) }, session)
  return <details className={styles.inspectorDetails}>
    <summary>2D choreography</summary>
    <p className={styles.inspectorNote}>{visual.action}</p>
    <div className={styles.fields}>
      <label className={styles.label}>Setting<select className={styles.field} value={visual.stage}
        onChange={event => onChange({ ...visual, stage: event.target.value as ActionScene['stage'] })}>
        {actionStages.map(stage => <option key={stage} value={stage}>{stage}</option>)}
      </select></label>
      <label className={styles.label}>Framing<select className={styles.field} value={visual.shot}
        onChange={event => onChange({ ...visual, shot: event.target.value as ActionScene['shot'] })}>
        {actionShots.map(shot => <option key={shot} value={shot}>{shot}</option>)}
      </select></label>
      <label className={styles.label}>Actor<select className={styles.field} value={actor.id}
        onChange={event => setActorId(event.target.value)}>
        {visual.actors.map(item => <option key={item.id} value={item.id}>{item.id} ({item.model})</option>)}
      </select></label>
      <label className={styles.label}>Interaction target<select className={styles.field} value={actor.target ?? ''}
        onChange={event => changeActor({ ...actor, target: event.target.value || undefined })}>
        <option value="">None</option>
        {visual.actors.filter(item => item.id !== actor.id).map(item => <option key={item.id} value={item.id}>{item.id}</option>)}
      </select></label>
    </div>
    <ActorKeyControls key={actor.id} actor={actor} onChange={changeActor} onEndEdit={onEndEdit} />
  </details>
}

interface InspectorProps {
  scene: Composition; layer?: Layer; group?: LayerGroup; waiting?: WaitingLayer; images: Record<string, string>
  pending: WaitingLayer[]; prompt: string; suggestion?: LayerSuggestion
  starterSuggestion?: LayerGroupSuggestion
  onApplyStarterPrompt: (suggestion: LayerGroupSuggestion, selection: PromptReviewChoice[]) => void
  generation?: LayerGenerationRun; generationObservedAt?: string; reconnecting?: boolean; dependencyName?: string
  onLayer: (id: string, patch: Partial<Layer>, session?: string) => void
  onGroup: (id: string, patch: Partial<LayerGroup>) => void
  onGroupShift: (start: number) => void; onEndEdit: (session: string) => void
  onMove: (direction: number) => void; onRemove: () => void; onDetach: () => void; onSelect: (id: string) => void
  onVisibility: (id: string) => void; onEditPending: () => void; onRetry: (runId: string) => void
  onPromptChange: (value: string) => void; onSendPrompt: () => void
  onAcceptSuggestion: (suggestion: LayerSuggestion) => void; onCopySuggestion: (suggestion: LayerSuggestion) => void
  onImage?: (file: File) => void; busy: boolean; generationEnabled: boolean
}

export default function LayerInspector({ scene, layer, group, waiting, images, pending, prompt, suggestion, starterSuggestion, onApplyStarterPrompt, generation,
  generationObservedAt, reconnecting = false, dependencyName, onLayer, onGroup,
  onGroupShift, onEndEdit, onMove, onRemove, onDetach, onSelect, onVisibility, onEditPending, onRetry,
  onPromptChange, onSendPrompt, onAcceptSuggestion, onCopySuggestion, onImage, busy, generationEnabled }: InspectorProps) {
  const [mode, setMode] = useState<'manual' | 'prompt'>('manual')
  const availability = useBalance()
  const [nameDraft, setNameDraft] = useState<string | null>(null)
  const item = layer ?? group
  const generationStatus = generation && <LayerRunStatus run={generation} reconnecting={reconnecting}
    observedAt={generationObservedAt} ready={Boolean(layer)} onRetry={onRetry} />
  if (!item) return <aside id="layer-properties" tabIndex={-1} className={styles.inspector} aria-label="Layer properties">
    <div className={styles.panelTop}><h2>Properties</h2></div>
    {waiting ? <div className={styles.inspectorBody}>
      <h3 className={styles.selectionName}>{waiting.name}</h3>
      {generationStatus}
      <p className={styles.inspectorNote}>{dependencyName ? 'Waiting for ' + dependencyName + '. '
        : !generation ? waiting.status === 'failed' ? 'Generation failed. ' : 'This layer is generating. ' : ''}
        You can start with a manual layer in the same slot.</p>
      <div className={styles.actions}>
        <button type="button" className={styles.inspectorAction} onClick={onEditPending}>Edit manually now</button>
        {waiting.status === 'failed' && !generation?.retryable && <button type="button" className={styles.button} onClick={() => onRetry(waiting.runId)}>Retry generation</button>}
      </div>
    </div> : <p className={styles.inspectorBody}>Select a layer to edit its properties.</p>}
  </aside>

  const limit = scene.output.duration * scene.output.fps
  const textSession = item.id + ':text'
  const edit = (patch: Partial<Layer> & Partial<LayerGroup>, session?: string) => {
    if (layer) onLayer(layer.id, patch, session)
    if (group) onGroup(group.id, patch)
  }
  const parent = scene.groups.find(candidate => candidate.id === layer?.groupId)
  const nameField = <label className={styles.label}>Name
    <input className={styles.field} maxLength={80} value={nameDraft ?? item.name} onChange={event => setNameDraft(event.target.value)}
      onBlur={() => { if (nameDraft?.trim()) edit({ name: nameDraft.trim() }); setNameDraft(null) }} />
  </label>
  if (layer?.kind === 'sound') return <aside id="layer-properties" tabIndex={-1} className={styles.inspector} aria-label="Layer properties">
    <div className={styles.panelTop}><h2>Properties</h2><span>Sound effect</span></div>
    <div className={styles.inspectorBody}>
      <p className={styles.selectionName}>{getSoundEffect(layer.soundId)?.name ?? layer.name}</p>
      {nameField}
      <label className={styles.visibilityField}>
        <span>Mute{parent?.hidden && <small>Parent group is hidden</small>}</span>
        <input type="checkbox" checked={layer.hidden} onChange={() => onVisibility(layer.id)} />
      </label>
      <Numeric label="Volume (%)" min={0} max={100} value={Math.round(layer.volume * 100)}
        onChange={volume => edit({ volume: volume / 100 }, `${layer.id}:volume`)} onBlur={() => onEndEdit(`${layer.id}:volume`)} />
      <fieldset className={styles.timingFields}>
        <legend>Timing</legend>
        <Numeric label="Move to (frame)" min={0} max={limit - layer.end + layer.start} value={layer.start}
          onChange={start => edit(moveSound(layer, start, limit), `${layer.id}:move`)} onBlur={() => onEndEdit(`${layer.id}:move`)} />
        <div className={styles.fields}>
          <Numeric label="Start (frame)" min={0} max={layer.end - 1} value={layer.start} commitOnBlur
            onChange={start => edit(trimSoundStart(layer, start, limit), `${layer.id}:start`)} onBlur={() => onEndEdit(`${layer.id}:start`)} />
          <Numeric label="End (frame)" min={layer.start + 1} max={limit} value={layer.end}
            onChange={end => edit({ end }, `${layer.id}:end`)} onBlur={() => onEndEdit(`${layer.id}:end`)} />
        </div>
      </fieldset>
      {parent && <div className={styles.actions}>
        <button type="button" className={styles.button} onClick={() => onSelect(parent.id)}>Group properties</button>
        <button type="button" className={styles.button} onClick={onDetach}>Remove from group</button>
      </div>}
      <button type="button" className={styles.inspectorDelete} onClick={onRemove}><Trash2 aria-hidden size={15} />Delete layer</button>
    </div>
  </aside>
  const targets = [
    ...scene.groups,
    ...scene.layers.filter(candidate => candidate.kind !== 'effect' && candidate.kind !== 'sound'),
  ]
  const members = group ? scene.layers.filter(candidate => candidate.groupId === group.id) : []
  const groupPending = !!group && pending.some(candidate => candidate.groupId === group.id)
  const missingTarget = layer?.kind === 'effect' && layer.effect !== 'grain' && !targets.some(target => target.id === layer.targetId)
  const layerRun = pending.find(candidate => candidate.id === layer?.id)
  const canPrompt = (!!layer || members.some(member => member.kind !== 'sound')) && generationEnabled
  const showingPrompt = canPrompt && mode === 'prompt'

  return <aside id="layer-properties" tabIndex={-1} className={styles.inspector} aria-label="Layer properties">
    <div className={styles.panelTop}><h2>Properties</h2><span>{layer ? layerNames[layer.kind] : group?.scene ? 'Scene' : 'Style group'}</span></div>
    <div className={styles.inspectorBody}>
      <h3 className={styles.selectionName}>{item.name}</h3>
      {generationStatus}
      {canPrompt && <div className={styles.inspectorModes} role="group" aria-label="Layer editing mode">
        <button type="button" aria-pressed={!showingPrompt} onClick={() => setMode('manual')}>Manual edit</button>
        <button type="button" aria-pressed={showingPrompt} onClick={() => setMode('prompt')}>{group ? 'Starter prompt' : 'Layer prompt'}</button>
      </div>}

      {showingPrompt ? <>
        {!generation && layerRun?.status === 'pending' && <p className={styles.inspectorNote} role="status">Generating changes. You can keep editing.</p>}
        {!generation && layerRun?.status === 'failed' && <div className={styles.inspectorNote} role="status">The layer prompt failed. <button type="button" className={styles.inlineAction} onClick={() => onRetry(layerRun.runId)}>Retry</button></div>}
        <form onSubmit={event => { event.preventDefault(); if (availability.canPrompt) onSendPrompt() }}>
          <label className={styles.label}>{group ? 'Prompt for this starter' : 'Prompt for this layer'}
            <textarea className={styles.field} rows={4} value={prompt} maxLength={availability.balance?.tier.layerPrompt ?? 4000}
              onChange={event => onPromptChange(event.target.value)} required />
          </label>
          <AllowanceStatus layer />
          <button type="submit" className={styles.inspectorAction} disabled={!availability.canPrompt || busy || Boolean(generation && !generation.finishedAt) || layerRun?.status === 'pending' || !prompt.trim()}>
            {group ? 'Generate starter edit' : 'Generate layer edit'}
          </button>
        </form>
        {starterSuggestion && (starterSuggestion.applied
          ? <p role="status" className={styles.inspectorNote}>Starter prompt changes applied.</p>
          : <StarterPromptReview key={starterSuggestion.id} result={starterSuggestion} members={members} busy={busy} onApply={onApplyStarterPrompt} />)}
        {suggestion && (suggestion.applied
          ? <p className={styles.inspectorNote} role="status">Prompt changes applied.</p>
          : <div className={styles.inspectorNote}>
            <strong>Prompt result ready</strong>
            <p>Review the result before applying it to your edited layer.</p>
            {'text' in suggestion.layer && <p className={styles.suggestedText}>{suggestion.layer.text}</p>}
            {suggestion.layer.kind === 'action' && <p className={styles.suggestedText}>{suggestion.layer.visual.action}</p>}
            <div className={styles.actions}>
              <button type="button" className={styles.inspectorAction} onClick={() => onAcceptSuggestion(suggestion)}>Apply result</button>
              <button type="button" className={styles.button} onClick={() => onCopySuggestion(suggestion)}>Add as a new layer</button>
            </div>
          </div>)}
      </> : <>
        {layer?.kind === 'text' && <label className={styles.label}>On-screen text
          <textarea className={styles.field} rows={3} maxLength={1200} value={layer.text}
            onChange={event => edit({ text: event.target.value }, textSession)} onBlur={() => onEndEdit(textSession)} />
        </label>}
        {layer?.kind === 'text' && <label className={styles.label}>Subtitle animation
          <select className={styles.field} value={layer.subtitleAnimation ?? 'none'} onChange={event => {
            const subtitleAnimation = SUBTITLE_ANIMATIONS.find(value => value === event.target.value)
            if (subtitleAnimation) edit({ subtitleAnimation })
          }}>
            <option value="none">None</option><option value="fade-up">Fade up</option>
            <option value="word-reveal">Word by word</option><option value="line-wipe">Line wipe</option>
          </select>
        </label>}
        {group && <fieldset className={styles.timingFields}>
          <legend>2D camera</legend>
          <div className={styles.fields}>
            <label className={styles.label}>Camera move<select className={styles.field} value={group.camera?.move ?? 'locked'}
              onChange={event => {
                const move = CAMERA_MOVES.find(value => value === event.target.value)
                if (move) onGroup(group.id, { camera: { move, amount: group.camera?.amount ?? .08 } })
              }}>
              <option value="locked">Locked</option><option value="push-in">Push in</option><option value="pull-out">Pull back</option>
              <option value="pan-left">Pan left</option><option value="pan-right">Pan right</option>
            </select></label>
            {group.camera && group.camera.move !== 'locked' && <Numeric label="Travel (%)" min={0} max={16}
              value={Math.round(group.camera.amount * 100)} onChange={value => onGroup(group.id, { camera: { ...group.camera!, amount: value / 100 } })} />}
          </div>
        </fieldset>}
        {((suggestion && !suggestion.applied) || (starterSuggestion && !starterSuggestion.applied)) && canPrompt &&
          <button type="button" className={styles.inlineAction} onClick={() => setMode('prompt')}>Review prompt result</button>}
        <label className={styles.visibilityField}>{item.hidden || parent?.hidden ? <EyeOff aria-hidden size={17} /> : <Eye aria-hidden size={17} />}
          <span>Visibility <small>{item.hidden ? 'Hidden' : parent?.hidden ? 'Parent group is hidden' : 'Visible'}</small></span>
          <input type="checkbox" aria-label="Show layer in preview and export" checked={!item.hidden} onChange={() => onVisibility(item.id)} />
        </label>
        <fieldset className={styles.timingFields}>
          <legend>Timing</legend>
          <div className={styles.fields}>
            <Numeric label="Start (frame)" min={0} max={item.end - 1} value={item.start} onChange={start => edit({ start })} />
            <Numeric label="End (frame)" min={item.start + 1} max={limit} value={item.end} onChange={end => edit({ end })} />
          </div>
        </fieldset>

        {layer?.kind === 'action' && <ActionControls key={layer.id} visual={layer.visual}
          onChange={(visual, session) => edit({ visual }, session && item.id + ':' + session)}
          onEndEdit={session => onEndEdit(item.id + ':' + session)} />}
        {layer?.kind === 'motion' && layer.part.type === 'actor' && <details className={styles.inspectorDetails}>
          <summary>2D choreography</summary>
          <ActorKeyControls key={layer.id} actor={layer.part.actor} onChange={(actor, session) =>
            edit({ part: { ...layer.part, type: 'actor', actor } }, session && item.id + ':' + session)}
            onEndEdit={session => onEndEdit(item.id + ':' + session)} />
        </details>}
        {layer?.keyframes && <ArtKeyControls key={layer.id} layer={layer} keys={layer.keyframes} onChange={edit} onEndEdit={onEndEdit} />}
        <details className={styles.inspectorDetails}>
          <summary>Appearance and layout</summary>
          {nameField}
          {layer?.kind === 'text' && <>
            <label className={styles.label}>Font<select className={styles.field} value={layer.font} onChange={event => edit({ font: event.target.value })}>
              {LAYER_FONTS.map(font => <option key={font}>{font}</option>)}
            </select></label>
            <div className={styles.fields}>
              <Numeric label="Size (%)" min={1} max={45} value={Math.round(layer.size * 100)} onChange={size => edit({ size: size / 100 })} />
              <label className={styles.label}>Alignment<select className={styles.field} value={layer.align} onChange={event => edit({ align: event.target.value as typeof layer.align })}>
                <option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>
              </select></label>
            </div>
          </>}
          {layer && 'color' in layer && (layer.kind !== 'shape' || (!layer.figure && !layer.model && !layer.painting && !layer.drawing?.every(path => path.color))) &&
            <label className={styles.label}>Color<input className={styles.field} type="color" value={layer.color} onChange={event => edit({ color: event.target.value })} /></label>}
          {layer?.kind === 'shape' && layer.drawing?.map((path, index, paths) => path.color &&
            <label key={index} className={styles.label}>Path {index + 1} color
              <input className={styles.field} type="color" value={path.color} onChange={event => edit({
                drawing: paths.map((part, i) => i === index ? { ...part, color: event.target.value } : part),
              })} />
            </label>)}
          {layer?.kind === 'motion' && layer.part.type === 'actor' && layer.part.actor.color &&
            <label className={styles.label}>Color<input className={styles.field} type="color" value={layer.part.actor.color}
              onChange={event => {
                const part = layer.part
                if (part.type === 'actor') edit({ part: { ...part, actor: { ...part.actor, color: event.target.value } } })
              }} /></label>}
          {layer?.kind === 'motion' && layer.part.type === 'stage' &&
            <label className={styles.label}>Setting<select className={styles.field} value={layer.part.stage}
              onChange={event => edit({ part: { type: 'stage', style: layer.part.style, stage: event.target.value as ActionScene['stage'] } })}>
              {actionStages.map(stage => <option key={stage} value={stage}>{stage}</option>)}
            </select></label>}
          {layer?.kind === 'shape' && layer.link && <label className={styles.label}>Connector<select className={styles.field}
            value={layer.link.style} onChange={event => {
              const style = LINK_STYLES.find(value => value === event.target.value)
              if (style) edit({ link: { ...layer.link!, style } satisfies ArtLink })
            }}>{LINK_STYLES.map(style => <option key={style}>{style}</option>)}</select></label>}
          {layer?.kind === 'image' && <>
            <label className={styles.label}>Image<select className={styles.field} value={layer.assetId ?? ''} onChange={event => edit({ assetId: event.target.value || null })}>
              <option value="">Choose an image</option>{Object.keys(images).map((id, index) => <option key={id} value={id}>Image {index + 1}</option>)}
            </select></label>
            {onImage && <label className={styles.label}>Upload image<input className={styles.field} disabled={busy} type="file" accept="image/png,image/jpeg,image/webp"
              onChange={event => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (file) onImage(file)
              }} /></label>}
            <label className={styles.label}>Fit<select className={styles.field} value={layer.fit} onChange={event => edit({ fit: event.target.value as typeof layer.fit })}>
              <option value="cover">Cover</option><option value="contain">Contain</option>
            </select></label>
          </>}
          {layer?.kind === 'shape' && layer.figure && <>
            {([['actor', 'Character', ACTORS], ['gesture', 'Gesture', GESTURES],
              ['facing', 'Facing', ['left', 'right']], ['crop', 'Framing', ['full', 'bust']]] as const).map(([field, label, options]) =>
              <label className={styles.label} key={field}>{label}<select className={styles.field} value={layer.figure![field]}
                onChange={event => edit({figure: {...layer.figure!, [field]: event.target.value}})}>
                {options.map(option => <option key={option}>{option}</option>)}</select></label>)}
          </>}
          {layer?.kind === 'shape' && layer.painting?.map((piece, index, pieces) =>
            <label key={index} className={styles.label}>Contour {index + 1} color<input type="color" className={styles.field}
              value={piece.color} onChange={event => edit({painting: pieces.map((p,i) => i === index ? {...p,color:event.target.value} : p)})} /></label>)}
          {layer?.kind === 'shape' && layer.model && <Numeric label="Camera orbit (degrees)" min={-180} max={180}
            value={layer.model.orbit} onChange={orbit => edit({model: {...layer.model!, orbit}})} />}
          {layer?.kind === 'shape' && !layer.link && !layer.drawing && !layer.figure && !layer.model && !layer.painting && <label className={styles.label}>Shape<select className={styles.field} value={layer.shape} onChange={event => edit({ shape: event.target.value as typeof layer.shape })}>
            {SHAPES.map((shape, index) => <option key={shape} value={shape}>{['Rectangle', 'Ellipse', 'Triangle', 'Grid', 'Gradient'][index]}</option>)}
          </select></label>}
          {layer?.kind === 'effect' && <>
            <label className={styles.label}>Effect<select className={styles.field} value={layer.effect} onChange={event => edit({ effect: event.target.value as typeof layer.effect })}>
              {EFFECTS.map((effect, index) => <option key={effect} value={effect}>{['Kinetic Type', 'Soft Focus', 'Analog Film', 'Text Snap', 'Wipe', 'Bounce In', 'Heartbeat'][index]}</option>)}
            </select></label>
            {layer.effect !== 'grain' && <label className={styles.label}>Effect target<select className={styles.field} value={missingTarget ? '' : layer.targetId ?? ''} onChange={event => edit({ targetId: event.target.value || null })}>
              <option value="">Choose a target</option>{targets.map(target => <option key={target.id} value={target.id}>{target.name}</option>)}
            </select></label>}
            {missingTarget && <p className={styles.inspectorNote}>Choose a target to preview this effect.</p>}
            <Numeric label="Intensity (%)" min={0} max={100} value={Math.round(layer.intensity * 100)} onChange={intensity => edit({ intensity: intensity / 100 })} />
          </>}
          {group && <>
            <label className={styles.label}>Timeline presentation<select className={styles.field} value={group.presentation} onChange={event => edit({ presentation: event.target.value as Presentation })}>
              <option value="grouped">One group</option><option value="separate">Separate layers</option>
            </select></label>
            <Numeric label="Move group to (frame)" value={group.start} disabled={groupPending}
              min={group.start - Math.min(group.start, ...members.map(member => member.start))}
              max={group.start + limit - Math.max(group.end, ...members.map(member => member.end))} onChange={onGroupShift} />
            {groupPending && <p className={styles.inspectorNote}>You can move the group when its layers finish generating.</p>}
          </>}
          <div className={styles.fields}>
            <Numeric label="X position (%)" min={-200} max={200} value={Math.round(item.x * 100)} onChange={x => edit({ x: x / 100 })} />
            <Numeric label="Y position (%)" min={-200} max={200} value={Math.round(item.y * 100)} onChange={y => edit({ y: y / 100 })} />
            {layer && <><Numeric label="Width (%)" min={1} max={200} value={Math.round(layer.width * 100)} onChange={width => edit({ width: width / 100 })} />
              <Numeric label="Height (%)" min={1} max={200} value={Math.round(layer.height * 100)} onChange={height => edit({ height: height / 100 })} /></>}
            {group && <Numeric label="Scale (%)" min={5} max={400} value={Math.round(group.scale * 100)} onChange={scale => edit({ scale: scale / 100 })} />}
            <Numeric label="Opacity (%)" min={0} max={100} value={Math.round(item.opacity * 100)} onChange={opacity => edit({ opacity: opacity / 100 })} />
          </div>
          <div className={styles.actions}>
            <button type="button" className={styles.button} onClick={() => onMove(1)}>Move up</button>
            <button type="button" className={styles.button} onClick={() => onMove(-1)}>Move down</button>
            {parent && <>
              <button type="button" className={styles.button} onClick={() => onSelect(parent.id)}>Group properties</button>
              <button type="button" className={styles.button} onClick={onDetach}>Remove from group</button>
            </>}
          </div>
        </details>
      </>}
      <button type="button" className={styles.inspectorDelete} onClick={onRemove}><Trash2 aria-hidden size={15} />Delete {group ? 'group' : 'layer'}</button>
    </div>
  </aside>
}
