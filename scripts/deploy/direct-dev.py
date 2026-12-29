#!/usr/bin/env python3
"""Local verification and SSH delivery to the dedicated development host only."""
import argparse
from datetime import datetime, timezone
import gzip
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
PRIVATE = Path(os.environ.get('CODEX_HOME', Path.home() / '.codex')) / 'private' / 'bambook-dev-direct'
PUBLIC = 'https://bambook-dev.sylway.cloud'
PUBLIC_HEADERS = {'Cache-Control': 'no-cache', 'User-Agent': 'Bambook-Development-Delivery/1.0'}
BUNDLE_LIMIT = 64 * 1024 * 1024
EXPANDED_LIMIT = 512 * 1024 * 1024
MAX_ENTRIES = 15000
FONT_FILES = ('BambookDocumentSans-Regular.woff2', 'BambookDocumentSans-Bold.woff2')
MANUAL_LESSONS_PREFIX = 'web/manual/assets/lessons/'
MANUAL_GIT_PREFIX = 'wiki/assets/lessons'
LESSONS_GIT_PREFIX = 'wiki/lessons'
FONTS_PREFIX = 'server/assets/fonts/'
FONTS_GIT_PREFIX = 'server/assets/fonts'
SHARED_ASSETS_MANIFEST = 'web/.shared-assets.json'
SHA256_HEX_RE = re.compile(r'^[0-9a-f]{64}$')
COMMIT_SHA_RE = re.compile(r'^[0-9a-f]{40}$')
MANUAL_BLOB_RE = re.compile(r'^[0-9a-f]{64}(\.[a-z0-9]+)?$')
CAPTURE_ID_RE = re.compile(r'^[a-zA-Z0-9_-]+$')
LESSON_IMAGE_NAME_RE = re.compile(r'^[\w-][\w.-]*\.(?:webp|png|jpe?g)$', re.I)
VERIFY = ['npm', 'run', 'verify:mist']
CHECKS = [[sys.executable, 'scripts/deploy/test_direct_dev.py'],
          [sys.executable, 'scripts/deploy/test_bambook_dev_receiver.py'],
          [sys.executable, 'scripts/deploy/test_bambook_dev_release.py'],
          [sys.executable, 'scripts/deploy/test_bambook_dev_backup.py'],
          [sys.executable, 'scripts/deploy/test_bambook_dev_monitor.py'],
          [sys.executable, 'scripts/deploy/test_bambook_dev_proxy.py'], VERIFY]

def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT, text=True).strip()

def clean_revision():
    if git('status', '--porcelain', '--untracked-files=normal'):
        raise ValueError('Commit or isolate source changes before deployment.')
    revision, tree = git('rev-parse', 'HEAD'), git('rev-parse', 'HEAD^{tree}')
    if not re.fullmatch('[0-9a-f]{40}', revision):
        raise ValueError('Invalid committed revision.')
    node = subprocess.check_output(['node', '--version'], text=True).strip()
    if node.lstrip('v').split('.')[0] != (ROOT / '.nvmrc').read_text().strip():
        raise ValueError('Local Node major differs from .nvmrc.')
    return revision, tree, node

