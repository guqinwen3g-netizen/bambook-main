import hashlib
import http.client
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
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
        for path in ['.nvmrc', 'server/package-lock.json', 'server/src/index.ts', 'server/prisma/schema.prisma', 'scripts/deploy/bambook-dev-release.sh', 'wiki/pages/45-内部面料发料与点收.md', 'wiki/sop/mail-receiving.md', 'wiki/roles/sales.md']:
            self.assertTrue(direct.runtime_source(path))
        self.assertEqual(direct.bundle_path('wiki/pages/45-内部面料发料与点收.md'), 'server/wiki/pages/45-内部面料发料与点收.md')
        self.assertEqual(direct.bundle_path('wiki/sop/mail-receiving.md'), 'server/wiki/sop/mail-receiving.md')
        self.assertEqual(direct.bundle_path('wiki/roles/sales.md'), 'server/wiki/roles/sales.md')
        self.assertEqual(direct.bundle_path('server/src/index.ts'), 'server/src/index.ts')

    def test_all_six_role_manuals_are_bundled_into_server_runtime_and_accepted_by_receiver(self):
        expected_roles = [
            'wiki/roles/admin.md',
            'wiki/roles/finance.md',
            'wiki/roles/logistics.md',
            'wiki/roles/qc.md',
            'wiki/roles/sales.md',
            'wiki/roles/sales_manager.md',
        ]
        actual_roles = sorted(
            p.relative_to(direct.ROOT).as_posix()
            for p in (direct.ROOT / 'wiki/roles').glob('*.md')
        )
        self.assertEqual(actual_roles, expected_roles)

        receiver_spec = importlib.util.spec_from_file_location('receiver', Path(__file__).with_name('bambook-dev-receiver.py'))
        receiver = importlib.util.module_from_spec(receiver_spec)
        receiver_spec.loader.exec_module(receiver)
        items = [tarfile.TarInfo(name) for name in receiver.REQUIRED]
        for role_path in expected_roles:
            with self.subTest(role_path=role_path):
                self.assertTrue(direct.wiki_source(role_path))
                self.assertTrue(direct.runtime_source(role_path))
                bundled = direct.bundle_path(role_path)
                self.assertEqual(bundled, 'server/' + role_path)
                items.append(tarfile.TarInfo(bundled))
        receiver.validate_members(items)

    def test_bundled_wiki_paths_pass_receiver_validation(self):
        receiver_spec = importlib.util.spec_from_file_location('receiver', Path(__file__).with_name('bambook-dev-receiver.py'))
        receiver = importlib.util.module_from_spec(receiver_spec)
        receiver_spec.loader.exec_module(receiver)
        items = [tarfile.TarInfo(name) for name in receiver.REQUIRED]
        for wiki_name in ['wiki/pages/00-阅读指引.md', 'wiki/sop/mail-receiving.md', 'wiki/roles/sales.md']:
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

    def test_public_manual_version_verifies_manual_manifest_revision_and_clean_build(self):
        sha = 'a' * 40
        for bad in (
            {'siteKind': 'other', 'build': {'commit': sha, 'localChanges': 0}},
            {'siteKind': 'bambook-employee-manual', 'build': {'commit': 'b' * 40, 'localChanges': 0}},
            {'siteKind': 'bambook-employee-manual', 'build': {'commit': sha, 'localChanges': 1}},
            {'siteKind': 'bambook-employee-manual', 'build': {}},
        ):
            with self.subTest(bad=bad), \
                 mock.patch.object(direct.urllib.request, 'urlopen', side_effect=lambda *a, **k: io.BytesIO(json.dumps(bad).encode())), \
                 mock.patch.object(direct.time, 'sleep'):
                with self.assertRaises(ValueError):
                    direct.public_manual_version(sha)
        valid = {'siteKind': 'bambook-employee-manual', 'build': {'commit': sha, 'localChanges': 0}}
        with mock.patch.object(direct.urllib.request, 'urlopen', return_value=io.BytesIO(json.dumps(valid).encode())) as request:
            self.assertEqual(direct.public_manual_version(sha), valid)
            self.assertEqual(request.call_args.args[0].get_header('User-agent'), 'Bambook-Development-Delivery/1.0')
            self.assertIn('/manual/manual-version.json?release=' + sha, request.call_args.args[0].full_url)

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

    def _package_fixture(self, folder):
        revision, tree = 'a' * 40, 'b' * 40
        root = Path(folder) / 'repo'
        dist = root / 'dist'
        dist.mkdir(parents=True)
        (dist / 'index.html').write_text('<!doctype html>', encoding='utf-8')
        (dist / 'boot-theme.js').write_text('/* boot theme */', encoding='utf-8')
        (dist / 'voiceCapture.worklet.js').write_text('/* worklet */', encoding='utf-8')
        (dist / 'mist-version.json').write_text(json.dumps({'commit': revision[:7], 'localChanges': 0}), encoding='utf-8')
        manual_dir = dist / 'manual'
        manual_dir.mkdir(parents=True)
        (manual_dir / 'index.html').write_text('<!doctype html>', encoding='utf-8')
        (manual_dir / 'manual-version.json').write_text(json.dumps({'commit': revision[:7]}), encoding='utf-8')
        (manual_dir / 'manual-theme.js').write_text('/* manual theme */', encoding='utf-8')
        (manual_dir / 'manual-runtime.js').write_text('/* manual runtime */', encoding='utf-8')
        ls_tree = (
            '100644 blob ' + '0' * 40 + '\t.nvmrc\0'
            '100644 blob ' + '0' * 40 + '\tserver/package.json\0'
            '100644 blob ' + '0' * 40 + '\tserver/package-lock.json\0'
            '100644 blob ' + '0' * 40 + '\tserver/src/index.ts\0'
            '100644 blob ' + '0' * 40 + '\tserver/src/mist/standalone.ts\0'
            '100755 blob ' + '0' * 40 + '\tscripts/deploy/bambook-dev-release.sh\0'
        ).encode()

        def fake_git(*args):
            if args == ('rev-parse', 'HEAD'):
                return revision
            if args == ('status', '--porcelain', '--untracked-files=normal'):
                return ''
            raise AssertionError(args)

        def fake_check_output(cmd, **kwargs):
            if cmd[:3] == ['git', 'ls-tree', '-rz']:
                return ls_tree
            if cmd[:2] == ['git', 'show']:
                return b'ok'
            raise AssertionError(cmd)

        return revision, tree, root, Path(folder) / 'private', fake_git, fake_check_output

    def test_package_blocks_archive_when_bundle_secret_check_fails(self):
        with tempfile.TemporaryDirectory() as folder:
            revision, tree, root, private, fake_git, fake_check_output = self._package_fixture(folder)
            calls = []

            def fake_run(cmd, **kwargs):
                calls.append(cmd)
                if cmd == ['node', 'scripts/check-bundle-secret-leak.mjs', '--quiet', '--dir', 'dist']:
                    return mock.Mock(returncode=1)
                return mock.Mock(returncode=0)

            with mock.patch.object(direct, 'ROOT', root), \
                 mock.patch.object(direct, 'PRIVATE', private), \
                 mock.patch.object(direct, 'git', side_effect=fake_git), \
                 mock.patch.object(direct, 'fetch_live_manual_commit', return_value=None), \
                 mock.patch.object(direct.subprocess, 'check_output', side_effect=fake_check_output), \
                 mock.patch.object(direct.subprocess, 'run', side_effect=fake_run), \
                 mock.patch.object(direct, 'archive_files') as archive:
                with self.assertRaisesRegex(ValueError, 'secret leak check failed'):
                    direct.package(revision, tree)
                archive.assert_not_called()
            self.assertEqual(calls, [['npm', 'run', 'build'], ['node', 'scripts/check-bundle-secret-leak.mjs', '--quiet', '--dir', 'dist']])
            release_dir = private / 'releases' / revision
            self.assertFalse((release_dir / 'bundle.tar.gz').exists())
            self.assertFalse((release_dir / 'bundle.json').exists())

    def test_package_runs_bundle_secret_check_before_archiving(self):
        with tempfile.TemporaryDirectory() as folder:
            revision, tree, root, private, fake_git, fake_check_output = self._package_fixture(folder)
            order = []

            def fake_run(cmd, **kwargs):
                order.append(cmd)
                return mock.Mock(returncode=0)

            real_archive = direct.archive_files

            def tracked_archive(files, destination):
                order.append('archive_files')
                return real_archive(files, destination)

            with mock.patch.object(direct, 'ROOT', root), \
                 mock.patch.object(direct, 'PRIVATE', private), \
                 mock.patch.object(direct, 'git', side_effect=fake_git), \
                 mock.patch.object(direct, 'fetch_live_manual_commit', return_value=None), \
                 mock.patch.object(direct.subprocess, 'check_output', side_effect=fake_check_output), \
                 mock.patch.object(direct.subprocess, 'run', side_effect=fake_run), \
                 mock.patch.object(direct, 'archive_files', side_effect=tracked_archive):
                bundle = direct.package(revision, tree)
            self.assertTrue(bundle.is_file())
            self.assertEqual(order, [['npm', 'run', 'build'], ['node', 'scripts/check-bundle-secret-leak.mjs', '--quiet', '--dir', 'dist'], 'archive_files'])

    def test_package_scopes_secret_check_to_dist_ignoring_stale_out_dir(self):
        with tempfile.TemporaryDirectory() as folder:
            revision, tree, root, private, fake_git, fake_check_output = self._package_fixture(folder)
            stale_out = root / 'out'
            stale_out.mkdir()
            secret = 'synth_direct_dev_out_only_secret_123456'
            (root / 'server').mkdir(parents=True, exist_ok=True)
            (root / 'server' / '.env.local').write_text(f'SMTP_PASS="{secret}"\n', encoding='utf-8')
            (root / 'dist' / 'app.js').write_text('console.log("clean");', encoding='utf-8')
            (stale_out / 'stale.js').write_text(f'window.__s = "{secret}";', encoding='utf-8')

            scripts_dir = root / 'scripts'
            lib_dir = scripts_dir / 'lib'
            lib_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(direct.ROOT / 'scripts/check-bundle-secret-leak.mjs', scripts_dir / 'check-bundle-secret-leak.mjs')
            shutil.copy2(direct.ROOT / 'scripts/lib/acceptance-selfcheck.mjs', lib_dir / 'acceptance-selfcheck.mjs')

            node_bin = shutil.which('node')
            commands = []

            def fake_run(cmd, **kwargs):
                commands.append(cmd)
                if node_bin and cmd == ['node', 'scripts/check-bundle-secret-leak.mjs', '--quiet', '--dir', 'dist']:
                    return subprocess.run(
                        [node_bin, *cmd[1:]],
                        cwd=kwargs.get('cwd', root),
                        capture_output=True,
                        text=True,
                        timeout=30,
                    )
                return mock.Mock(returncode=0)

            with mock.patch.object(direct, 'ROOT', root), \
                 mock.patch.object(direct, 'PRIVATE', private), \
                 mock.patch.object(direct, 'git', side_effect=fake_git), \
                 mock.patch.object(direct, 'fetch_live_manual_commit', return_value=None), \
                 mock.patch.object(direct.subprocess, 'check_output', side_effect=fake_check_output), \
                 mock.patch.object(direct.subprocess, 'run', side_effect=fake_run):
                bundle = direct.package(revision, tree)
            self.assertTrue(bundle.is_file())
            self.assertEqual(
                commands[1],
                ['node', 'scripts/check-bundle-secret-leak.mjs', '--quiet', '--dir', 'dist'],
            )
            if node_bin:
                # Confirm the unscoped default scan genuinely fails on the secret-bearing out/ dir.
                unscoped = subprocess.run(
                    [node_bin, 'scripts/check-bundle-secret-leak.mjs', '--quiet'],
                    cwd=root,
                    capture_output=True,
                    text=True,
                    timeout=30,
                )
                self.assertEqual(unscoped.returncode, 1, unscoped.stderr)
                self.assertNotIn(secret, unscoped.stderr)
            with tarfile.open(bundle, 'r:gz') as archive:
                names = archive.getnames()
            self.assertIn('web/index.html', names)
            self.assertFalse(any('stale' in name for name in names))

    def test_font_files_constant_matches_release_script(self):
        script_text = (Path(__file__).with_name('bambook-dev-release.sh')).read_text(encoding='utf-8')
        matches = re.findall(r"FONT_FILES = \('([^']+)', '([^']+)'\)", script_text)
        self.assertEqual(len(matches), 2)
        for pair in matches:
            self.assertEqual(pair, direct.FONT_FILES)

    def test_fetch_live_manual_commit_validates_and_requires_stage1_warmup(self):
        base = 'c' * 40
        rev = 'd' * 40

        def run_ok(cmd, **kwargs):
            if cmd[:3] == ['git', 'cat-file', '-e']:
                return mock.Mock(returncode=0)
            if cmd[:2] == ['git', 'show']:
                return mock.Mock(
                    returncode=0,
                    stdout=(
                        'def warm_manual_assets(release, root):\n pass\n'
                        'def warm_fonts(release, root):\n pass\n'
                        'warm_manual_assets(release, root)\n'
                        'warm_fonts(release, root)\n'
                    ),
                )
            raise AssertionError(cmd)

        valid_payload = {'build': {'commit': base, 'localChanges': 0}}
        with mock.patch.object(direct.urllib.request, 'urlopen', return_value=io.BytesIO(json.dumps(valid_payload).encode())), \
             mock.patch.object(direct.subprocess, 'run', side_effect=run_ok):
            self.assertEqual(direct.fetch_live_manual_commit(rev), base)

        with mock.patch.object(direct.urllib.request, 'urlopen', side_effect=OSError('timeout')):
            self.assertIsNone(direct.fetch_live_manual_commit(rev))

        with mock.patch.object(direct.urllib.request, 'urlopen', side_effect=http.client.IncompleteRead(b'part')):
            self.assertIsNone(direct.fetch_live_manual_commit(rev))

        for bad in ({'build': {'commit': base[:7], 'localChanges': 0}},
                    {'build': {'commit': 'z' * 40, 'localChanges': 0}},
                    {'build': {'commit': base, 'localChanges': 1}},
                    {'build': {'commit': base, 'localChanges': None}},
                    {'build': {'commit': base, 'localChanges': False}},
                    {'build': {'commit': base}},
                    {'build': {}},
                    ['not-a-dict']):
            with self.subTest(bad=bad), \
                 mock.patch.object(direct.urllib.request, 'urlopen', return_value=io.BytesIO(json.dumps(bad).encode())):
                self.assertIsNone(direct.fetch_live_manual_commit(rev))

        def run_missing_commit(cmd, **kwargs):
            if cmd[:3] == ['git', 'cat-file', '-e']:
                return mock.Mock(returncode=1)
            raise AssertionError(cmd)

        with mock.patch.object(direct.urllib.request, 'urlopen', return_value=io.BytesIO(json.dumps(valid_payload).encode())), \
             mock.patch.object(direct.subprocess, 'run', side_effect=run_missing_commit):
            self.assertIsNone(direct.fetch_live_manual_commit(rev))

        for incomplete in (
            '# warm_manual_assets warm_fonts comment only',
            'def warm_manual_assets(release, root):\n pass\nwarm_manual_assets(release, root)\n',
            'def warm_fonts(release, root):\n pass\nwarm_fonts(release, root)\n',
            'def warm_manual_assets(release, root):\n pass\ndef warm_fonts(release, root):\n pass\n',
            'def warm_manual_assets(release, root):\n pass\ndef warm_fonts(release, root):\n pass\n# warm_manual_assets(release, root)\n# warm_fonts(release, root)\n',
            'legacy release script',
        ):
            def run_legacy(cmd, **kwargs):
                if cmd[:3] == ['git', 'cat-file', '-e']:
                    return mock.Mock(returncode=0)
                return mock.Mock(returncode=0, stdout=incomplete)

            with self.subTest(incomplete=incomplete), \
                 mock.patch.object(direct.urllib.request, 'urlopen', return_value=io.BytesIO(json.dumps(valid_payload).encode())), \
                 mock.patch.object(direct.subprocess, 'run', side_effect=run_legacy):
                self.assertIsNone(direct.fetch_live_manual_commit(rev))

    def _git_repo_for_shared_assets(self, folder):
        repo = Path(folder) / 'repo'
        repo.mkdir()
        env = {
            **os.environ,
            'GIT_AUTHOR_NAME': 'Test',
            'GIT_AUTHOR_EMAIL': 'test@example.com',
            'GIT_COMMITTER_NAME': 'Test',
            'GIT_COMMITTER_EMAIL': 'test@example.com',
        }

        def run_git(*args):
            return subprocess.check_output(['git', *args], cwd=repo, env=env, text=True).strip()

        run_git('init', '-b', 'main')

        old_webp = os.urandom(64 * 1024)
        old_png = os.urandom(32 * 1024)
        orphan_webp = os.urandom(12 * 1024)
        new_webp = os.urandom(8 * 1024)
        font_reg = os.urandom(48 * 1024)
        font_bold = os.urandom(48 * 1024)

        def write(rel, content):
            target = repo / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)

        write('.nvmrc', b'22\n')
        write('.gitignore', b'dist/\n')
        write('server/package.json', b'{}')
        write('server/package-lock.json', b'{}')
        write('server/src/index.ts', b'export {};\n')
        write('server/src/mist/standalone.ts', b'export {};\n')
        write(
            'scripts/deploy/bambook-dev-release.sh',
            (
                '#!/bin/bash\n'
                'def warm_manual_assets(release, root):\n pass\n'
                'def warm_fonts(release, root):\n pass\n'
                'warm_manual_assets(release, root)\n'
                'warm_fonts(release, root)\n'
            ).encode(),
        )
        write('wiki/lessons/lesson-01.json', json.dumps({'id': 'lesson-01', 'capture': 'lesson-01'}).encode())
        write(
            'wiki/assets/lessons/lesson-01/capture.json',
            json.dumps({'frames': [{'image': 'old.webp'}], 'result': 'step.PNG'}).encode(),
        )
        write('wiki/assets/lessons/lesson-01/old.webp', old_webp)
        write('wiki/assets/lessons/lesson-01/step.PNG', old_png)
        write('wiki/assets/lessons/lesson-01/orphan.webp', orphan_webp)
        write('server/assets/fonts/BambookDocumentSans-Regular.woff2', font_reg)
        write('server/assets/fonts/BambookDocumentSans-Bold.woff2', font_bold)
        run_git('add', '.')
        run_git('commit', '-m', 'base')
        base_commit = run_git('rev-parse', 'HEAD')

        write('wiki/assets/lessons/lesson-76/new.webp', new_webp)
        run_git('add', '.')
        run_git('commit', '-m', 'next')
        next_commit = run_git('rev-parse', 'HEAD')
        next_tree = run_git('rev-parse', 'HEAD^{tree}')

        dist = repo / 'dist'
        for rel, content in (
            ('index.html', b'<!doctype html>'),
            ('boot-theme.js', b'/* boot theme */'),
            ('voiceCapture.worklet.js', b'/* worklet */'),
            ('mist-version.json', json.dumps({'commit': next_commit[:7], 'localChanges': 0}).encode()),
            ('manual/index.html', b'<!doctype html>'),
            ('manual/manual-version.json', json.dumps({'commit': next_commit[:7]}).encode()),
            ('manual/manual-theme.js', b'/* manual theme */'),
            ('manual/manual-runtime.js', b'/* manual runtime */'),
            ('manual/assets/lessons/lesson-01/old.webp', old_webp),
            ('manual/assets/lessons/lesson-01/step.PNG', old_png),
            ('manual/assets/lessons/lesson-01/orphan.webp', orphan_webp),
            ('manual/assets/lessons/lesson-01/capture.json', (repo / 'wiki/assets/lessons/lesson-01/capture.json').read_bytes()),
            ('manual/assets/lessons/lesson-76/new.webp', new_webp),
        ):
            target = dist / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)

        return repo, base_commit, next_commit, next_tree, {
            'old_webp': old_webp,
            'old_png': old_png,
            'orphan_webp': orphan_webp,
            'new_webp': new_webp,
            'font_reg': font_reg,
            'font_bold': font_bold,
        }, run_git

    def test_package_deduplicates_matching_assets_keeps_new_and_respects_receiver(self):
        with tempfile.TemporaryDirectory() as folder:
            repo, base_commit, next_commit, next_tree, assets, _ = self._git_repo_for_shared_assets(folder)
            private = Path(folder) / 'private'
            real_run = subprocess.run

            def fake_run(cmd, **kwargs):
                if cmd[:2] == ['npm', 'run'] or (len(cmd) > 1 and cmd[1] == 'scripts/check-bundle-secret-leak.mjs'):
                    return mock.Mock(returncode=0)
                return real_run(cmd, **kwargs)

            with mock.patch.object(direct, 'ROOT', repo), \
                 mock.patch.object(direct, 'PRIVATE', private), \
                 mock.patch.object(direct, 'fetch_live_manual_commit', return_value=base_commit), \
                 mock.patch.object(direct.subprocess, 'run', side_effect=fake_run):
                dedup_bundle = direct.package(next_commit, next_tree)

            receiver_spec = importlib.util.spec_from_file_location('receiver', Path(__file__).with_name('bambook-dev-receiver.py'))
            receiver = importlib.util.module_from_spec(receiver_spec)
            receiver_spec.loader.exec_module(receiver)

            with tarfile.open(dedup_bundle, 'r:gz') as archive:
                members = archive.getmembers()
                receiver.validate_members(members)
                names = set(archive.getnames())
                manifest = json.loads(archive.extractfile('web/.shared-assets.json').read().decode('utf-8'))

            self.assertNotIn('web/manual/assets/lessons/lesson-01/old.webp', names)
            self.assertNotIn('web/manual/assets/lessons/lesson-01/step.PNG', names)
            self.assertNotIn('server/assets/fonts/BambookDocumentSans-Regular.woff2', names)
            self.assertNotIn('server/assets/fonts/BambookDocumentSans-Bold.woff2', names)
            self.assertIn('web/manual/assets/lessons/lesson-01/orphan.webp', names)
            self.assertIn('web/manual/assets/lessons/lesson-01/capture.json', names)
            self.assertIn('web/manual/assets/lessons/lesson-76/new.webp', names)

            self.assertEqual(manifest['schemaVersion'], 1)
            self.assertEqual(manifest['baseCommit'], base_commit)
            self.assertEqual(manifest['manualAssets'], {
                'web/manual/assets/lessons/lesson-01/old.webp': hashlib.sha256(assets['old_webp']).hexdigest() + '.webp',
                'web/manual/assets/lessons/lesson-01/step.PNG': hashlib.sha256(assets['old_png']).hexdigest() + '.png',
            })
            reg_sha = hashlib.sha256(assets['font_reg']).hexdigest()
            bold_sha = hashlib.sha256(assets['font_bold']).hexdigest()
            expected_combined = hashlib.sha256(
                f'BambookDocumentSans-Regular.woff2\0{reg_sha}\n'
                f'BambookDocumentSans-Bold.woff2\0{bold_sha}\n'.encode()
            ).hexdigest()
            self.assertEqual(manifest['fonts'], {
                'combined': expected_combined,
                'files': {
                    'BambookDocumentSans-Regular.woff2': reg_sha,
                    'BambookDocumentSans-Bold.woff2': bold_sha,
                },
            })

            saved = json.loads((private / 'releases' / next_commit / 'bundle.json').read_text())
            self.assertEqual(saved['sharedAssetsBase'], base_commit)

            # --full-assets skips remote lookup and emits a complete bundle smaller only when deduped.
            with mock.patch.object(direct, 'ROOT', repo), \
                 mock.patch.object(direct, 'PRIVATE', private), \
                 mock.patch.object(direct, 'fetch_live_manual_commit', side_effect=AssertionError('must not query')), \
                 mock.patch.object(direct.subprocess, 'run', side_effect=fake_run):
                full_bundle = direct.package(next_commit, next_tree, full_assets=True)

            with tarfile.open(full_bundle, 'r:gz') as archive:
                full_names = set(archive.getnames())
            self.assertNotIn('web/.shared-assets.json', full_names)
            self.assertIn('web/manual/assets/lessons/lesson-01/old.webp', full_names)
            self.assertIn('server/assets/fonts/BambookDocumentSans-Regular.woff2', full_names)
            self.assertLess(saved['bytes'], full_bundle.stat().st_size)
            saved_full = json.loads((private / 'releases' / next_commit / 'bundle.json').read_text())
            self.assertIsNone(saved_full['sharedAssetsBase'])

    def test_package_keeps_all_fonts_when_any_font_changed(self):
        with tempfile.TemporaryDirectory() as folder:
            repo, base_commit, _, _, _, run_git = self._git_repo_for_shared_assets(folder)
            private = Path(folder) / 'private'
            (repo / 'server/assets/fonts/BambookDocumentSans-Bold.woff2').write_bytes(os.urandom(48 * 1024))
            run_git('add', '.')
            run_git('commit', '-m', 'font-change')
            head_commit = run_git('rev-parse', 'HEAD')
            head_tree = run_git('rev-parse', 'HEAD^{tree}')
            (repo / 'dist/mist-version.json').write_text(json.dumps({'commit': head_commit[:7], 'localChanges': 0}))

            real_run = subprocess.run

            def fake_run(cmd, **kwargs):
                if cmd[:2] == ['npm', 'run'] or (len(cmd) > 1 and cmd[1] == 'scripts/check-bundle-secret-leak.mjs'):
                    return mock.Mock(returncode=0)
                return real_run(cmd, **kwargs)

            with mock.patch.object(direct, 'ROOT', repo), \
                 mock.patch.object(direct, 'PRIVATE', private), \
                 mock.patch.object(direct, 'fetch_live_manual_commit', return_value=base_commit), \
                 mock.patch.object(direct.subprocess, 'run', side_effect=fake_run):
                bundle = direct.package(head_commit, head_tree)

            with tarfile.open(bundle, 'r:gz') as archive:
                names = set(archive.getnames())
                manifest = json.loads(archive.extractfile('web/.shared-assets.json').read().decode('utf-8'))
            self.assertIn('server/assets/fonts/BambookDocumentSans-Regular.woff2', names)
            self.assertIn('server/assets/fonts/BambookDocumentSans-Bold.woff2', names)
            self.assertIsNone(manifest['fonts'])

    def test_package_cache_rebuilds_when_shared_assets_base_changes(self):
        with tempfile.TemporaryDirectory() as folder:
            repo, base1, next_commit, next_tree, _, _ = self._git_repo_for_shared_assets(folder)
            private = Path(folder) / 'private'
            build_calls = []
            real_run = subprocess.run

            def fake_run(cmd, **kwargs):
                if cmd[:2] == ['npm', 'run']:
                    build_calls.append(cmd)
                    return mock.Mock(returncode=0)
                if len(cmd) > 1 and cmd[1] == 'scripts/check-bundle-secret-leak.mjs':
                    return mock.Mock(returncode=0)
                return real_run(cmd, **kwargs)

            with mock.patch.object(direct, 'ROOT', repo), \
                 mock.patch.object(direct, 'PRIVATE', private), \
                 mock.patch.object(direct.subprocess, 'run', side_effect=fake_run):
                with mock.patch.object(direct, 'fetch_live_manual_commit', return_value=base1):
                    direct.package(next_commit, next_tree)
                    direct.package(next_commit, next_tree)
                self.assertEqual(len(build_calls), 1)

                with mock.patch.object(direct, 'fetch_live_manual_commit', return_value='e' * 40), \
                     mock.patch.object(direct, 'apply_shared_assets', return_value=({}, None)):
                    direct.package(next_commit, next_tree)
                self.assertEqual(len(build_calls), 2)
                saved = json.loads((private / 'releases' / next_commit / 'bundle.json').read_text())
                self.assertEqual(saved['sharedAssetsBase'], 'e' * 40)

                direct.package(next_commit, next_tree, full_assets=True)
                self.assertEqual(len(build_calls), 3)
                saved = json.loads((private / 'releases' / next_commit / 'bundle.json').read_text())
                self.assertIsNone(saved['sharedAssetsBase'])

    def test_package_atomic_rebuild_preserves_previous_bundle_on_failure(self):
        with tempfile.TemporaryDirectory() as folder:
            repo, base1, next_commit, next_tree, _, _ = self._git_repo_for_shared_assets(folder)
            private = Path(folder) / 'private'
            real_run = subprocess.run

            def fake_run(cmd, **kwargs):
                if cmd[:2] == ['npm', 'run'] or (len(cmd) > 1 and cmd[1] == 'scripts/check-bundle-secret-leak.mjs'):
                    return mock.Mock(returncode=0)
                return real_run(cmd, **kwargs)

            with mock.patch.object(direct, 'ROOT', repo), \
                 mock.patch.object(direct, 'PRIVATE', private), \
                 mock.patch.object(direct.subprocess, 'run', side_effect=fake_run):
                with mock.patch.object(direct, 'fetch_live_manual_commit', return_value=base1):
                    bundle = direct.package(next_commit, next_tree)
                old_bytes = bundle.read_bytes()
                old_manifest = (bundle.parent / 'bundle.json').read_text()

                with mock.patch.object(direct, 'fetch_live_manual_commit', return_value=None), \
                     mock.patch.object(direct, 'archive_files', side_effect=OSError('disk full')):
                    with self.assertRaisesRegex(OSError, 'disk full'):
                        direct.package(next_commit, next_tree, full_assets=True)
                self.assertEqual(bundle.read_bytes(), old_bytes)
                self.assertEqual((bundle.parent / 'bundle.json').read_text(), old_manifest)
                self.assertEqual(list(bundle.parent.glob('*.tar.gz.tmp')), [])

    def test_quick_deploy_uses_shared_assets_by_default(self):
        with tempfile.TemporaryDirectory() as folder:
            bundle = Path(folder) / 'bundle.tar.gz'
            direct.archive_files({'web/index.html': b'ok'}, bundle)
            with mock.patch.object(direct.sys, 'argv', ['direct-dev.py', 'deploy', '--quick']), \
                 mock.patch.object(direct, 'clean_revision', return_value=('a' * 40, 'b' * 40, 'v22.0.0')), \
                 mock.patch.object(direct, 'load_config', return_value={'host': 'bambook-dev.sylway.cloud', 'user': 'bambook-deploy', 'key': 'key', 'knownHosts': 'hosts'}), \
                 mock.patch.object(direct, 'already_live', return_value=False), \
                 mock.patch.object(direct, 'verify') as verify_mock, \
                 mock.patch.object(direct, 'package', return_value=bundle) as package_mock, \
                 mock.patch.object(direct, 'validate_bundle'), \
                 mock.patch.object(direct, 'public_version', return_value={'commit': 'a' * 7, 'localChanges': 0}), \
                 mock.patch.object(direct, 'public_manual_version', return_value={'siteKind': 'bambook-employee-manual', 'build': {'commit': 'a' * 40, 'localChanges': 0}}), \
                 mock.patch.object(direct.subprocess, 'run'):
                direct.main()
            verify_mock.assert_not_called()
            package_mock.assert_called_once_with('a' * 40, 'b' * 40, full_assets=False)

    def test_read_git_blobs_rejects_trailing_bytes(self):
        oid = '1' * 40
        stdout = f'{oid} blob 2\nhi\nextra'.encode('ascii')
        with mock.patch.object(direct.subprocess, 'run', return_value=mock.Mock(stdout=stdout)):
            with self.assertRaisesRegex(ValueError, 'Trailing data'):
                direct.read_git_blobs([oid])

    def test_referenced_manual_entries_skips_dedup_on_invalid_lesson_json(self):
        with tempfile.TemporaryDirectory() as folder:
            repo, base_commit, _, _, _, run_git = self._git_repo_for_shared_assets(folder)
            (repo / 'wiki/lessons/broken.json').write_text('{not-json', encoding='utf-8')
            run_git('add', '.')
            run_git('commit', '-m', 'broken-lesson')
            broken_commit = run_git('rev-parse', 'HEAD')
            with mock.patch.object(direct, 'ROOT', repo):
                known_manual, known_fonts_combined, _ = direct.shared_asset_baseline(broken_commit)
            self.assertEqual(known_manual, set())
            self.assertIsNotNone(known_fonts_combined)

if __name__ == '__main__':
    unittest.main()
