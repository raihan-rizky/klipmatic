from datetime import datetime


class StaleAttempt(RuntimeError):
    """The job was reclaimed; its former owner must stop without settlement."""


class JobError(Exception):
    """Kegagalan job dengan kode stabil.

    Worker tidak pernah menghasilkan teks untuk user; pemetaan kode ke
    kalimat Indonesia ada di apps/web/lib/errorMessages.ts.
    """

    def __init__(self, code: str, message: str = "", terminal: bool = False, *,
                 reason: str | None = None, http_status: int | None = None,
                 retry_after: datetime | None = None, phase: str | None = None,
                 response_from: str | None = None, playback_reason: str | None = None):
        super().__init__(message or code)
        self.code = code
        self.terminal = terminal
        self.reason = reason
        self.http_status = http_status
        self.retry_after = retry_after
        self.phase = phase
        self.response_from = response_from
        self.playback_reason = playback_reason

    @property
    def waits_for_capacity(self) -> bool:
        return self.code == 'RESOURCE_LIMIT' and self.reason == 'CAPACITY'

    @property
    def blocks_source_fallback(self) -> bool:
        """Let the queue enforce upstream cooldowns across all source providers."""
        return (
            self.terminal or self.reason == 'RATE_LIMIT' or self.http_status == 429 or self.retry_after is not None
        )
