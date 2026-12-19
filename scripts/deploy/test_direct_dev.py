import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location('direct', Path(__file__).with_name('direct-dev.py'))
direct = importlib.util.module_from_spec(spec)
spec.loader.exec_module(direct)

class DirectDeliveryTests(unittest.TestCase):
    def test_github_workflows_have_no_automatic_triggers(self):
        for name in ['mist.yml', 'bambook-dev-deploy.yml']:
            content = (direct.ROOT / '.github/workflows' / name).read_text()
            trigger = content.split('\non:', 1)[1].split('\npermissions:', 1)[0]
            self.assertIn('workflow_dispatch:', trigger)
            for event in ['push:', 'pull_request:', 'workflow_run:']:
                self.assertNotIn(event, trigger)

    def test_failed_verification_prevents_packaging_and_upload(self):
        with mock.patch.object(direct.sys, 'argv', ['direct-dev.py', 'deploy']), mock.patch.object(direct, 'clean_revision', return_value=('a'*40, 'b'*40, 'v22.0.0')), mock.patch.object(direct, 'load_config', return_value={'host':'124.222.56.61','user':'bambook-deploy','key':'key','knownHosts':'hosts'}), mock.patch.object(direct, 'already_live', return_value=False), mock.patch.object(direct.subprocess, 'run') as command, mock.patch.object(direct, 'verify', side_effect=ValueError('failed')), mock.patch.object(direct, 'package') as package:
            with self.assertRaises(ValueError): direct.main()
            package.assert_not_called()
            self.assertEqual(command.call_count, 1)
            self.assertEqual(command.call_args.args[0][-1], 'check')

    def test_retry_does_not_reinstall_current_healthy_revision(self):
        with mock.patch.object(direct.sys, 'argv', ['direct-dev.py', 'deploy']), mock.patch.object(direct, 'clean_revision', return_value=('a'*40, 'b'*40, 'v22.0.0')), mock.patch.object(direct, 'load_config', return_value={'host':'124.222.56.61','user':'bambook-deploy','key':'key','knownHosts':'hosts'}), mock.patch.object(direct, 'already_live', return_value=True), mock.patch.object(direct.subprocess, 'run') as command, mock.patch.object(direct, 'verify') as verify, mock.patch.object(direct, 'package') as package:
            direct.main()
            verify.assert_not_called()
            package.assert_not_called()
            self.assertEqual(command.call_count, 1)

    def test_runtime_bundle_excludes_private_files_and_test_sources(self):
        for path in ['server/.env', 'server/private/session.key', 'server/node_modules/a.js', 'server/src/__tests__/a.ts', 'server/src/foo.test.ts', 'server/uploads/customer.pdf', 'server/logs/trace.log', '.git/config', 'private-files/photo.png', 'wiki/assets/lessons/a.webp', 'wiki/lessons/order-approve.json', 'wiki/README.md']:
            with self.subTest(path=path):
                self.assertFalse(direct.runtime_source(path))
        for path in ['.nvmrc', 'server/package-lock.json', 'server/src/index.ts', 'server/prisma/schema.prisma', 'scripts/deploy/bambook-dev-release.sh', 'wiki/pages/45-内部面料发料与点收.md', 'wiki/sop/mail-receiving.md']:
            self.assertTrue(direct.runtime_source(path))
        self.assertEqual(direct.bundle_path('wiki/pages/45-内部面料发料与点收.md'), 'server/wiki/pages/45-内部面料发料与点收.md')
        self.assertEqual(direct.bundle_path('wiki/sop/mail-receiving.md'), 'server/wiki/sop/mail-receiving.md')
        self.assertEqual(direct.bundle_path('server/src/index.ts'), 'server/src/index.ts')

    def test_bundled_wiki_paths_pass_receiver_validation(self):
        receiver_spec = importlib.util.spec_from_file_location('receiver', Path(__file__).with_name('bambook-dev-receiver.py'))
        receiver = importlib.util.module_from_spec(receiver_spec)
        receiver_spec.loader.exec_module(receiver)
        items = [tarfile.TarInfo(name) for name in receiver.REQUIRED]
        for wiki_name in ['wiki/pages/00-阅读指引.md', 'wiki/sop/mail-receiving.md']:
            items.append(tarfile.TarInfo(direct.bundle_path(wiki_name)))
        receiver.validate_members(items)

    def test_archive_is_byte_stable_and_contains_no_owner_metadata(self):
        with tempfile.TemporaryDirectory() as folder:
            first, second = Path(folder) / 'a.gz', Path(folder) / 'b.gz'
            direct.archive_files({'web/index.html': b'hello', 'server/package.json': b'{}'}, first)
            direct.archive_files({'server/package.json': b'{}', 'web/index.html': b'hello'}, second)
            self.assertEqual(first.read_bytes(), second.read_bytes())
            with tarfile.open(first) as bundle:
                for entry in bundle.getmembers():
                    self.assertEqual((entry.uid, entry.gid, entry.mtime), (0, 0, 0))
                    self.assertFalse(entry.issym() or entry.islnk())

    def test_archive_rejects_path_escape(self):
        with tempfile.TemporaryDirectory() as folder:
            for path in ['/etc/passwd', 'server/../../outside']:
                with self.assertRaises(ValueError):
                    direct.archive_files({path: b'no'}, Path(folder) / 'bundle.gz')

    def test_production_target_and_unprotected_keys_are_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); key = root / 'key'; known = root / 'hosts'; config = root / 'config.json'
            key.write_text('private'); known.write_text('pinned host'); key.chmod(0o600)
            data = {'host': 'jiangsupanda.com', 'user': 'bambook-deploy', 'key': str(key), 'knownHosts': str(known)}
            config.write_text(json.dumps(data))
            with self.assertRaises(ValueError): direct.load_config(config)
            data['host'] = '124.222.56.61'; config.write_text(json.dumps(data)); key.chmod(0o644)
            with self.assertRaises(ValueError): direct.load_config(config)
            key.chmod(0o600)
            command = direct.ssh_command(direct.load_config(config), 'check')
            self.assertIn('StrictHostKeyChecking=yes', command)
            self.assertIn('IdentitiesOnly=yes', command)
            self.assertIn('ClearAllForwardings=yes', command)
            self.assertEqual(command[-1], 'check')

    def test_dirty_checkout_cannot_start_delivery(self):
        with mock.patch.object(direct, 'git', return_value=' M source.ts'):
            with self.assertRaisesRegex(ValueError, 'Commit or isolate'):
                direct.clean_revision()

    def test_public_requests_identify_delivery_client(self):
        sha = 'a' * 40
        values = [{'commit': 'a' * 7, 'localChanges': 0}, {'status': 'ok', 'database': 'ok', 'mode': 'server'}]
        with mock.patch.object(direct.urllib.request, 'urlopen', side_effect=[io.BytesIO(json.dumps(v).encode()) for v in values]) as request:
            self.assertTrue(direct.already_live(sha))
            for call in request.call_args_list:
                self.assertEqual(call.args[0].get_header('User-agent'), 'Bambook-Development-Delivery/1.0')
        with mock.patch.object(direct.urllib.request, 'urlopen', return_value=io.BytesIO(json.dumps(values[0]).encode())) as request:
            direct.public_version(sha)
            self.assertEqual(request.call_args.args[0].get_header('User-agent'), 'Bambook-Development-Delivery/1.0')

    def test_public_confirmation_requires_exact_revision_and_clean_build(self):
        sha = 'a' * 40
        for value in [{'commit': '', 'localChanges': 0}, {'commit': 'b' * 7, 'localChanges': 0}, {'commit': 'a' * 7, 'localChanges': 1}]:
            with mock.patch.object(direct.urllib.request, 'urlopen', side_effect=lambda *a, **k: io.BytesIO(json.dumps(value).encode())), mock.patch.object(direct.time, 'sleep'):
                with self.assertRaises(ValueError): direct.public_version(sha)
        value = {'commit': 'a' * 7, 'localChanges': 0}
        with mock.patch.object(direct.urllib.request, 'urlopen', return_value=io.BytesIO(json.dumps(value).encode())):
            self.assertEqual(direct.public_version(sha), value)

    def test_validate_bundle_accepts_valid_archive_and_rejects_limit_violations(self):
        with tempfile.TemporaryDirectory() as folder:
            bundle = Path(folder) / 'bundle.tar.gz'
            direct.archive_files({'web/index.html': b'ok', 'server/package.json': b'{}'}, bundle)
            direct.validate_bundle(bundle)

            def fake_member(name, size=0, entry_type=tarfile.REGTYPE):
                info = tarfile.TarInfo(name)
                info.size = size
                info.type = entry_type
                return info

            class FakeArchive:
                def __init__(self, members):
                    self._members = members
                def __enter__(self):
                    return self
                def __exit__(self, *args):
                    return False
                def getmembers(self):
                    return self._members

            with mock.patch.object(direct.tarfile, 'open', return_value=FakeArchive([fake_member('web/big.bin', direct.EXPANDED_LIMIT)])):
                direct.validate_bundle(bundle)
            with mock.patch.object(direct.tarfile, 'open', return_value=FakeArchive([fake_member('web/big.bin', direct.EXPANDED_LIMIT + 1)])):
                with self.assertRaisesRegex(ValueError, 'expanded size limit'):
                    direct.validate_bundle(bundle)
            with mock.patch.object(direct.tarfile, 'open', return_value=FakeArchive([fake_member(f'web/f{i}') for i in range(direct.MAX_ENTRIES - 1)])):
                direct.validate_bundle(bundle)
            with mock.patch.object(direct.tarfile, 'open', return_value=FakeArchive([fake_member(f'web/f{i}') for i in range(direct.MAX_ENTRIES)])):
                with self.assertRaisesRegex(ValueError, 'entry count limit'):
                    direct.validate_bundle(bundle)
            with mock.patch.object(direct.tarfile, 'open', return_value=FakeArchive([fake_member('web/link', entry_type=tarfile.SYMTYPE)])):
                with self.assertRaisesRegex(ValueError, 'unsupported entry'):
                    direct.validate_bundle(bundle)
            with mock.patch.object(direct.Path, 'stat', return_value=mock.Mock(st_size=direct.BUNDLE_LIMIT + 1)):
                with self.assertRaisesRegex(ValueError, 'receiver limit'):
                    direct.validate_bundle(bundle)

    def test_preflight_bundle_failure_prevents_upload(self):
        with tempfile.TemporaryDirectory() as folder:
            bundle = Path(folder) / 'bundle.tar.gz'
            direct.archive_files({'web/index.html': b'ok'}, bundle)
            with mock.patch.object(direct.sys, 'argv', ['direct-dev.py', 'deploy']), \
                 mock.patch.object(direct, 'clean_revision', return_value=('a'*40, 'b'*40, 'v22.0.0')), \
                 mock.patch.object(direct, 'load_config', return_value={'host':'bambook-dev.sylway.cloud','user':'bambook-deploy','key':'key','knownHosts':'hosts'}), \
                 mock.patch.object(direct, 'already_live', return_value=False), \
                 mock.patch.object(direct, 'verify'), \
                 mock.patch.object(direct, 'package', return_value=bundle), \
                 mock.patch.object(direct, 'validate_bundle', side_effect=ValueError('Runtime bundle exceeds expanded size limit.')), \
                 mock.patch.object(direct.subprocess, 'run') as command:
                with self.assertRaisesRegex(ValueError, 'expanded size limit'):
                    direct.main()
                self.assertEqual(command.call_count, 1)
                self.assertEqual(command.call_args.args[0][-1], 'check')

    def test_save_json_fsyncs_replaces_atomically_and_cleans_up_on_error(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / 'state.json'
            real_fsync = direct.os.fsync
            real_replace = direct.os.replace
            with mock.patch.object(direct.os, 'fsync', wraps=real_fsync) as fsync_mock, \
                 mock.patch.object(direct.os, 'replace', wraps=real_replace) as replace_mock:
                direct.save_json(target, {'ok': True})
                self.assertEqual(fsync_mock.call_count, 1)
                self.assertEqual(replace_mock.call_count, 1)
                self.assertEqual(Path(replace_mock.call_args.args[1]), target)
            self.assertEqual(json.loads(target.read_text()), {'ok': True})
            self.assertEqual(target.stat().st_mode & 0o777, 0o600)
            self.assertEqual(list(Path(folder).glob('*.tmp')), [])

            with mock.patch.object(direct.os, 'fsync', side_effect=OSError('disk full')):
                with self.assertRaises(OSError):
                    direct.save_json(target, {'ok': False})
            self.assertEqual(json.loads(target.read_text()), {'ok': True})
            self.assertEqual(list(Path(folder).glob('*.tmp')), [])

if __name__ == '__main__':
    unittest.main()
