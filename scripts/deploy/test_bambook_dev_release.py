"""Behaviour of bambook-dev-release.sh's schema gate, run against a temp root with fake external commands.

The test copies the script and only relocates its fixed root paths (/srv/bambook-dev, /etc/bambook-dev)
and the approval owner uid; the script itself has no switch to skip the gate.
"""
import errno
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('bambook-dev-release.sh')
OLD, NEW = 'a' * 40, 'b' * 40

FAKES = {
    # node: version probe, and the read-only migration history query (rows come from a fixture file).
    'node': """#!/bin/bash
if [[ "$1" == --version ]]; then echo v22.20.0; exit 0; fi
if [[ "$1" == -e ]]; then
  echo "node-e" >> "$FAKE_LOG"
  [[ -f "$FAKE_MIGRATIONS" ]] || exit 3
  cat "$FAKE_MIGRATIONS"; exit 0
fi
exit 9
""",
    'npm': '#!/bin/bash\necho "npm $*" >> "$FAKE_LOG"\n',
    'sudo': '#!/bin/bash\necho "sudo $*" >> "$FAKE_LOG"\n',
    'curl': '#!/bin/bash\necho \'{"status":"ok","database":"ok","mode":"pg"}\'\n',
    # GNU mv -T is not available on macOS; same atomic replace semantics.
    'mv': '#!/bin/bash\n[[ "$1" == -Tf ]] && exec /usr/bin/python3 -c \'import os,sys; os.replace(sys.argv[1], sys.argv[2])\' "$2" "$3"\nexec /bin/mv "$@"\n',
    'sleep': '#!/bin/bash\n',
}

def release_tree(path, migrations, schema='model A { id Int @id }\n'):
    (path / 'server/prisma/migrations').mkdir(parents=True)
    (path / 'server/prisma/schema.prisma').write_text(schema)
    (path / 'server/prisma/migrations/migration_lock.toml').write_text('provider = "postgresql"\n')
    for name, sql in migrations.items():
        (path / 'server/prisma/migrations' / name).mkdir()
        (path / 'server/prisma/migrations' / name / 'migration.sql').write_text(sql)
    (path / 'server/package-lock.json').write_text('{}')
    (path / '.nvmrc').write_text('22\n')
    (path / '.delivery.json').write_text('{}')

class ReleaseSchemaGateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(os.path.realpath(tempfile.mkdtemp()))
        self.addCleanup(shutil.rmtree, self.tmp)
        self.root, self.etc, self.bin = self.tmp / 'srv', self.tmp / 'etc', self.tmp / 'bin'
        for d in (self.root / 'releases', self.root / 'shared', self.etc, self.bin):
            d.mkdir(parents=True)
        (self.etc / 'backend.env').write_text('DATABASE_URL=postgresql://u:p@localhost/x\nJWT_SECRET=j\nSYSTEM_CONFIG_ENCRYPTION_KEY=k\nBAMBOOK_HOST=127.0.0.1\nPDML_SYNC_DISABLED=true\n')
        for name, body in FAKES.items():
            (self.bin / name).write_text(body)
            (self.bin / name).chmod(0o755)
        script = SCRIPT.read_text().replace('/srv/bambook-dev', str(self.root)).replace('/etc/bambook-dev', str(self.etc))
        self.assertIn('approval_owner=0\n', script)
        self.script = self.tmp / 'release.sh'
        self.script.write_text(script.replace('approval_owner=0\n', f'approval_owner={os.getuid()}\n'))
        self.log, self.rows = self.tmp / 'calls.log', self.tmp / 'rows.json'
        self.base = {'20260101000000_init': 'CREATE TABLE a();\n'}
        self.old, self.new = self.root / 'releases' / OLD, self.root / 'releases' / NEW
        release_tree(self.old, self.base)
        (self.root / 'current').symlink_to(self.old)

    def run_release(self, umask=None):
        env = {'PATH': f'{self.bin}:/usr/bin:/bin:/usr/sbin:/sbin', 'FAKE_LOG': str(self.log), 'FAKE_MIGRATIONS': str(self.rows), 'HOME': str(self.tmp)}
        kwargs = {'env': env, 'capture_output': True, 'text': True, 'timeout': 60}
        if umask is not None:
            kwargs['preexec_fn'] = lambda: os.umask(umask)
        result = subprocess.run(['/bin/bash', str(self.script), str(self.new)], **kwargs)
        return result.returncode, result.stderr

    def calls(self):
        return self.log.read_text() if self.log.exists() else ''

    def current(self):
        return os.readlink(self.root / 'current')

    def approve(self, rollback, schema=None, release=NEW, frm=OLD):
        if schema is None:
            # Read the fingerprint from the refusal message, as an operator would.
            code, err = self.run_release()
            self.assertEqual(code, 3, err)
            schema = err.split('schema ')[-1].split(',')[0]
        folder = self.etc / 'schema-approvals'
        folder.mkdir(mode=0o755, exist_ok=True)
        path = folder / f'{release}.json'
        path.write_text(json.dumps({'release': release, 'schema': schema, 'from': frm, 'rollback': rollback}))
        path.chmod(0o644)
        self.log.unlink(missing_ok=True)
        return path

    def applied(self, names, rows=None):
        tree = self.new / 'server/prisma/migrations'
        import hashlib
        data = [{'migration_name': n, 'checksum': hashlib.sha256((tree / n / 'migration.sql').read_bytes()).hexdigest(), 'finished': True, 'active': True} for n in names]
        self.rows.write_text(json.dumps(data + (rows or [])))

    def assert_refused_before_switch(self, code, err):
        self.assertEqual(code, 3, err)
        self.assertIn('Activation refused', err)
        self.assertEqual(self.current(), str(self.old))
        self.assertFalse((self.root / '.activation.json').exists())
        self.assertNotIn('systemctl', self.calls())
        self.assertNotIn('password', err)

    def test_unchanged_schema_activates_without_reading_the_database(self):
        release_tree(self.new, self.base)
        code, err = self.run_release()
        self.assertEqual(code, 0, err)
        self.assertEqual(self.current(), str(self.new))
        self.assertNotIn('node-e', self.calls())
        self.assertIn('prisma generate', self.calls())

    def test_added_modified_and_removed_files_are_refused_before_build_and_switch(self):
        cases = {
            'added': ({**self.base, '20261101000000_add': 'ALTER TABLE a ADD b int;\n'}, None),
            'modified': ({'20260101000000_init': 'CREATE TABLE a(b int);\n'}, None),
            'removed': ({}, None),
            'schema': (self.base, 'model A { id Int @id\n b Int }\n'),
        }
        for label, (migrations, schema) in cases.items():
            with self.subTest(label):
                shutil.rmtree(self.new, ignore_errors=True)
                self.log.unlink(missing_ok=True)
                release_tree(self.new, migrations, **({'schema': schema} if schema else {}))
                code, err = self.run_release()
                self.assert_refused_before_switch(code, err)
                self.assertNotIn('npm', self.calls())
                self.assertIn('schema-approvals', err)

    def test_extra_file_under_prisma_is_detected(self):
        release_tree(self.new, self.base)
        (self.new / 'server/prisma/sql').mkdir()
        (self.new / 'server/prisma/sql/manual.sql').write_text('DROP TABLE a;\n')
        self.assert_refused_before_switch(*self.run_release())

    def test_first_activation_without_active_release_is_refused(self):
        (self.root / 'current').unlink()
        release_tree(self.new, self.base)
        code, err = self.run_release()
        self.assertEqual(code, 3, err)
        self.assertIn('no active release', err)
        self.assertFalse((self.root / 'current').exists())

    def test_approved_change_requires_every_new_migration_applied_with_matching_checksum(self):
        release_tree(self.new, {**self.base, '20261101000000_add': 'ALTER TABLE a ADD b int;\n'})
        self.approve('previous')
        # Not applied yet.
        self.rows.write_text(json.dumps([{'migration_name': '20260101000000_init', 'checksum': 'x', 'finished': True, 'active': True}]))
        code, err = self.run_release()
        self.assert_refused_before_switch(code, err)
        self.assertIn('20261101000000_add', err)
        # Applied but with different SQL than this release.
        self.rows.write_text(json.dumps([{'migration_name': '20261101000000_add', 'checksum': 'other', 'finished': True, 'active': True}]))
        self.assert_refused_before_switch(*self.run_release())
        # A failed migration anywhere blocks activation.
        self.applied(['20261101000000_add'], [{'migration_name': 'x', 'checksum': 'y', 'finished': False, 'active': True}])
        code, err = self.run_release()
        self.assert_refused_before_switch(code, err)
        self.assertIn('unfinished', err)
        # History unreadable (e.g. database down): refuse, do not guess.
        self.rows.unlink()
        code, err = self.run_release()
        self.assert_refused_before_switch(code, err)
        self.assertIn('could not be read', err)

    def test_approved_and_applied_change_activates(self):
        release_tree(self.new, {**self.base, '20261101000000_add': 'ALTER TABLE a ADD b int;\n'})
        self.approve('previous')
        self.applied(['20261101000000_add'])
        code, err = self.run_release()
        self.assertEqual(code, 0, err)
        self.assertEqual(self.current(), str(self.new))
        self.assertIn('node-e', self.calls())

    def test_rollback_stop_never_restores_old_code_after_failed_health(self):
        release_tree(self.new, {**self.base, '20261101000000_add': 'ALTER TABLE a ADD b int;\n'})
        self.approve('stop')
        self.applied(['20261101000000_add'])
        (self.bin / 'curl').write_text('#!/bin/bash\nexit 7\n')
        code, err = self.run_release()
        self.assertEqual(code, 1, err)
        self.assertFalse((self.root / 'current').exists())
        lines = self.calls().splitlines()
        self.assertEqual([l for l in lines if 'systemctl' in l][-2:], ['sudo -n /usr/bin/systemctl stop bambook-dev.service', 'sudo -n /usr/bin/systemctl stop bambook-dev-mist.service'])
        self.assertFalse((self.root / '.activation.json').exists())

    def test_rollback_previous_restores_old_code_after_failed_health(self):
        release_tree(self.new, {**self.base, '20261101000000_add': 'ALTER TABLE a ADD b int;\n'})
        self.approve('previous')
        self.applied(['20261101000000_add'])
        (self.bin / 'curl').write_text('#!/bin/bash\nexit 7\n')
        code, _ = self.run_release()
        self.assertEqual(code, 1)
        self.assertEqual(self.current(), str(self.old))

    def test_approval_must_match_release_schema_and_active_release(self):
        release_tree(self.new, {**self.base, '20261101000000_add': 'ALTER TABLE a ADD b int;\n'})
        self.applied(['20261101000000_add'])
        for label, kwargs in {'schema': {'schema': '0' * 64}, 'from': {'frm': 'c' * 40}}.items():
            with self.subTest(label):
                self.approve('previous')
                path = self.etc / 'schema-approvals' / f'{NEW}.json'
                data = json.loads(path.read_text())
                data.update({'schema': kwargs.get('schema', data['schema']), 'from': kwargs.get('frm', data['from'])})
                path.write_text(json.dumps(data))
                code, err = self.run_release()
                self.assert_refused_before_switch(code, err)
                self.assertIn('does not match', err)
        with self.subTest('rollback value'):
            self.approve('maybe')
            code, err = self.run_release()
            self.assert_refused_before_switch(code, err)

    def test_first_activation_approval_allows_only_stop(self):
        (self.root / 'current').unlink()
        release_tree(self.new, self.base)
        code, err = self.run_release()
        schema = err.split('schema ')[-1].split(',')[0]
        self.approve('previous', schema=schema, frm='')
        code, err = self.run_release()
        self.assertEqual(code, 3, err)
        self.assertIn('first activation allows only "stop"', err)
        self.approve('stop', schema=schema, frm='')
        # With nothing to compare against, every migration of the release must be recorded as applied.
        self.applied([])
        code, err = self.run_release()
        self.assertEqual(code, 3, err)
        self.assertIn('20260101000000_init', err)
        self.applied(['20260101000000_init'])
        code, err = self.run_release()
        self.assertEqual(code, 0, err)
        self.assertEqual(self.current(), str(self.new))

    def test_group_or_world_writable_approval_is_rejected(self):
        release_tree(self.new, {**self.base, '20261101000000_add': 'ALTER TABLE a ADD b int;\n'})
        self.applied(['20261101000000_add'])
        path = self.approve('previous')
        path.chmod(0o666)
        code, err = self.run_release()
        self.assert_refused_before_switch(code, err)
        self.assertIn('writable by others', err)

    def _populate_assets(self, release, lessons=None, fonts=None):
        if lessons:
            base = release / 'web/manual/assets/lessons'
            for rel, content in lessons.items():
                target = base / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(content)
        if fonts:
            base = release / 'server/assets/fonts'
            base.mkdir(parents=True, exist_ok=True)
            for name, content in fonts.items():
                (base / name).write_bytes(content)

    def test_shared_assets_skip_gracefully_when_optional_dirs_missing(self):
        release_tree(self.new, self.base)
        code, err = self.run_release()
        self.assertEqual(code, 0, err)
        self.assertEqual(self.current(), str(self.new))
        self.assertFalse((self.root / 'shared/manual-assets').exists())
        self.assertFalse((self.root / 'shared/fonts').exists())
        for name in ('logs', 'storage', 'data', 'output'):
            self.assertEqual(stat.S_IMODE((self.root / 'shared' / name).stat().st_mode), 0o750)

    def test_shared_assets_warm_up_permissions_idempotency_and_no_release_mutation(self):
        lesson_a = b'webp-lesson-alpha-bytes'
        lesson_b = b'png-lesson-beta-bytes'
        font_reg = b'font-regular-woff2-bytes'
        font_bold = b'font-bold-woff2-bytes'
        sha_a = hashlib.sha256(lesson_a).hexdigest()
        sha_b = hashlib.sha256(lesson_b).hexdigest()
        combined_fonts = hashlib.sha256(
            f'BambookDocumentSans-Regular.woff2\0{hashlib.sha256(font_reg).hexdigest()}\n'
            f'BambookDocumentSans-Bold.woff2\0{hashlib.sha256(font_bold).hexdigest()}\n'.encode()
        ).hexdigest()

        # Pre-existing unrelated shared asset & font dir must never be pruned.
        stale_blob = self.root / 'shared/manual-assets/sha256' / ('f' * 64 + '.webp')
        stale_blob.parent.mkdir(parents=True, exist_ok=True)
        stale_blob.write_bytes(b'old-blob')
        stale_blob.chmod(0o644)
        stale_font_dir = self.root / 'shared/fonts' / ('e' * 64)
        stale_font_dir.mkdir(parents=True, exist_ok=True)
        (stale_font_dir / 'BambookDocumentSans-Regular.woff2').write_bytes(b'old-font')

        release_tree(self.new, self.base)
        self._populate_assets(
            self.new,
            lessons={'lesson-a/step1.webp': lesson_a, 'lesson-b/step2.PNG': lesson_b},
            fonts={
                'BambookDocumentSans-Regular.woff2': font_reg,
                'BambookDocumentSans-Bold.woff2': font_bold,
                'README.md': b'ignored',
            },
        )
        # Symlink inside lessons dir must be skipped safely.
        (self.new / 'web/manual/assets/lessons/lesson-a/escape.webp').symlink_to(self.etc / 'backend.env')

        code, err = self.run_release()
        self.assertEqual(code, 0, err)
        self.assertEqual(self.current(), str(self.new))

        # Directories are 0755 (Nginx readable); runtime private dirs stay 0750.
        for d in (
            self.root / 'shared/manual-assets',
            self.root / 'shared/manual-assets/sha256',
            self.root / 'shared/fonts',
            self.root / 'shared/fonts' / combined_fonts,
        ):
            self.assertEqual(stat.S_IMODE(d.stat().st_mode), 0o755, str(d))
        for name in ('logs', 'storage', 'data', 'output'):
            self.assertEqual(stat.S_IMODE((self.root / 'shared' / name).stat().st_mode), 0o750)

        # Verify blobs, fonts, permissions, ignored extras, and absence of temp files.
        blob_a = self.root / 'shared/manual-assets/sha256' / f'{sha_a}.webp'
        blob_b = self.root / 'shared/manual-assets/sha256' / f'{sha_b}.png'
        self.assertEqual(blob_a.read_bytes(), lesson_a)
        self.assertEqual(blob_b.read_bytes(), lesson_b)
        self.assertEqual(stat.S_IMODE(blob_a.stat().st_mode), 0o644)
        self.assertEqual(stat.S_IMODE(blob_b.stat().st_mode), 0o644)
        self.assertEqual(len(list((self.root / 'shared/manual-assets/sha256').glob('.tmp-*'))), 0)
        self.assertEqual(
            {p.name for p in (self.root / 'shared/manual-assets/sha256').iterdir()},
            {stale_blob.name, f'{sha_a}.webp', f'{sha_b}.png'},
        )

        font_dir = self.root / 'shared/fonts' / combined_fonts
        for fname, content in (
            ('BambookDocumentSans-Regular.woff2', font_reg),
            ('BambookDocumentSans-Bold.woff2', font_bold),
        ):
            target = font_dir / fname
            self.assertEqual(target.read_bytes(), content)
            self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o644)
        self.assertFalse((font_dir / 'README.md').exists())
        self.assertEqual(len(list(font_dir.glob('.tmp-*'))), 0)
        self.assertTrue(stale_blob.is_file())
        self.assertTrue((stale_font_dir / 'BambookDocumentSans-Regular.woff2').is_file())

        # Original files inside $release remain untouched regular files (Stage 1 dual-write only).
        for rel, content in (
            ('web/manual/assets/lessons/lesson-a/step1.webp', lesson_a),
            ('web/manual/assets/lessons/lesson-b/step2.PNG', lesson_b),
            ('server/assets/fonts/BambookDocumentSans-Regular.woff2', font_reg),
            ('server/assets/fonts/BambookDocumentSans-Bold.woff2', font_bold),
        ):
            p = self.new / rel
            self.assertFalse(p.is_symlink(), str(p))
            self.assertTrue(p.is_file(), str(p))
            self.assertEqual(p.read_bytes(), content)

        # Second run is idempotent and does not overwrite existing blobs/fonts (same inode).
        blob_a_inode = blob_a.stat().st_ino
        font_reg_inode = (font_dir / 'BambookDocumentSans-Regular.woff2').stat().st_ino
        code, err = self.run_release()
        self.assertEqual(code, 0, err)
        self.assertEqual(blob_a.stat().st_ino, blob_a_inode)
        self.assertEqual((font_dir / 'BambookDocumentSans-Regular.woff2').stat().st_ino, font_reg_inode)

    def test_shared_assets_failure_stops_before_switching_current(self):
        lesson_a = b'webp-lesson-alpha-bytes'
        sha_a = hashlib.sha256(lesson_a).hexdigest()
        # Collide with a directory at the target blob path to trigger an explicit failure.
        bad_target = self.root / 'shared/manual-assets/sha256' / f'{sha_a}.webp'
        bad_target.mkdir(parents=True, exist_ok=True)
        release_tree(self.new, self.base)
        self._populate_assets(self.new, lessons={'lesson-a/step1.webp': lesson_a})
        code, err = self.run_release()
        self.assertNotEqual(code, 0)
        self.assertIn('not a regular file', err)
        self.assertEqual(self.current(), str(self.old))
        self.assertNotIn('systemctl', self.calls())

    def test_shared_assets_restrictive_umask_stale_tmp_cleanup_and_mode_repair(self):
        lesson_a = b'webp-umask-lesson'
        font_reg = b'font-regular-only'
        sha_a = hashlib.sha256(lesson_a).hexdigest()
        combined_fonts = hashlib.sha256(
            f'BambookDocumentSans-Regular.woff2\0{hashlib.sha256(font_reg).hexdigest()}\n'.encode()
        ).hexdigest()

        # Pre-create stale .tmp-* regular files, symlinks, and dirs in both destinations.
        outside_target = self.tmp / 'keep-me.txt'
        outside_target.write_text('keep')
        manual_dst = self.root / 'shared/manual-assets/sha256'
        font_dst = self.root / 'shared/fonts' / combined_fonts
        for dst_dir in (manual_dst, font_dst):
            dst_dir.mkdir(parents=True)
            dst_dir.chmod(0o750)
            (dst_dir / '.tmp-stale-reg').write_bytes(b'partial')
            (dst_dir / '.tmp-stale-link').symlink_to(outside_target)
            (dst_dir / '.tmp-stale-dir').mkdir()

        # Pre-create an existing regular file with restrictive mode 0o640 to verify repair in place.
        existing_blob = manual_dst / f'{sha_a}.webp'
        existing_blob.write_bytes(lesson_a)
        existing_blob.chmod(0o640)
        existing_inode = existing_blob.stat().st_ino

        release_tree(self.new, self.base)
        self._populate_assets(
            self.new,
            lessons={'lesson-a/step1.webp': lesson_a},
            fonts={'BambookDocumentSans-Regular.woff2': font_reg},
        )
        # Run under restrictive umask(0o027) so mkdir/mkstemp defaults would be 0750/0640 without explicit chmod/fchmod.
        code, err = self.run_release(umask=0o027)
        self.assertEqual(code, 0, err)

        for d in (
            self.root / 'shared/manual-assets',
            manual_dst,
            self.root / 'shared/fonts',
            font_dst,
        ):
            self.assertEqual(stat.S_IMODE(d.stat().st_mode), 0o755, str(d))

        self.assertEqual(existing_blob.stat().st_ino, existing_inode)
        self.assertEqual(stat.S_IMODE(existing_blob.stat().st_mode), 0o644)

        # Partial font dir warmed only the present Regular font with mode 0644.
        regular_dst = font_dst / 'BambookDocumentSans-Regular.woff2'
        self.assertEqual(regular_dst.read_bytes(), font_reg)
        self.assertEqual(stat.S_IMODE(regular_dst.stat().st_mode), 0o644)
        self.assertFalse((font_dst / 'BambookDocumentSans-Bold.woff2').exists())

        # Stale regular .tmp-* files removed; symlink and dir untouched.
        for dst_dir in (manual_dst, font_dst):
            self.assertFalse((dst_dir / '.tmp-stale-reg').exists())
            self.assertTrue((dst_dir / '.tmp-stale-link').is_symlink())
            self.assertTrue((dst_dir / '.tmp-stale-dir').is_dir())
        self.assertEqual(outside_target.read_text(), 'keep')

    def test_shared_assets_rejects_symlinks_on_shared_dir_and_dst_and_skips_symlink_src_root(self):
        lesson_a = b'webp-symlink-check'
        sha_a = hashlib.sha256(lesson_a).hexdigest()
        external = self.tmp / 'external-target'
        external.mkdir()
        external_file = self.tmp / 'external-file'
        external_file.write_bytes(b'original')

        release_tree(self.new, self.base)
        self._populate_assets(self.new, lessons={'lesson-a/step1.webp': lesson_a})

        # 1) shared/manual-assets is a symlink -> refuse before switching current.
        (self.root / 'shared/manual-assets').symlink_to(external)
        code, err = self.run_release()
        self.assertNotEqual(code, 0)
        self.assertIn('not a directory', err)
        self.assertEqual(self.current(), str(self.old))
        self.assertEqual(list(external.iterdir()), [])
        (self.root / 'shared/manual-assets').unlink()

        # 2) dst blob path is a symlink -> refuse before switching current.
        manual_dst = self.root / 'shared/manual-assets/sha256'
        manual_dst.mkdir(parents=True)
        (manual_dst / f'{sha_a}.webp').symlink_to(external_file)
        code, err = self.run_release()
        self.assertNotEqual(code, 0)
        self.assertIn('not a regular file', err)
        self.assertEqual(self.current(), str(self.old))
        self.assertEqual(external_file.read_bytes(), b'original')
        shutil.rmtree(self.root / 'shared/manual-assets')

        # 3) src_root is a symlink -> skipped safely without copying or failing.
        lessons_dir = self.new / 'web/manual/assets/lessons'
        shutil.rmtree(lessons_dir)
        (external / 'secret.webp').write_bytes(b'do-not-copy')
        lessons_dir.symlink_to(external)
        code, err = self.run_release()
        self.assertEqual(code, 0, err)
        self.assertFalse((self.root / 'shared/manual-assets').exists())

    def test_shared_assets_sigterm_cleans_up_tmp_file_and_exits_143(self):
        script_text = SCRIPT.read_text()
        snippet = script_text.split("warm_shared_assets=$(cat <<'PY'\n", 1)[1].split('\nPY\n', 1)[0]
        self.assertIn("signal.signal(signal.SIGTERM", snippet)
        self.assertIn("O_DIRECTORY", snippet)
        self.assertLess(snippet.index('os.fsync(writer.fileno())'), snippet.index('os.fchmod(writer.fileno(), 0o644)'))
        self.assertLess(snippet.index('os.fchmod(writer.fileno(), 0o644)'), snippet.index('os.link(tmp_path, dst)'))

        # Trigger SIGTERM during shutil.copyfileobj to prove the handler triggers finally cleanup.
        lesson_a = b'webp-sigterm-payload'
        release_tree(self.new, self.base)
        self._populate_assets(self.new, lessons={'lesson-a/step1.webp': lesson_a})
        harness = (
            'import os, shutil, signal, sys\n'
            'def boom(src, dst, length=0):\n'
            '    dst.write(b"partial")\n'
            '    os.kill(os.getpid(), signal.SIGTERM)\n'
            'shutil.copyfileobj = boom\n'
            + snippet
        )
        result = subprocess.run(
            ['/usr/bin/python3', '-I', '-c', harness, str(self.new), str(self.root)],
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertEqual(result.returncode, 143, result.stderr)
        manual_dst = self.root / 'shared/manual-assets/sha256'
        self.assertTrue(manual_dst.is_dir())
        self.assertEqual(list(manual_dst.iterdir()), [])

    def _seed_shared_store(self, lessons=None, fonts=None):
        manual_meta = {}
        manual_store = self.root / 'shared/manual-assets/sha256'
        if lessons:
            manual_store.mkdir(parents=True, exist_ok=True)
            for rel, (content, mode) in lessons.items():
                ext = os.path.splitext(rel)[1].lower()
                blob = hashlib.sha256(content).hexdigest() + ext
                p = manual_store / blob
                p.write_bytes(content)
                p.chmod(mode)
                manual_meta[rel] = blob
        fonts_meta = None
        if fonts:
            present = []
            files_map = {}
            for name in ('BambookDocumentSans-Regular.woff2', 'BambookDocumentSans-Bold.woff2'):
                if name in fonts:
                    content, _ = fonts[name]
                    digest = hashlib.sha256(content).hexdigest()
                    present.append((name, digest))
                    files_map[name] = digest
            combined = hashlib.sha256(''.join(f'{n}\0{d}\n' for n, d in present).encode()).hexdigest()
            font_store = self.root / 'shared/fonts' / combined
            font_store.mkdir(parents=True, exist_ok=True)
            for name, (content, mode) in fonts.items():
                p = font_store / name
                p.write_bytes(content)
                p.chmod(mode)
            fonts_meta = {'combined': combined, 'files': files_map}
        return manual_meta, fonts_meta

    def _write_manifest(self, payload):
        target = self.new / 'web/.shared-assets.json'
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(payload), encoding='utf-8')
        return target

    def test_hydrate_restores_manual_assets_and_fonts_removes_manifest_and_warms_new(self):
        old_webp = b'old-lesson-webp-bytes'
        old_png = b'old-lesson-png-bytes'
        new_webp = b'new-lesson-76-webp-bytes'
        font_reg = b'font-regular-bytes'
        font_bold = b'font-bold-bytes'

        manual_meta, fonts_meta = self._seed_shared_store(
            lessons={
                'web/manual/assets/lessons/lesson-01/step1.webp': (old_webp, 0o640),
                'web/manual/assets/lessons/lesson-01/step2.PNG': (old_png, 0o644),
                'web/manual/assets/lessons/lesson-01/step3.WEBP': (b'upper-webp-bytes', 0o644),
            },
            fonts={
                'BambookDocumentSans-Regular.woff2': (font_reg, 0o644),
                'BambookDocumentSans-Bold.woff2': (font_bold, 0o644),
            },
        )
        release_tree(self.new, self.base)
        (self.new / 'server').chmod(0o750)
        self._populate_assets(self.new, lessons={'lesson-76/step1.webp': new_webp})
        manifest_path = self._write_manifest({
            'schemaVersion': 1,
            'baseCommit': OLD,
            'manualAssets': manual_meta,
            'fonts': fonts_meta,
        })

        code, err = self.run_release(umask=0o027)
        self.assertEqual(code, 0, err)
        self.assertEqual(self.current(), str(self.new))
        self.assertFalse(manifest_path.exists())
        # Must not relax existing $release/server permissions when hydrating fonts.
        self.assertEqual(stat.S_IMODE((self.new / 'server').stat().st_mode), 0o750)

        for rel, expected in (
            ('web/manual/assets/lessons/lesson-01/step1.webp', old_webp),
            ('web/manual/assets/lessons/lesson-01/step2.PNG', old_png),
            ('web/manual/assets/lessons/lesson-01/step3.WEBP', b'upper-webp-bytes'),
            ('web/manual/assets/lessons/lesson-76/step1.webp', new_webp),
            ('server/assets/fonts/BambookDocumentSans-Regular.woff2', font_reg),
            ('server/assets/fonts/BambookDocumentSans-Bold.woff2', font_bold),
        ):
            p = self.new / rel
            self.assertFalse(p.is_symlink(), rel)
            self.assertTrue(p.is_file(), rel)
            self.assertEqual(p.read_bytes(), expected, rel)
            self.assertEqual(stat.S_IMODE(p.stat().st_mode), 0o644, rel)

        # Hydrated files are hardlinks to shared store; removing the release preserves shared bytes.
        shared_old = self.root / 'shared/manual-assets/sha256' / (hashlib.sha256(old_webp).hexdigest() + '.webp')
        shared_new = self.root / 'shared/manual-assets/sha256' / (hashlib.sha256(new_webp).hexdigest() + '.webp')
        self.assertTrue(shared_new.is_file())
        self.assertEqual(shared_old.stat().st_ino, (self.new / 'web/manual/assets/lessons/lesson-01/step1.webp').stat().st_ino)
        self.assertEqual(stat.S_IMODE(shared_old.stat().st_mode), 0o644)
        shutil.rmtree(self.new)
        self.assertEqual(shared_old.read_bytes(), old_webp)
        self.assertEqual((self.root / 'shared/fonts' / fonts_meta['combined'] / 'BambookDocumentSans-Regular.woff2').read_bytes(), font_reg)

    def test_hydrate_exdev_fallback_copies_atomically_with_0644(self):
        script_text = SCRIPT.read_text()
        snippet = script_text.split("hydrate_shared_assets=$(cat <<'PY'\n", 1)[1].split('\nPY\n', 1)[0]
        old_webp = b'exdev-lesson-bytes'
        manual_meta, fonts_meta = self._seed_shared_store(
            lessons={'web/manual/assets/lessons/lesson-01/step1.webp': (old_webp, 0o644)},
        )
        release_tree(self.new, self.base)
        manifest_path = self._write_manifest({
            'schemaVersion': 1,
            'baseCommit': OLD,
            'manualAssets': manual_meta,
            'fonts': fonts_meta,
        })
        harness = (
            'import errno, os, sys\n'
            '_real_link = os.link\n'
            'def _cross_dev(src, dst):\n'
            '    if ".hydrate-" not in os.path.basename(src):\n'
            '        raise OSError(errno.EXDEV, "cross-device link")\n'
            '    return _real_link(src, dst)\n'
            'os.link = _cross_dev\n'
            + snippet
        )
        result = subprocess.run(
            ['/usr/bin/python3', '-I', '-c', harness, str(self.new), str(self.root)],
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        dst = self.new / 'web/manual/assets/lessons/lesson-01/step1.webp'
        self.assertEqual(dst.read_bytes(), old_webp)
        self.assertEqual(stat.S_IMODE(dst.stat().st_mode), 0o644)
        self.assertFalse(manifest_path.exists())
        self.assertEqual(list(dst.parent.glob('.hydrate-*')), [])

    def test_hydrate_eperm_and_unreadable_non_owner_fallback_to_public_copy(self):
        script_text = SCRIPT.read_text()
        snippet = script_text.split("hydrate_shared_assets=$(cat <<'PY'\n", 1)[1].split('\nPY\n', 1)[0]
        payload = b'fallback-copy-bytes'

        # 1) EPERM on os.link -> atomic copy with mode 0644.
        manual_meta, fonts_meta = self._seed_shared_store(
            lessons={'web/manual/assets/lessons/lesson-01/step1.webp': (payload, 0o644)},
        )
        release_tree(self.new, self.base)
        self._write_manifest({'schemaVersion': 1, 'baseCommit': OLD, 'manualAssets': manual_meta, 'fonts': fonts_meta})
        eperm_harness = (
            'import errno, os\n'
            '_real_link = os.link\n'
            'def _eperm(src, dst):\n'
            '    if ".hydrate-" not in os.path.basename(src):\n'
            '        raise OSError(errno.EPERM, "protected hardlink")\n'
            '    return _real_link(src, dst)\n'
            'os.link = _eperm\n'
            + snippet
        )
        result = subprocess.run(['/usr/bin/python3', '-I', '-c', eperm_harness, str(self.new), str(self.root)], capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        dst = self.new / 'web/manual/assets/lessons/lesson-01/step1.webp'
        shared_src = self.root / 'shared/manual-assets/sha256' / next(iter(manual_meta.values()))
        self.assertEqual(dst.read_bytes(), payload)
        self.assertEqual(stat.S_IMODE(dst.stat().st_mode), 0o644)
        self.assertNotEqual(dst.stat().st_ino, shared_src.stat().st_ino)

        # 2) Non-owner 0o640 file that chmod cannot fix -> unlink hardlink and copy as 0o644.
        shutil.rmtree(self.new)
        shutil.rmtree(self.root / 'shared/manual-assets')
        manual_meta, fonts_meta = self._seed_shared_store(
            lessons={'web/manual/assets/lessons/lesson-01/step1.webp': (payload, 0o640)},
        )
        release_tree(self.new, self.base)
        self._write_manifest({'schemaVersion': 1, 'baseCommit': OLD, 'manualAssets': manual_meta, 'fonts': fonts_meta})
        non_owner_harness = (
            'import os\n'
            '_real_chmod = os.chmod\n'
            'def _no_file_chmod(path, mode):\n'
            '    if path.endswith("step1.webp"):\n'
            '        return None\n'
            '    return _real_chmod(path, mode)\n'
            '_real_geteuid = os.geteuid\n'
            'os.geteuid = lambda: _real_geteuid() + 1\n'
            'os.chmod = _no_file_chmod\n'
            + snippet
        )
        result = subprocess.run(['/usr/bin/python3', '-I', '-c', non_owner_harness, str(self.new), str(self.root)], capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        dst = self.new / 'web/manual/assets/lessons/lesson-01/step1.webp'
        shared_src = self.root / 'shared/manual-assets/sha256' / next(iter(manual_meta.values()))
        self.assertEqual(dst.read_bytes(), payload)
        self.assertEqual(stat.S_IMODE(dst.stat().st_mode), 0o644)
        self.assertNotEqual(dst.stat().st_ino, shared_src.stat().st_ino)

    def test_hydrate_phase2_failure_rolls_back_partial_files_and_keeps_manifest(self):
        script_text = SCRIPT.read_text()
        snippet = script_text.split("hydrate_shared_assets=$(cat <<'PY'\n", 1)[1].split('\nPY\n', 1)[0]
        a_bytes, b_bytes = b'phase2-alpha', b'phase2-beta'
        manual_meta, fonts_meta = self._seed_shared_store(
            lessons={
                'web/manual/assets/lessons/a-lesson/01.webp': (a_bytes, 0o644),
                'web/manual/assets/lessons/b-lesson/02.webp': (b_bytes, 0o644),
            },
        )
        release_tree(self.new, self.base)
        manifest_path = self._write_manifest({
            'schemaVersion': 1,
            'baseCommit': OLD,
            'manualAssets': manual_meta,
            'fonts': fonts_meta,
        })
        harness = (
            'import os\n'
            '_real_link = os.link\n'
            '_count = [0]\n'
            'def _fail_second(src, dst):\n'
            '    _count[0] += 1\n'
            '    if _count[0] == 2:\n'
            '        raise RuntimeError("injected phase2 failure")\n'
            '    return _real_link(src, dst)\n'
            'os.link = _fail_second\n'
            + snippet
        )
        result = subprocess.run(['/usr/bin/python3', '-I', '-c', harness, str(self.new), str(self.root)], capture_output=True, text=True, timeout=15)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('injected phase2 failure', result.stderr)
        self.assertTrue(manifest_path.is_file())
        self.assertFalse((self.new / 'web/manual/assets/lessons/a-lesson/01.webp').exists())
        self.assertFalse((self.new / 'web/manual/assets/lessons/b-lesson/02.webp').exists())
        self.assertFalse((self.new / 'web/manual').exists())

    def test_hydrate_fsync_failure_rolls_back_and_preserves_manifest(self):
        script_text = SCRIPT.read_text()
        snippet = script_text.split("hydrate_shared_assets=$(cat <<'PY'\n", 1)[1].split('\nPY\n', 1)[0]
        manual_meta, fonts_meta = self._seed_shared_store(
            lessons={'web/manual/assets/lessons/a-lesson/01.webp': (b'fsync-test', 0o644)},
        )
        release_tree(self.new, self.base)
        manifest_path = self._write_manifest({
            'schemaVersion': 1,
            'baseCommit': OLD,
            'manualAssets': manual_meta,
            'fonts': fonts_meta,
        })
        harness = (
            'import os\n'
            'def _boom(fd):\n'
            '    raise OSError("injected fsync failure")\n'
            'os.fsync = _boom\n'
            + snippet
        )
        result = subprocess.run(['/usr/bin/python3', '-I', '-c', harness, str(self.new), str(self.root)], capture_output=True, text=True, timeout=15)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('injected fsync failure', result.stderr)
        self.assertTrue(manifest_path.is_file())
        self.assertFalse((self.new / 'web/manual/assets/lessons/a-lesson/01.webp').exists())
        self.assertFalse((self.new / 'web/manual').exists())

    def test_hydrate_rejects_invalid_paths_symlinks_corruption_and_leaves_no_partial_output(self):
        good_webp = b'good-lesson-bytes'
        good_blob = hashlib.sha256(good_webp).hexdigest() + '.webp'
        bad_webp = b'corrupt-target-bytes'
        bad_blob = hashlib.sha256(bad_webp).hexdigest() + '.webp'
        font_reg = b'font-regular-bytes'
        font_sha = hashlib.sha256(font_reg).hexdigest()
        font_combined = hashlib.sha256(f'BambookDocumentSans-Regular.woff2\0{font_sha}\n'.encode()).hexdigest()

        def reset_case():
            shutil.rmtree(self.new, ignore_errors=True)
            for name in ('manual-assets', 'fonts'):
                p = self.root / 'shared' / name
                if p.is_symlink() or p.is_file():
                    p.unlink()
                elif p.is_dir():
                    shutil.rmtree(p)
            self.log.unlink(missing_ok=True)
            release_tree(self.new, self.base)

        def assert_failed_cleanly(label, expected_msg, check_no_good=True):
            code, err = self.run_release()
            self.assertNotEqual(code, 0, f'{label} unexpectedly succeeded')
            self.assertIn(expected_msg, err, label)
            self.assertEqual(self.current(), str(self.old), label)
            self.assertNotIn('systemctl', self.calls(), label)
            if check_no_good:
                self.assertFalse((self.new / 'web/manual/assets/lessons/good/a.webp').exists(), label)

        bad_cases = [
            ('dotdot traversal', {'web/manual/assets/lessons/../escape.webp': good_blob}, None, 'unsafe'),
            ('absolute path', {'/etc/passwd': good_blob}, None, 'outside allowed prefix'),
            ('wrong prefix', {'web/index.html': good_blob}, None, 'outside allowed prefix'),
            ('backslash', {'web/manual/assets/lessons/a\\b.webp': good_blob}, None, 'invalid manual asset path'),
            ('dot segment', {'web/manual/assets/lessons/./a.webp': good_blob}, None, 'unsafe'),
            ('bad blob key', {'web/manual/assets/lessons/good/b.webp': '../etc/passwd'}, None, 'invalid manual asset blob key'),
            ('segment over 255 bytes', {'web/manual/assets/lessons/good/' + ('a' * 252) + '.webp': good_blob}, None, 'exceeds 255 bytes'),
            ('path over 1024 bytes', {'web/manual/assets/lessons/' + '/'.join(['d' * 200] * 5) + '/a.webp': good_blob}, None, 'exceeds byte limit'),
            ('missing blob', {'web/manual/assets/lessons/good/b.webp': bad_blob}, None, 'missing shared manual asset blob'),
            ('font allowlist', {}, {'combined': '0' * 64, 'files': {'evil.woff2': font_sha}}, 'allowlist'),
            ('font combined mismatch', {}, {'combined': '0' * 64, 'files': {'BambookDocumentSans-Regular.woff2': font_sha}}, 'combined digest mismatch'),
        ]
        for label, extra_manual, fonts_override, expected_msg in bad_cases:
            with self.subTest(label=label):
                reset_case()
                self._seed_shared_store(
                    lessons={'web/manual/assets/lessons/good/a.webp': (good_webp, 0o644)},
                    fonts={'BambookDocumentSans-Regular.woff2': (font_reg, 0o644)},
                )
                manual = {'web/manual/assets/lessons/good/a.webp': good_blob, **extra_manual}
                self._write_manifest({
                    'schemaVersion': 1,
                    'baseCommit': OLD,
                    'manualAssets': manual,
                    'fonts': fonts_override,
                })
                assert_failed_cleanly(label, expected_msg)

        with self.subTest('unknown key and bad schema'):
            for payload, msg in (
                ({}, 'schemaVersion'),
                ({'schemaVersion': 1, 'baseCommit': OLD, 'manualAssets': {}, 'extra': 1}, 'unknown'),
                ({'schemaVersion': True, 'baseCommit': OLD, 'manualAssets': {}}, 'schemaVersion'),
                ({'schemaVersion': 1.0, 'baseCommit': OLD, 'manualAssets': {}}, 'schemaVersion'),
                ({'schemaVersion': 2, 'baseCommit': OLD, 'manualAssets': {}}, 'schemaVersion'),
                ({'schemaVersion': 1, 'baseCommit': 'bad', 'manualAssets': {}}, 'baseCommit'),
            ):
                reset_case()
                self._write_manifest(payload)
                assert_failed_cleanly(msg, msg)

        with self.subTest('strict json rejects duplicate keys and constants'):
            for raw, msg in (
                (f'{{"schemaVersion":1,"schemaVersion":1,"baseCommit":"{OLD}","manualAssets":{{}}}}', 'duplicate JSON key'),
                (f'{{"schemaVersion":1,"baseCommit":"{OLD}","manualAssets":{{}},"fonts":NaN}}', 'invalid JSON constant'),
                (f'{{"schemaVersion":1,"baseCommit":"{OLD}","manualAssets":{{}},"fonts":Infinity}}', 'invalid JSON constant'),
            ):
                reset_case()
                target = self.new / 'web/.shared-assets.json'
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(raw, encoding='utf-8')
                assert_failed_cleanly(msg, msg)

        with self.subTest('symlink root shared dir'):
            reset_case()
            external_shared = self.tmp / 'ext-shared'
            external_shared.mkdir(exist_ok=True)
            real_shared = self.root / 'shared'
            backup_shared = self.tmp / 'shared-backup'
            shutil.move(str(real_shared), str(backup_shared))
            try:
                real_shared.symlink_to(external_shared)
                self._write_manifest({'schemaVersion': 1, 'baseCommit': OLD, 'manualAssets': {}})
                assert_failed_cleanly('symlink shared root', 'shared path is not a directory')
            finally:
                if real_shared.is_symlink():
                    real_shared.unlink()
                shutil.move(str(backup_shared), str(real_shared))

        with self.subTest('corrupt blob checksum'):
            reset_case()
            self._seed_shared_store(lessons={'web/manual/assets/lessons/good/a.webp': (good_webp, 0o644)})
            corrupt = self.root / 'shared/manual-assets/sha256' / bad_blob
            corrupt.write_bytes(b'tampered-bytes')
            self._write_manifest({
                'schemaVersion': 1,
                'baseCommit': OLD,
                'manualAssets': {
                    'web/manual/assets/lessons/good/a.webp': good_blob,
                    'web/manual/assets/lessons/bad/b.webp': bad_blob,
                },
                'fonts': None,
            })
            assert_failed_cleanly('corrupt blob', 'checksum mismatch')

        with self.subTest('symlink shared manual dir'):
            reset_case()
            external = self.tmp / 'ext-manual'
            external.mkdir(exist_ok=True)
            (self.root / 'shared/manual-assets').symlink_to(external)
            self._write_manifest({
                'schemaVersion': 1,
                'baseCommit': OLD,
                'manualAssets': {'web/manual/assets/lessons/good/a.webp': good_blob},
                'fonts': None,
            })
            assert_failed_cleanly('symlink manual dir', 'not a directory')

        with self.subTest('symlink shared blob file'):
            reset_case()
            self._seed_shared_store(lessons={'web/manual/assets/lessons/good/a.webp': (good_webp, 0o644)})
            outside = self.tmp / 'outside-blob.webp'
            outside.write_bytes(bad_webp)
            (self.root / 'shared/manual-assets/sha256' / bad_blob).symlink_to(outside)
            self._write_manifest({
                'schemaVersion': 1,
                'baseCommit': OLD,
                'manualAssets': {
                    'web/manual/assets/lessons/good/a.webp': good_blob,
                    'web/manual/assets/lessons/bad/b.webp': bad_blob,
                },
                'fonts': None,
            })
            assert_failed_cleanly('symlink blob', 'not a regular file')

        with self.subTest('symlink shared fonts dir and font file'):
            reset_case()
            external_fonts = self.tmp / 'ext-fonts'
            external_fonts.mkdir(exist_ok=True)
            (self.root / 'shared/fonts').symlink_to(external_fonts)
            self._write_manifest({
                'schemaVersion': 1,
                'baseCommit': OLD,
                'manualAssets': {},
                'fonts': {'combined': font_combined, 'files': {'BambookDocumentSans-Regular.woff2': font_sha}},
            })
            assert_failed_cleanly('symlink fonts dir', 'not a directory')

            reset_case()
            font_store = self.root / 'shared/fonts' / font_combined
            font_store.mkdir(parents=True)
            outside_font = self.tmp / 'outside-font.woff2'
            outside_font.write_bytes(font_reg)
            (font_store / 'BambookDocumentSans-Regular.woff2').symlink_to(outside_font)
            self._write_manifest({
                'schemaVersion': 1,
                'baseCommit': OLD,
                'manualAssets': {},
                'fonts': {'combined': font_combined, 'files': {'BambookDocumentSans-Regular.woff2': font_sha}},
            })
            assert_failed_cleanly('symlink font file', 'not a regular file')

        with self.subTest('manifest itself is symlink'):
            reset_case()
            outside_manifest = self.tmp / 'outside-manifest.json'
            outside_manifest.write_text(json.dumps({'schemaVersion': 1, 'baseCommit': OLD, 'manualAssets': {}}))
            target = self.new / 'web/.shared-assets.json'
            target.parent.mkdir(parents=True, exist_ok=True)
            target.symlink_to(outside_manifest)
            assert_failed_cleanly('manifest symlink', 'not a regular file')

        with self.subTest('existing destination refused'):
            reset_case()
            self._seed_shared_store(lessons={'web/manual/assets/lessons/good/a.webp': (good_webp, 0o644)})
            existing = self.new / 'web/manual/assets/lessons/good/a.webp'
            existing.parent.mkdir(parents=True, exist_ok=True)
            existing.write_bytes(b'conflict')
            self._write_manifest({
                'schemaVersion': 1,
                'baseCommit': OLD,
                'manualAssets': {'web/manual/assets/lessons/good/a.webp': good_blob},
                'fonts': None,
            })
            assert_failed_cleanly('existing target', 'already exists', check_no_good=False)
            self.assertEqual(existing.read_bytes(), b'conflict')

    def test_carries_only_previous_release_own_hashed_web_assets_without_accumulation(self):
        release_tree(self.new, self.base)
        old_assets = self.old / 'web/assets'
        old_assets.mkdir(parents=True, exist_ok=True)
        (old_assets / 'ProductsPage-OldHash1.js').write_bytes(b'old-products-chunk')
        (old_assets / 'Shared-SameHash.js').write_bytes(b'old-same')
        (old_assets / 'unhashed.js').write_bytes(b'ignore-me')
        (old_assets / 'Escape-OldHash2.js').symlink_to(self.etc / 'backend.env')
        # Simulate an even older 2-generations-ago carried chunk not listed in old's .web-assets-own.json
        (old_assets / 'Ancient-Gen0Hash.js').write_bytes(b'ancient-chunk')
        (self.old / '.web-assets-own.json').write_text(
            json.dumps(['ProductsPage-OldHash1.js', 'Shared-SameHash.js', 'Escape-OldHash2.js']) + '\n',
            encoding='utf-8',
        )

        new_assets = self.new / 'web/assets'
        new_assets.mkdir(parents=True, exist_ok=True)
        (new_assets / 'ProductsPage-NewHash1.js').write_bytes(b'new-products-chunk')
        (new_assets / 'Shared-SameHash.js').write_bytes(b'new-same')

        code, err = self.run_release()
        self.assertEqual(code, 0, err)
        # New chunk preserved, same-name chunk NOT overwritten
        self.assertEqual((new_assets / 'ProductsPage-NewHash1.js').read_bytes(), b'new-products-chunk')
        self.assertEqual((new_assets / 'Shared-SameHash.js').read_bytes(), b'new-same')
        # Previous release's own hashed chunk carried over for open tabs
        self.assertEqual((new_assets / 'ProductsPage-OldHash1.js').read_bytes(), b'old-products-chunk')
        # Ancient 2-gen-old chunk, unhashed file, and symlink are NOT carried over
        self.assertFalse((new_assets / 'Ancient-Gen0Hash.js').exists())
        self.assertFalse((new_assets / 'unhashed.js').exists())
        self.assertFalse((new_assets / 'Escape-OldHash2.js').exists())
        # Manifest stays outside web/ and lists ONLY the new release's own chunks
        self.assertFalse((self.new / 'web/.web-assets-own.json').exists())
        own_manifest = json.loads((self.new / '.web-assets-own.json').read_text(encoding='utf-8'))
        self.assertEqual(own_manifest, ['ProductsPage-NewHash1.js', 'Shared-SameHash.js'])

        # Re-activating the same release is strictly idempotent: carried chunks are never laundered into own_manifest
        code2, err2 = self.run_release()
        self.assertEqual(code2, 0, err2)
        own_manifest_after = json.loads((self.new / '.web-assets-own.json').read_text(encoding='utf-8'))
        self.assertEqual(own_manifest_after, ['ProductsPage-NewHash1.js', 'Shared-SameHash.js'])
        self.assertEqual((new_assets / 'ProductsPage-OldHash1.js').read_bytes(), b'old-products-chunk')

    def test_carried_web_asset_with_restrictive_source_mode_is_copied_world_readable(self):
        release_tree(self.new, self.base)
        old_assets = self.old / 'web/assets'
        old_assets.mkdir(parents=True, exist_ok=True)
        restricted = old_assets / 'PrivateUmask-OldHash9.js'
        restricted.write_bytes(b'umask-0077-chunk')
        restricted.chmod(0o600)
        (self.old / '.web-assets-own.json').write_text(
            json.dumps(['PrivateUmask-OldHash9.js']) + '\n',
            encoding='utf-8',
        )
        new_assets = self.new / 'web/assets'
        new_assets.mkdir(parents=True, exist_ok=True)
        (new_assets / 'Index-NewHash9.js').write_bytes(b'new-index')

        code, err = self.run_release()
        self.assertEqual(code, 0, err)
        carried = new_assets / 'PrivateUmask-OldHash9.js'
        self.assertEqual(carried.read_bytes(), b'umask-0077-chunk')
        self.assertEqual(stat.S_IMODE(carried.stat().st_mode) & 0o444, 0o444)
        # Source file permission in previous release was not mutated via shared inode
        self.assertEqual(stat.S_IMODE(restricted.stat().st_mode), 0o600)

if __name__ == '__main__':
    unittest.main()
