from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DOCKERFILE = ROOT / "apps/downloader/Dockerfile"


def test_worker_image_installs_mediapipe_graphics_runtime_and_smoke_checks_detector():
    dockerfile = DOCKERFILE.read_text(encoding="utf-8")

    assert "libgles2" in dockerfile
    assert "libegl1" in dockerfile
    assert "from app.face_focus import _create_detector" in dockerfile
    assert "_create_detector().close()" in dockerfile


def test_worker_image_includes_verifiers_without_runtime_installation():
    dockerfile = DOCKERFILE.read_text()
    assert 'COPY apps/downloader/scripts ./scripts' in dockerfile
    assert 'SOURCE_REVISION' in dockerfile
    assert '"--no-sync"' in dockerfile


def test_startup_validates_runtime_before_database_or_claim(monkeypatch):
    from app import worker
    from app.errors import JobError
    seen = []
    def invalid(*, check_capacity):
        assert check_capacity is False
        seen.append('validation')
        raise JobError('INTERNAL', 'unavailable', True, reason='PROXY_CONFIG')
    monkeypatch.setattr(worker, 'validate_source_runtime', invalid, raising=False)
    monkeypatch.setattr(worker.psycopg, 'connect', lambda *a, **k: seen.append('database'))
    import pytest
    with pytest.raises(JobError, match='unavailable'):
        worker.main()
    assert seen == ['validation']
