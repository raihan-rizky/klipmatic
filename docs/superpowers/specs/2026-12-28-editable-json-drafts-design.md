# Editable drafts from one JSON response

Production baseline `50dcde7`

## Goal

Open an editable draft as soon as it can render. The reported Diagram Animasi job made seven model calls and left the editor empty after technical validation and visual review rejected all three shots.

## Approaches

1. **Selected.** Request one complete JSON document, validate it locally, and save usable shots. The selected style guides generation. The draft can vary in how closely it matches the reference film.
2. **Considered.** Require a visual review of the complete response before saving. This keeps the reference fidelity check and adds a model call. A rejected review can leave the editor empty.

## Generation and retry

1. Request one complete JSON response from Luna or the user's authorized provider. Include the brief, output settings, selected style reference, and available assets. Use the same response transport for prompt-driven edits and apply each edit only to its selected target.
2. Compile the response into ordinary editable layers. Check layer structure, asset access, timing, and renderer limits. Take film comparison and automatic creative repairs out of the path that saves the draft.
3. Save renderable shots together in one transaction under the active job lease. Use the current composition format and respect edits made while generation runs. If some shots fail validation, label the usable result as a partial draft and record the missing shots for Retry.
4. Distinguish a provider timeout, incomplete JSON, and technical validation failure in the job outcome. If no generated shot can render, fail the attempt and keep the last saved draft available. Retry makes one new request. Use the existing provider authorization, usage accounting, and generation budgets.

## Acceptance

Replay a complete 30-second portrait Diagram Animasi response with renderable shots that the old style review would reject. Verify that one model call produces an editable draft at the requested timing. Check that a complete response with some invalid shots preserves usable work and that Retry fills the gaps. Check truncated JSON, a provider timeout, an expired job lease, and a retry on an older saved run.
