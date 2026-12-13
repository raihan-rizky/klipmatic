from types import SimpleNamespace

import pytest
from app.errors import JobError
from app.source_runtime import validate_source_runtime


def test_runtime_configuration_is_required_before_spawning(monkeypatch):
    monkeypatch.delenv('CLIPROXY_SESSION_CONFIG_FILE', raising=False)
    monkeypatch.setattr('app.source_runtime.subprocess.run', lambda *a, **k: pytest.fail('must not spawn'))
    with pytest.raises(JobError) as caught:
        validate_source_runtime()
    assert caught.value.reason == 'PROXY_CONFIG'


@pytest.mark.parametrize('output', ['private secret', '[]', '{"ok":false,"reason":"private secret"}'])
def test_preflight_untrusted_output_is_never_propagated(monkeypatch, output):
    monkeypatch.setenv('CLIPROXY_SESSION_CONFIG_FILE', '/private/config.json')
    monkeypatch.setattr('app.source_runtime.subprocess.run', lambda *a, **k: SimpleNamespace(returncode=1, stdout=output))
    with pytest.raises(JobError) as caught:
        validate_source_runtime()
    assert caught.value.reason == 'BROWSER_CONFIG'
    assert 'private secret' not in str(caught.value)


def test_preflight_does_not_inherit_global_proxy_or_allocate_browser(monkeypatch):
    monkeypatch.setenv('CLIPROXY_SESSION_CONFIG_FILE', '/private/config.json')
    monkeypatch.setenv('HTTPS_PROXY', 'https://private-secret')
    seen = []
    def run(command, **options):
        assert options['env']['HTTPS_PROXY'] == ''
        assert command[-1].endswith('preflight.mjs')
        assert options['timeout'] == 15
        seen.append('offline')
        return SimpleNamespace(returncode=0, stdout='{"ok":true}')
    monkeypatch.setattr('app.source_runtime.subprocess.run', run)
    monkeypatch.setattr('app.source_runtime.ensure_capacity', lambda limits: seen.append('capacity'))
    validate_source_runtime()
    assert seen == ['offline', 'capacity']
