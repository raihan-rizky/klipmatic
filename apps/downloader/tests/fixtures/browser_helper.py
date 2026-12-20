"""Bounded JSONL process fixture; no browser or external network."""
import json
import signal
import sys
import time
from pathlib import Path

start = json.loads(sys.stdin.readline())
profile = Path(start['payload']['profileDir'])
profile.mkdir()
(profile/'cookies.txt').write_text('private-cookie')

def close(*_):
    print(json.dumps({'event': 'proxy_bytes', 'bytes': 768}), flush=True)
    (profile.parent/'fixture-closed').write_text('closed')
    raise SystemExit(0)

signal.signal(signal.SIGTERM, close)
sys.stderr.write('private-password' * 10000)
sys.stderr.flush()
mode = sys.argv[1]
if mode == 'bad':
    print('private-password invalid-frame', flush=True)
    time.sleep(60)
elif mode == 'stall':
    time.sleep(60)
elif mode == 'bootstrap-proxy-error':
    failure = {
        'category': 'PROXY_UNAVAILABLE', 'httpStatus': 404, 'phase': 'browser_egress',
        'responseFrom': 'proxy', 'details': 'private-proxy-details',
    }
    print(json.dumps({'id': start['id'], 'event': 'bootstrap_retry', 'data': failure}), flush=True)
    print(json.dumps({'id': start['id'], 'error': {**failure, 'phase': 'allocate_proxy'}}), flush=True)
    time.sleep(60)
else:
    print(json.dumps({'id': start['id'], 'event': 'lease_verified', 'data': {'egressFingerprint': 'a'*64}}), flush=True)
    ack = json.loads(sys.stdin.readline())
    assert ack['action'] == 'event_ack'
    print(json.dumps({'id': start['id'], 'result': {
        'proxyUrl': 'http://127.0.0.1:43210', 'cookieFile': str(profile/'cookies.txt'),
        'userAgent': 'private-agent', 'egressFingerprint': 'a'*64,
        'expiresAt': (time.time()+1800)*1000, 'extractorArgs': [],
    }}), flush=True)
    for line in sys.stdin:
        frame = json.loads(line)
        if frame['action'] == 'metadata':
            if mode in ('metadata-failure', 'metadata-rate-limit'):
                print(json.dumps({'id': frame['id'], 'error': {'category': 'SOURCE_HTTP',
                    'httpStatus': 429 if mode == 'metadata-rate-limit' else 403,
                    'retryAfterEpochMs': (time.time()+600)*1000 if mode == 'metadata-rate-limit' else None}}), flush=True)
            else:
                print(json.dumps({'id': frame['id'], 'result': {'durationSec': 120, 'title': 'fixture'}}), flush=True)
        elif frame['action'] == 'proxy_retry_after':
            after = (time.time()+600)*1000 if frame['payload']['httpStatus'] == 429 else None
            print(json.dumps({'id': frame['id'], 'result': {'retryAfterEpochMs': after}}), flush=True)
        elif frame['action'] == 'close':
            close()
close()
