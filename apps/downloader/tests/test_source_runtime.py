import subprocess
from types import SimpleNamespace

import pytest
from app.errors import JobError
from app.source_runtime import validate_source_runtime


@pytest.fixture(autouse=True)
def linux_runtime(monkeypatch):
    monkeypatch.setattr('app.source_runtime.sys', SimpleNamespace(platform='linux'))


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
        assert 0 < options['timeout'] < 300
        seen.append('offline')
        return SimpleNamespace(returncode=0, stdout='{"ok":true}')
    monkeypatch.setattr('app.source_runtime.subprocess.run', run)
    monkeypatch.setattr('app.source_runtime.ensure_capacity', lambda limits: seen.append('capacity'))
    validate_source_runtime()
    assert seen == ['offline', 'capacity']


@pytest.mark.parametrize('timeout_result', ['exit', 'expired'])
def test_slow_preflight_retries_once_before_checking_capacity(monkeypatch, caplog, timeout_result):
    monkeypatch.setenv('CLIPROXY_SESSION_CONFIG_FILE', '/private/config.json')
    timeouts = []

    def run(command, **options):
        timeouts.append(options['timeout'])
        if len(timeouts) == 1:
            if timeout_result == 'expired':
                raise subprocess.TimeoutExpired(command, options['timeout'], output='private output')
            return subprocess.CompletedProcess(command, 124, 'private output', '')
        return subprocess.CompletedProcess(command, 0, '{"ok":true}', '')

    monkeypatch.setattr('app.source_runtime.subprocess.run', run)
    capacity_checks = []
    monkeypatch.setattr('app.source_runtime.ensure_capacity', lambda limits: capacity_checks.append(len(timeouts)))

    validate_source_runtime()

    assert capacity_checks == [2]
    assert 15 < timeouts[0] < timeouts[1]
    assert sum(timeouts) <= 300
    retries = [record.event_fields for record in caplog.records if record.message == 'worker.startup.retry']
    assert len(retries) == 1
    assert retries[0]['reason'] == 'BROWSER_TIMEOUT'
    assert 'private output' not in caplog.text


def test_preflight_exhaustion_reports_browser_timeout(monkeypatch):
    monkeypatch.setenv('CLIPROXY_SESSION_CONFIG_FILE', '/private/config.json')
    attempts = []

    def run(command, **options):
        attempts.append(options['timeout'])
        return subprocess.CompletedProcess(command, 137, '', 'private error')

    monkeypatch.setattr('app.source_runtime.subprocess.run', run)
    monkeypatch.setattr('app.source_runtime.ensure_capacity', lambda limits: pytest.fail('must not report capacity'))

    with pytest.raises(JobError) as caught:
        validate_source_runtime()

    assert caught.value.reason == 'BROWSER_TIMEOUT'
    assert len(attempts) == 2
    assert 'private error' not in str(caught.value)
