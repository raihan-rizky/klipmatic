# Reference review recovery

A failed Chromium render can end a generated video even after Luna has produced usable shots. Preserve the visual review requirement and recover locally when the browser fails. Use the existing per-shot repair flow for faulty artwork.

## Approaches

The chosen approach keeps the current worker. It retries a transient renderer failure once and falls back to reviewing individual shots when a batch cannot render. A whole-job retry would require a durable checkpoint for candidate artwork to avoid dispatching another metered provider call. That wider change is unnecessary for local renderer recovery.

## Behavior

- Retry a transient browser failure once in a fresh browser. Share a 240-second browser budget across the batch and its fallback, with at most 75 seconds per browser invocation in this path.
- If a batch still fails, review its shots individually. Send the surviving frame strips to the existing reviewer together. Preserve approved shots and send artwork failures through the existing repair flow.
- Give a persistent runtime outage a clear retryable-in-the-editor message. A missing renderer is terminal and requires operator attention. Both paths preserve previously approved shots and existing personal-key authorization limits.
- After shot intervals are locked, use the existing weight fallback of 3 for invalid weights. The shot must still demonstrate visible action and satisfy style review.
- Log structured stage, reason, duration, and shot IDs. Keep the original prompt, assets, generated frames, and raw browser diagnostics out of production logs.
