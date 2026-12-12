"""Deployment input cannot choose commands, image namespaces, or stale commits."""
import importlib.util
import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('trigger', ROOT / 'deploy/trigger.py')
trigger = importlib.util.module_from_spec(spec)
spec.loader.exec_module(trigger)


class TriggerTests(unittest.TestCase):
    def request(self, **changes):
        return {'commit': 'a' * 40, 'registry_user': 'owner',
                'registry_token': 'ghs_' + 'x' * 40, **changes}

    def test_accepts_short_lived_registry_credentials(self):
        request = self.request()
        self.assertEqual(trigger.read_request(io.StringIO(json.dumps(request))), request)

    def test_accepts_opaque_registry_token_formats_without_shell_interpolation(self):
        request = self.request(registry_token='v2.ABCdef123-456+789/opaque=token')
        self.assertEqual(trigger.read_request(io.StringIO(json.dumps(request))), request)

    def test_rejects_commands_unexpected_fields_and_malformed_credentials(self):
        for changes in ({'commit': 'main; touch /tmp/bad'}, {'registry_user': '--config'},
                        {'registry_token': 'token\nother'}, {'image': 'untrusted/image'}):
            with self.subTest(changes=changes), self.assertRaises(SystemExit):
                trigger.read_request(io.StringIO(json.dumps(self.request(**changes))))

    @patch.object(trigger.subprocess, 'check_output', return_value='b' * 40 + '\trefs/heads/main\n')
    def test_rejects_superseded_commit(self, _):
        with self.assertRaisesRegex(SystemExit, 'superseded'):
            trigger.check_main('a' * 40)


if __name__ == '__main__':
    unittest.main()