def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def save_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temp_name = tempfile.mkstemp(dir=path.parent, prefix=path.name + '.', suffix='.tmp')
    temporary = Path(temp_name)
    try:
        os.chmod(temporary, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as handle:
            handle.write(json.dumps(value, indent=2) + '\n')
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise

def load_config(path):
    value = json.loads(path.read_text())
    if value.get('host') not in ('124.222.56.61', 'bambook-dev.sylway.cloud') or value.get('user') != 'bambook-deploy':
        raise ValueError('This command is restricted to the development delivery account.')
    for name in ('key', 'knownHosts'):
        target = Path(value[name]).expanduser().resolve()
        if not target.is_file():
            raise ValueError('Missing local ' + name + ' file.')
        if name == 'key' and stat.S_IMODE(target.stat().st_mode) & 0o077:
            raise ValueError('The SSH private key must be readable only by its owner.')
        value[name] = str(target)
    return value

def ssh_command(config, action):
    return ['ssh', '-F', '/dev/null', '-i', config['key'], '-o', 'IdentitiesOnly=yes',
            '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
            '-o', 'UserKnownHostsFile=' + config['knownHosts'], '-o', 'ConnectTimeout=15',
            '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
            '-o', 'ClearAllForwardings=yes', config['user'] + '@' + config['host'], action]

def verify(tree, node, force=False):
    cache = PRIVATE / 'verification' / (tree + '.json')
    if not force and cache.is_file():
        proof = json.loads(cache.read_text())
        log = Path(proof.get('log', ''))
        if proof.get('tree') == tree and proof.get('node') == node and proof.get('commands') == CHECKS and log.is_file() and proof.get('logSha256') == digest(log):
            print('Local verification matches this exact committed source tree.', flush=True)
            return
    cache.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    log = cache.with_suffix('.log')
    print('Running full local application verification.', flush=True)
    with log.open('w') as output:
        for check in CHECKS:
            result = subprocess.run(check, cwd=ROOT, stdout=output, stderr=subprocess.STDOUT)
            if result.returncode:
                break
    log.chmod(0o600)
    if result.returncode:
        raise ValueError('Local verification failed; see ' + str(log))
    if git('rev-parse', 'HEAD^{tree}') != tree or git('status', '--porcelain', '--untracked-files=normal'):
        raise ValueError('Source changed during verification.')
    save_json(cache, {'tree': tree, 'node': node, 'commands': CHECKS, 'log': str(log), 'logSha256': digest(log)})

def wiki_source(name):
    parts = Path(name).parts
    return bool(len(parts) >= 3 and parts[0] == 'wiki' and parts[1] in ('pages', 'sop', 'roles') and name.endswith('.md'))

def runtime_source(name):
    if name in ('.nvmrc', 'scripts/deploy/bambook-dev-release.sh'):
        return True
    if wiki_source(name):
        return True
    parts = Path(name).parts
    blocked = {'node_modules', '__tests__', 'private', 'private-files', 'uploads', 'logs', 'storage', 'data', 'output', 'dist', 'docs', 'acceptance-tests', 'knowledge_api', 'scaffold-output', 'ops-panel'}
    return bool(parts and parts[0] == 'server' and not any(p in blocked or p.startswith(('.env', 'knowledge-base-')) for p in parts) and not re.search(r'\.(test|spec)\.[cm]?[jt]sx?$', name))

def bundle_path(name):
    # Receiver accepts only server/ and web/ trees; server runtime starts in <release>/server
    # where manualKnowledge.findWikiDir() loads <cwd>/wiki.
    return 'server/' + name if wiki_source(name) else name

def archive_files(files, destination):
    """Stable metadata; only explicit regular-file bytes can enter the bundle."""
    directories = set()
    for name in files:
        p = Path(name)
        if p.is_absolute() or '..' in p.parts:
            raise ValueError('Unsafe package path.')
        directories.update(str(parent) for parent in p.parents if str(parent) != '.')
    with destination.open('wb') as raw, gzip.GzipFile(fileobj=raw, mode='wb', filename='', mtime=0, compresslevel=9) as zipped, tarfile.open(fileobj=zipped, mode='w|') as tar:
        for name in sorted(directories | set(files)):
            item = tarfile.TarInfo(name)
            item.uid = item.gid = item.mtime = 0
            if name in directories:
                item.type, item.mode = tarfile.DIRTYPE, 0o755
                tar.addfile(item)
            else:
                item.mode, item.size = 0o644, len(files[name])
                tar.addfile(item, io.BytesIO(files[name]))

def validate_bundle(bundle):
    """Preflight archive limits locally to match the receiver before upload."""
    if Path(bundle).stat().st_size > BUNDLE_LIMIT:
        raise ValueError('Runtime bundle exceeds receiver limit.')
    total = 0
    count = 0
    with tarfile.open(bundle, 'r:gz') as archive:
        for member in archive.getmembers():
            if not (member.isdir() or member.isfile()):
                raise ValueError('Runtime bundle contains an unsupported entry.')
            if member.size < 0:
                raise ValueError('Runtime bundle contains an invalid entry size.')
            total += member.size
            count += 1
            if total > EXPANDED_LIMIT:
                raise ValueError('Runtime bundle exceeds expanded size limit.')
            if count >= MAX_ENTRIES:
                raise ValueError('Runtime bundle exceeds entry count limit.')

def read_git_blobs(object_ids):
    """Read raw bytes for git blob object IDs via a single cat-file --batch call."""
    unique_ids = sorted(set(object_ids))
    if not unique_ids:
        return {}
    payload = ('\n'.join(unique_ids) + '\n').encode('ascii')
    result = subprocess.run(
        ['git', 'cat-file', '--batch'],
        input=payload,
        cwd=ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
    )
    data = result.stdout
    pos = 0
    blobs = {}
    for oid in unique_ids:
        header_end = data.find(b'\n', pos)
        if header_end < 0:
            raise ValueError('Truncated git cat-file header.')
        header = data[pos:header_end].decode('ascii').split()
        if len(header) != 3 or header[0] != oid or header[1] != 'blob':
            raise ValueError('Unexpected git cat-file response for ' + oid)
        size = int(header[2])
        start = header_end + 1
        end = start + size
        if end >= len(data) or data[end:end + 1] != b'\n':
            raise ValueError('Truncated git cat-file payload for ' + oid)
        blobs[oid] = data[start:end]
        pos = end + 1
    if pos != len(data):
        raise ValueError('Trailing data in git cat-file output.')
    return blobs

def combined_font_digest(entries):
    return hashlib.sha256(''.join(f'{name}\0{digest}\n' for name, digest in entries).encode()).hexdigest()

def supports_shared_asset_warmup(base_commit):
    """Only reuse assets from a live commit whose release script defines and invokes Stage 1."""
    result = subprocess.run(
        ['git', 'show', base_commit + ':scripts/deploy/bambook-dev-release.sh'],
        cwd=ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        return False
    required_patterns = (
        r'^def warm_manual_assets\(',
        r'^def warm_fonts\(',
        r'^(?!\s*#)(?!\s*def\b).*warm_manual_assets\(release,\s*root\)',
        r'^(?!\s*#)(?!\s*def\b).*warm_fonts\(release,\s*root\)',
    )
    return all(re.search(pattern, result.stdout, re.MULTILINE) for pattern in required_patterns)

def fetch_live_manual_commit(revision):
    """Return a validated local 40-hex commit whose Stage 1 warm-up is live, or None."""
    url = PUBLIC + '/manual/manual-version.json?release=' + revision
    try:
        request = urllib.request.Request(url, headers=PUBLIC_HEADERS)
        with urllib.request.urlopen(request, timeout=5) as response:
            value = json.load(response)
    except (OSError, ValueError, http.client.HTTPException) as error:
        print(f'Shared asset baseline unavailable ({error}); packing full assets.', flush=True)
        return None
    if not isinstance(value, dict):
        print('Shared asset baseline manifest is invalid; packing full assets.', flush=True)
        return None
    build = value.get('build')
    if not isinstance(build, dict):
        print('Shared asset baseline missing build metadata; packing full assets.', flush=True)
        return None
    commit = build.get('commit')
    if not isinstance(commit, str) or not COMMIT_SHA_RE.fullmatch(commit):
        print('Shared asset baseline commit is invalid; packing full assets.', flush=True)
        return None
    local_changes = build.get('localChanges')
    if type(local_changes) is not int or local_changes != 0:
        print('Live manual build has invalid or non-zero localChanges; packing full assets.', flush=True)
        return None
    exists = subprocess.run(
        ['git', 'cat-file', '-e', commit + '^{commit}'],
        cwd=ROOT,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    if exists.returncode != 0:
        print(f'Shared asset baseline commit {commit[:12]} is missing locally; packing full assets.', flush=True)
        return None
    if not supports_shared_asset_warmup(commit):
        print(f'Shared asset baseline commit {commit[:12]} lacks Stage 1 warm-up; packing full assets.', flush=True)
        return None
    return commit

def referenced_manual_entries(base_commit):
    """Return [(path, oid)] only for images referenced by wiki/lessons/*.json -> capture.json."""
    lesson_entries = {}
    lessons_raw = subprocess.check_output(
        ['git', 'ls-tree', '-z', base_commit, '--', LESSONS_GIT_PREFIX + '/'],
        cwd=ROOT,
    ).decode()
    for line in lessons_raw.split('\0'):
        if not line:
            continue
        meta, name = line.split('\t', 1)
        parts = meta.split()
        if (
            len(parts) == 3
            and parts[0] == '100644'
            and parts[1] == 'blob'
            and os.path.dirname(name) == LESSONS_GIT_PREFIX
            and name.endswith('.json')
        ):
            lesson_entries[name] = parts[2]
    if not lesson_entries:
        print(f'Shared asset baseline {base_commit[:12]} has no wiki/lessons/*.json; skipping manual deduplication.', flush=True)
        return []

    asset_blobs = {}
    manual_raw = subprocess.check_output(
        ['git', 'ls-tree', '-rz', base_commit, '--', MANUAL_GIT_PREFIX],
        cwd=ROOT,
    ).decode()
    for line in manual_raw.split('\0'):
        if not line:
            continue
        meta, name = line.split('\t', 1)
        parts = meta.split()
        if len(parts) == 3 and parts[0] == '100644' and parts[1] == 'blob':
            asset_blobs[name] = parts[2]

    lesson_blobs = read_git_blobs(lesson_entries.values())
    capture_oids = {}
    for lesson_path in sorted(lesson_entries):
        try:
            lesson_data = json.loads(lesson_blobs[lesson_entries[lesson_path]].decode('utf-8'))
        except (UnicodeDecodeError, ValueError):
            print(f'Shared asset baseline has unreadable lesson {lesson_path}; skipping manual deduplication.', flush=True)
            return []
        if not isinstance(lesson_data, dict):
            print(f'Shared asset baseline has invalid lesson shape {lesson_path}; skipping manual deduplication.', flush=True)
            return []
        capture_id = lesson_data.get('capture')
        if not isinstance(capture_id, str) or not CAPTURE_ID_RE.fullmatch(capture_id):
            print(f'Shared asset baseline has invalid capture id in {lesson_path}; skipping manual deduplication.', flush=True)
            return []
        capture_path = f'{MANUAL_GIT_PREFIX}/{capture_id}/capture.json'
        cap_oid = asset_blobs.get(capture_path)
        if cap_oid is None:
            print(f'Shared asset baseline missing {capture_path}; skipping manual deduplication.', flush=True)
            return []
        capture_oids[capture_id] = (capture_path, cap_oid)

    capture_blobs = read_git_blobs([oid for _, oid in capture_oids.values()])
    referenced = {}
    for capture_id in sorted(capture_oids):
        capture_path, cap_oid = capture_oids[capture_id]
        try:
            capture_data = json.loads(capture_blobs[cap_oid].decode('utf-8'))
        except (UnicodeDecodeError, ValueError):
            print(f'Shared asset baseline has unreadable {capture_path}; skipping manual deduplication.', flush=True)
            return []
        if not isinstance(capture_data, dict):
            print(f'Shared asset baseline has invalid capture shape {capture_path}; skipping manual deduplication.', flush=True)
            return []
        frames = capture_data.get('frames')
        if not isinstance(frames, list):
            print(f'Shared asset baseline has invalid frames in {capture_path}; skipping manual deduplication.', flush=True)
            return []
        candidates = [frame.get('image') if isinstance(frame, dict) else None for frame in frames]
        candidates.append(capture_data.get('result'))
        for image_name in candidates:
            if not isinstance(image_name, str) or not LESSON_IMAGE_NAME_RE.fullmatch(image_name) or '..' in image_name:
                print(f'Shared asset baseline has invalid image reference in {capture_path}; skipping manual deduplication.', flush=True)
                return []
            image_path = f'{MANUAL_GIT_PREFIX}/{capture_id}/{image_name}'
            img_oid = asset_blobs.get(image_path)
            if img_oid is None:
                print(f'Shared asset baseline missing referenced image {image_path}; skipping manual deduplication.', flush=True)
                return []
            referenced[image_path] = img_oid
    return sorted(referenced.items())

def shared_asset_baseline(base_commit):
    """Compute Stage 1 shared manual blob keys and font manifest from base_commit."""
    manual_entries = referenced_manual_entries(base_commit)

    font_entries = {}
    fonts_raw = subprocess.check_output(
        ['git', 'ls-tree', '-rz', base_commit, '--', FONTS_GIT_PREFIX],
        cwd=ROOT,
    ).decode()
    for line in fonts_raw.split('\0'):
        if not line:
            continue
        meta, name = line.split('\t', 1)
        parts = meta.split()
        basename = os.path.basename(name)
        if len(parts) == 3 and parts[0] == '100644' and parts[1] == 'blob' and basename in FONT_FILES:
            if name == FONTS_GIT_PREFIX + '/' + basename:
                font_entries[basename] = parts[2]

    blobs = read_git_blobs([oid for _, oid in manual_entries] + list(font_entries.values()))
    known_manual_blobs = set()
    for name, oid in manual_entries:
        blob_bytes = blobs[oid]
        if not blob_bytes:
            continue
        ext = os.path.splitext(name)[1].lower()
        key = hashlib.sha256(blob_bytes).hexdigest() + ext
        if MANUAL_BLOB_RE.fullmatch(key):
            known_manual_blobs.add(key)

    known_font_files = {}
    ordered_fonts = []
    for name in FONT_FILES:
        oid = font_entries.get(name)
        if oid is None:
            continue
        font_digest = hashlib.sha256(blobs[oid]).hexdigest()
        known_font_files[name] = font_digest
        ordered_fonts.append((name, font_digest))
    known_font_combined = combined_font_digest(ordered_fonts) if ordered_fonts else None
    return known_manual_blobs, known_font_combined, known_font_files

def apply_shared_assets(files, base_commit):
    """Replace Stage-1-verified assets in files with web/.shared-assets.json references."""
    if SHARED_ASSETS_MANIFEST in files:
        raise ValueError('Bundle already contains ' + SHARED_ASSETS_MANIFEST)
    known_manual_blobs, base_fonts_combined, base_fonts_files = shared_asset_baseline(base_commit)

    manual_manifest = {}
    for rel_path in sorted(list(files)):
        if not rel_path.startswith(MANUAL_LESSONS_PREFIX):
            continue
        if '\0' in rel_path or '\\' in rel_path:
            continue
        parts = rel_path.split('/')
        if len(parts) <= 4 or any(part in ('', '.', '..') for part in parts):
            continue
        ext = os.path.splitext(rel_path)[1].lower()
        blob_key = hashlib.sha256(files[rel_path]).hexdigest() + ext
        if blob_key in known_manual_blobs:
            manual_manifest[rel_path] = blob_key
            del files[rel_path]

    fonts_manifest = None
    current_fonts = []
    current_font_files = {}
    for name in FONT_FILES:
        rel_path = FONTS_PREFIX + name
        if rel_path not in files:
            continue
        font_digest = hashlib.sha256(files[rel_path]).hexdigest()
        current_fonts.append((name, font_digest))
        current_font_files[name] = font_digest
    if (
        base_fonts_combined
        and len(current_fonts) == len(FONT_FILES)
        and current_font_files == base_fonts_files
        and combined_font_digest(current_fonts) == base_fonts_combined
    ):
        for name in FONT_FILES:
            del files[FONTS_PREFIX + name]
        fonts_manifest = {'combined': base_fonts_combined, 'files': current_font_files}

    if manual_manifest or fonts_manifest:
        payload = {
            'schemaVersion': 1,
            'baseCommit': base_commit,
            'manualAssets': manual_manifest,
            'fonts': fonts_manifest,
        }
        files[SHARED_ASSETS_MANIFEST] = (
            json.dumps(payload, sort_keys=True, separators=(',', ':')) + '\n'
        ).encode('utf-8')
    return manual_manifest, fonts_manifest

def package(revision, tree, full_assets=False):
    directory = PRIVATE / 'releases' / revision
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    bundle, manifest = directory / 'bundle.tar.gz', directory / 'bundle.json'
    shared_base = None
    if full_assets:
        print('Full-assets mode requested; skipping shared asset reuse.', flush=True)
    else:
        shared_base = fetch_live_manual_commit(revision)
    if bundle.is_file() and manifest.is_file():
        saved = json.loads(manifest.read_text())
        if saved.get('tree') != tree or saved.get('sha256') != digest(bundle):
            raise ValueError('Saved bundle failed integrity verification.')
        if saved.get('sharedAssetsBase') == shared_base:
            validate_bundle(bundle)
            return bundle
        print('Shared asset baseline changed; rebuilding bundle.', flush=True)
    print('Building the committed same-origin frontend locally.', flush=True)
    env = {**os.environ, 'BAMBOOK_WEB_SUBDOMAIN': '1', 'VITE_API_BASE_URL': '/api'}
    with (directory / 'build.log').open('w') as log:
        subprocess.run(['npm', 'run', 'build'], cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT, check=True)
    if git('rev-parse', 'HEAD') != revision or git('status', '--porcelain', '--untracked-files=normal'):
        raise ValueError('Source changed during packaging.')
    files = {}
    for line in subprocess.check_output(['git', 'ls-tree', '-rz', 'HEAD'], cwd=ROOT).decode().split('\0'):
        if not line:
            continue
        meta, name = line.split('\t', 1)
        if runtime_source(name):
            if meta.split()[0] != '100644' and meta.split()[0] != '100755':
                raise ValueError('Runtime source contains a non-regular file.')
            files[bundle_path(name)] = subprocess.check_output(['git', 'show', revision + ':' + name], cwd=ROOT)
    web = ROOT / 'dist'
    for path in sorted(web.rglob('*')):
        relative = path.relative_to(web)
        if path.is_symlink():
            raise ValueError('Frontend output contains a symbolic link.')
        if not path.is_file() or relative.parts[0] in ('data', 'geo', 'glyphs') or path.suffix == '.geojson' or relative.name.startswith('earth_'):
            continue
        files['web/' + relative.as_posix()] = path.read_bytes()
    version = json.loads(files['web/mist-version.json'])
    if not revision.startswith(version['commit']) or version['localChanges'] != 0:
        raise ValueError('Frontend version does not match the committed source.')
    required = {
        '.nvmrc',
        'server/package.json',
        'server/package-lock.json',
        'server/src/index.ts',
        'server/src/mist/standalone.ts',
        'scripts/deploy/bambook-dev-release.sh',
        'web/index.html',
        'web/boot-theme.js',
        'web/voiceCapture.worklet.js',
        'web/manual/index.html',
        'web/manual/manual-version.json',
        'web/manual/manual-theme.js',
        'web/manual/manual-runtime.js',
    }
    if not required.issubset(files):
        raise ValueError('Incomplete runtime bundle.')
    build_log = directory / 'build.log'
    with build_log.open('a') as log:
        secret_check = subprocess.run(
            ['node', 'scripts/check-bundle-secret-leak.mjs', '--quiet', '--dir', 'dist'],
            cwd=ROOT,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            check=False,
        )
    if secret_check.returncode != 0:
        raise ValueError('Bundle secret leak check failed; see ' + str(build_log))
    if shared_base:
        manual_manifest, fonts_manifest = apply_shared_assets(files, shared_base)
        if manual_manifest or fonts_manifest:
            font_count = len(fonts_manifest['files']) if fonts_manifest else 0
            print(
                f'Reusing shared assets from {shared_base[:12]}: '
                f'manual={len(manual_manifest)} fonts={font_count}.',
                flush=True,
            )
    fd, temp_name = tempfile.mkstemp(dir=directory, prefix='bundle.', suffix='.tar.gz.tmp')
    os.close(fd)
    temp_bundle = Path(temp_name)
    try:
        archive_files(files, temp_bundle)
        validate_bundle(temp_bundle)
        os.replace(temp_bundle, bundle)
    except BaseException:
        temp_bundle.unlink(missing_ok=True)
        raise
    save_json(
        manifest,
        {
            'revision': revision,
            'tree': tree,
            'sha256': digest(bundle),
            'bytes': bundle.stat().st_size,
            'sharedAssetsBase': shared_base,
        },
    )
    return bundle

def public_version(revision):
    for attempt in range(12):
        try:
            request = urllib.request.Request(PUBLIC + '/mist-version.json?release=' + revision, headers=PUBLIC_HEADERS)
            with urllib.request.urlopen(request, timeout=10) as response:
                value = json.load(response)
            commit = value.get('commit', '')
            if isinstance(commit, str) and re.fullmatch(r'[0-9a-f]{7,40}', commit) and revision.startswith(commit) and value.get('localChanges') == 0:
                return value
        except (OSError, ValueError, http.client.HTTPException):
            pass
        if attempt < 11:
            time.sleep(2)
    raise ValueError('Public frontend version has not confirmed the requested release.')

def public_manual_version(revision):
    for attempt in range(12):
        try:
            request = urllib.request.Request(PUBLIC + '/manual/manual-version.json?release=' + revision, headers=PUBLIC_HEADERS)
            with urllib.request.urlopen(request, timeout=10) as response:
                value = json.load(response)
            if not isinstance(value, dict) or value.get('siteKind') != 'bambook-employee-manual':
                raise ValueError('Invalid manual version payload.')
            build = value.get('build')
            commit = build.get('commit', '') if isinstance(build, dict) else ''
            if isinstance(commit, str) and re.fullmatch(r'[0-9a-f]{7,40}', commit) and revision.startswith(commit) and build.get('localChanges') == 0:
                return value
        except (OSError, ValueError, http.client.HTTPException):
            pass
        if attempt < 11:
            time.sleep(2)
    raise ValueError('Public employee manual version has not confirmed the requested release.')

def already_live(revision):
    """Do not reinstall a running release after an uncertain SSH response."""
    try:
        request = urllib.request.Request(PUBLIC + '/mist-version.json?release=' + revision, headers=PUBLIC_HEADERS)
        with urllib.request.urlopen(request, timeout=5) as response:
            version = json.load(response)
        commit = version.get('commit', '')
        if not isinstance(commit, str) or not re.fullmatch(r'[0-9a-f]{7,40}', commit) or not revision.startswith(commit) or version.get('localChanges') != 0:
            return False
        with urllib.request.urlopen(urllib.request.Request(PUBLIC + '/api/health', headers=PUBLIC_HEADERS), timeout=5) as response:
            health = json.load(response)
        return health.get('status') == 'ok' and health.get('database') == 'ok' and health.get('mode') != 'local'
    except (OSError, ValueError, http.client.HTTPException):
        return False

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('check', 'verify', 'deploy'))
    parser.add_argument('--config', type=Path, default=PRIVATE / 'config.json')
    # 小改动快速发布：跳过本机完整验证；服务器健康检查、失败回滚与公开版本核对照常执行。
    parser.add_argument('--quick', action='store_true')
    # 强制全量打包，不从线上 Stage 1 共享库复用静态资产。
    parser.add_argument('--full-assets', action='store_true')
    args = parser.parse_args()
    revision, tree, node = clean_revision()
    if args.action == 'verify':
        verify(tree, node, force=True)
        print('Local verification passed.')
        return
    config = load_config(args.config)
    subprocess.run(ssh_command(config, 'check'), check=True, timeout=30)
    if args.action == 'check':
        return
    if already_live(revision):
        print('Requested revision is already live; public frontend and API health confirmed.')
        return
    if args.quick:
        print('Quick delivery: skipping full local verification.', flush=True)
    else:
        verify(tree, node)
    bundle = package(revision, tree, full_assets=args.full_assets)
    validate_bundle(bundle)
    log_path = bundle.parent / 'delivery.log'
    with log_path.open('a') as log:
        print('Uploading runtime bundle directly to the development server.', flush=True)
        with bundle.open('rb') as data:
            subprocess.run(ssh_command(config, 'receive ' + revision), stdin=data, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=600)
        print('Activating release; server health checks and rollback remain enabled.', flush=True)
        subprocess.run(ssh_command(config, 'activate ' + revision), stdout=log, stderr=subprocess.STDOUT, check=True, timeout=2400)
    version = public_version(revision)
    manual_version = public_manual_version(revision)
    receipt = {
        'revision': revision,
        'tree': tree,
        'bundleSha256': digest(bundle),
        'publicVersion': version,
        'publicManualVersion': manual_version.get('build'),
        'deployedAt': datetime.now(timezone.utc).isoformat(),
    }
    save_json(bundle.parent / 'receipt.json', receipt)
    print('Development release and public frontend version verified: ' + revision[:12])

if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, http.client.HTTPException, subprocess.SubprocessError) as error:
        print('Direct development delivery stopped: ' + str(error), file=sys.stderr)
        sys.exit(1)
