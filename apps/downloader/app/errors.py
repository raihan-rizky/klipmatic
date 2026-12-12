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
                 retry_after: datetime | None = None):
        super().__init__(message or code)
        self.code = code
        self.terminal = terminal
        self.reason = reason
        self.http_status = http_status
        self.retry_after = retry_after
