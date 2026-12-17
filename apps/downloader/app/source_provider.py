"""Explicit per-attempt network configuration, never global proxy mutation."""
from __future__ import annotations

import json
import os
import re
import sys
from collections.abc import Mapping
from datetime import datetime
from http.cookiejar import MozillaCookieJar

from app.errors import JobError
from app.source_errors import classify_source_error
from app.subprocesses import run_command

_PROXY_KEYS = {'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'}
DEFAULT_SOURCE_COMMAND_TIMEOUT_SEC = 60


def session_cookie_jar(session):
    jar = MozillaCookieJar(str(session.cookie_file))
    jar.load(ignore_discard=True, ignore_expires=True)
    for cookie in list(jar):
        # The browser's Netscape export uses zero for session-only cookies.
        if cookie.expires == 0:
            cookie.expires, cookie.discard = None, True
        elif cookie.is_expired():
            jar.clear(cookie.domain, cookie.path, cookie.name)
    return jar


def direct_env(base: Mapping[str, str]) -> dict[str, str]:
    result = {key: value for key, value in base.items() if key.lower() not in _PROXY_KEYS}
    for key in _PROXY_KEYS:
        result[key] = result[key.upper()] = '*' if key == 'no_proxy' else ''
    return result


def provider_env(base: Mapping[str, str], session) -> dict[str, str]:
    session.check_source()
    result = direct_env(base)
    for key in _PROXY_KEYS:
        result[key] = result[key.upper()] = '' if key == 'no_proxy' else session.proxy_url
    return result


def source_command(
    args: list[str], *, session, operation: str, timeout_sec: float = DEFAULT_SOURCE_COMMAND_TIMEOUT_SEC,
):
    session.check_source()
    common = ['--ignore-config', '--no-plugin-dirs', '--no-playlist', '--no-warnings',
              '--retries', '0', '--extractor-retries', '0', '--fragment-retries', '0', '--file-access-retries', '0',
              '--socket-timeout', str(min(15, session.operation_timeout(timeout_sec))), '--js-runtimes', 'deno',
              '--proxy', session.proxy_url, '--cookies', str(session.cookie_file), '--user-agent', session.user_agent]
    for value in session.extractor_args:
        common += ['--extractor-args', value]
    try:
        result = run_command([sys.executable, '-m', 'app.source_extract', *common, *args], tool='yt-dlp',
                             operation=operation, timeout_sec=timeout_sec,
                             env=provider_env(os.environ, session), session=session)
    except JobError as error:
        if error.phase is None:
            error.phase = operation
        raise
    if result.returncode:
        try:
            data = json.loads(result.stderr)
            if (not isinstance(data, dict) or not isinstance(data.get('code'), str)
                    or not re.fullmatch('[A-Z_]{1,64}', data['code'])
                    or not isinstance(data.get('reason'), str) or not re.fullmatch('[A-Z_]{1,64}', data['reason'])
                    or type(data.get('terminal')) is not bool):
                raise ValueError()
            status = data.get('http_status')
            if status is not None and (type(status) is not int or not 100 <= status <= 599):
                raise ValueError()
            after = datetime.fromisoformat(data['retry_after']) if data.get('retry_after') else None
            if after is not None and after.tzinfo is None:
                raise ValueError()
        except (ValueError, TypeError, KeyError):
            failure = classify_source_error(result.stderr)
            failure.phase = operation
            raise failure from None
        response_from = data.get('response_from')
        if data['reason'] == 'PROXY_UNAVAILABLE' and response_from == 'proxy' and status is not None and after is None:
            try:
                after = session.proxy_retry_after(status)
            except JobError:
                session.check_active()
        raise JobError(data['code'], 'Source access did not complete.', data['terminal'],
                       reason=data['reason'], http_status=status, retry_after=after, phase=operation,
                       response_from=response_from if response_from in ('proxy', 'source') else None)
    return result
