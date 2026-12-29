#!/bin/bash
set -euo pipefail
release=${1:?release directory required}
root=/srv/bambook-dev
keep_releases=4
[[ "$release" =~ ^/srv/bambook-dev/releases/[0-9a-f]{40}$ ]]
test -f "$release/.delivery.json"
environment=/etc/bambook-dev/backend.env
# Root-owned, per-release approvals for schema/migration changes (see schema gate below).
schema_approvals=/etc/bambook-dev/schema-approvals
approval_owner=0
if [[ ! -r "$environment" ]]; then
  echo 'Bundle received. Application owner must configure /etc/bambook-dev/backend.env and the bambook-dev.service unit before activation.' >&2
  exit 2
fi
# The release pins the major Node version used by CI (.nvmrc); refuse to build with a different runtime.
expected_node=$(tr -d '[:space:]' < "$release/.nvmrc")
actual_node=$(node --version | sed -E 's/^v([0-9]+).*/\1/')
if [[ ! "$expected_node" =~ ^[0-9]+$ || "$actual_node" != "$expected_node" ]]; then
  echo "Node $expected_node required by .nvmrc; server runtime is $(node --version)." >&2
  exit 1
fi
export NODE_ENV=production
# Schema gate. Delivery never migrates the database. A release whose server/prisma tree (schema.prisma,
# migrations, lock, manual SQL) is byte-identical to the active release keeps the normal flow. Any added,
# modified or removed file, or a first activation without an active release, is refused before the build
# unless the application owner recorded a root-owned approval for exactly this release, schema fingerprint
# and active release, after applying the migration through the reviewed procedure. The approval also states
# whether automatic rollback to the previous code is allowed ("previous") or services must stop ("stop");
# applied migrations alone never prove the old code is compatible. Approved releases are then checked
# read-only: every added or modified migration must be recorded as finished in _prisma_migrations with the
# candidate's checksum, and no migration may be left unfinished. Earlier, hand-registered history is not
# re-examined, so an unchanged schema never fails on it.
schema_gate=$(cat <<'PY'
import hashlib, json, os, stat, sys

def digest(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()

def manifest(tree):
    base, entries = os.path.join(tree, 'server', 'prisma'), {}
    for folder, dirs, files in os.walk(base):
        dirs.sort()
        for name in sorted(dirs + files):
            path = os.path.join(folder, name)
            mode = os.lstat(path).st_mode
            if stat.S_ISDIR(mode):
                continue
            entries[os.path.relpath(path, tree)] = digest(path) if stat.S_ISREG(mode) else 'non-regular'
    return entries

def migrations(entries):
    out = {}
    for name, value in entries.items():
        parts = name.split('/')
        if len(parts) == 5 and parts[:3] == ['server', 'prisma', 'migrations'] and parts[4] == 'migration.sql':
            out[parts[3]] = value
    return out

def refuse(message):
    print('Schema gate: ' + message + ' Activation refused; the active release and database are unchanged.', file=sys.stderr)
    sys.exit(3)

def changes(release, active):
    candidate = manifest(release)
    baseline = manifest(active) if active else {}
    added = sorted(set(candidate) - set(baseline))
    removed = sorted(set(baseline) - set(candidate))
    modified = sorted(n for n in set(candidate) & set(baseline) if candidate[n] != baseline[n])
    return candidate, baseline, added, modified, removed

def fingerprint(entries):
    return hashlib.sha256(''.join(f'{n}\0{entries[n]}\n' for n in sorted(entries)).encode()).hexdigest()

def compare(release, active, approvals, owner):
    candidate, baseline, added, modified, removed = changes(release, active)
    if active and not (added or modified or removed):
        print('unchanged')
        return
    revision, schema = os.path.basename(release), fingerprint(candidate)
    if active:
        shown = [f'+{n}' for n in added] + [f'~{n}' for n in modified] + [f'-{n}' for n in removed]
        summary = f'schema or migration files changed ({len(added)} added, {len(modified)} modified, {len(removed)} removed: {", ".join(shown[:8])}{" ..." if len(shown) > 8 else ""}).'
    else:
        summary = 'no active release to compare the schema with.'
    path = os.path.join(approvals, revision + '.json')
    guide = f' Apply and verify the migration through the reviewed migration procedure, then record a root-owned approval {path} with release {revision}, schema {schema}, from "{os.path.basename(active) if active else ""}" and rollback "previous" or "stop".'
    try:
        folder, info = os.lstat(approvals), os.lstat(path)
    except FileNotFoundError:
        refuse(summary + guide)
    except OSError:
        refuse('approval could not be read.')
    for item in (folder, info):
        if item.st_uid != owner or item.st_mode & 0o022:
            refuse('approval is not root-owned or is writable by others.')
    if not stat.S_ISDIR(folder.st_mode) or not stat.S_ISREG(info.st_mode):
        refuse('approval path is not a regular file in a directory.')
    try:
        with open(path) as f:
            approval = json.load(f)
    except (OSError, ValueError):
        refuse('approval could not be read or is not valid JSON.')
    expected_from = os.path.basename(active) if active else ''
    if not isinstance(approval, dict) or approval.get('release') != revision or approval.get('schema') != schema or approval.get('from') != expected_from:
        refuse('approval does not match this release, its schema fingerprint and the active release. ' + summary + guide)
    rollback = approval.get('rollback')
    if rollback not in ('previous', 'stop') or (rollback == 'previous' and not active):
        refuse('approval must set rollback to "previous" (previous code verified compatible) or "stop"; first activation allows only "stop".')
    print('approved ' + rollback)

def verify_db(release, active, rows_file):
    candidate, baseline, _, _, _ = changes(release, active)
    wanted, before = migrations(candidate), migrations(baseline)
    required = {n: d for n, d in wanted.items() if before.get(n) != d}
    try:
        with open(rows_file) as f:
            rows = json.load(f)
        rows = [r for r in rows if isinstance(r, dict)]
    except (OSError, ValueError):
        refuse('migration history could not be read.')
    if any(not r.get('finished') and r.get('active') for r in rows):
        refuse('the database has an unfinished or failed migration; resolve it first.')
    applied = {(r.get('migration_name'), r.get('checksum')) for r in rows if r.get('finished') and r.get('active')}
    missing = sorted(n for n, d in required.items() if (n, d) not in applied)
    if missing:
        refuse(f'{len(missing)} migration(s) of this release are not recorded as applied with a matching checksum: {", ".join(missing[:8])}.')
    print(f'verified {len(required)}')

mode = sys.argv[1]
if mode == 'compare':
    compare(sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5]))
elif mode == 'verify-db':
    verify_db(sys.argv[2], sys.argv[3], sys.argv[4])
else:
    sys.exit(2)
PY
)
# Read-only migration history query with the candidate's generated client; errors are not echoed (no URLs).
read_migrations=$(cat <<'JS'
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
prisma.$queryRawUnsafe('SELECT migration_name, checksum, finished_at IS NOT NULL AS finished, rolled_back_at IS NULL AS active FROM "_prisma_migrations"').then((rows) => process.stdout.write(JSON.stringify(rows)), () => { process.exitCode = 3; }).finally(() => prisma.$disconnect());
JS
)
active=$(readlink -f "$root/current" || true)
active_release=""
if [[ "$active" =~ ^$root/releases/[0-9a-f]{40}$ && -d "$active" ]]; then active_release=$active; fi
schema_state=$(/usr/bin/python3 -I -c "$schema_gate" compare "$release" "$active_release" "$schema_approvals" "$approval_owner") || exit 3
# Per-step timing in the delivery log, to see where the activation budget goes.
started=$SECONDS
step() { echo "[release +$((SECONDS - started))s] $*"; }
cd "$release/server"
# Install and build before loading application secrets, so dependency install scripts never see them.
# Reuse the active release's dependencies (real copy, never shared/hard-linked) when its lockfile and Node
# runtime are identical; otherwise, or if the copy fails, do a clean install.
deps_stamp="$(node --version) $(sha256sum package-lock.json | cut -d' ' -f1)"
reused=0
if [[ -n "$active" && "$active" != "$release" && -d "$active/server/node_modules" \
      && -f "$active/server/.deps-stamp" && "$(cat "$active/server/.deps-stamp")" == "$deps_stamp" ]]; then
  step "copy node_modules from $(basename "$active")"
  rm -rf node_modules
  if cp -a "$active/server/node_modules" node_modules; then reused=1; else rm -rf node_modules; fi
fi
if [[ $reused == 0 ]]; then
  step 'npm ci'
  # CPU inference is intentional on this host. onnxruntime-node otherwise tries
  # to fetch optional CUDA/TensorRT providers during install, adding an external
  # network dependency and failing behind redirecting package feeds.
  ONNXRUNTIME_NODE_INSTALL=skip npm ci --include=dev --no-audit --no-fund
fi
printf '%s\n' "$deps_stamp" > .deps-stamp
step 'prisma generate'
npm exec -- prisma generate
# The whole-API type check runs locally before direct delivery (`verify:mist` → server `typecheck:full`).
# The small server does not repeat the ~1.9 GB / multi-minute tsc run.
step 'build done'
# The service runs with a read-only release tree; paths the API writes relative to server/ live in shared/ across releases.
for dir in logs storage data; do
  install -d -m 0750 "$root/shared/$dir"
  rm -rf "${release:?}/server/$dir"
  ln -sfn "$root/shared/$dir" "$release/server/$dir"
done
# index.ts writes generated files to <release>/output.
install -d -m 0750 "$root/shared/output"
rm -rf "${release:?}/output"
ln -sfn "$root/shared/output" "$release/output"
# Stage 2A fail-closed hydration: restore deduplicated static assets from shared/ before warm-up and switch.
# Removes web/.shared-assets.json after verification so the manifest is never exposed publicly.
hydrate_shared_assets=$(cat <<'PY'
import errno, hashlib, json, os, re, shutil, signal, stat, sys, tempfile

FONT_FILES = ('BambookDocumentSans-Regular.woff2', 'BambookDocumentSans-Bold.woff2')
MANUAL_PREFIX = 'web/manual/assets/lessons/'
MANIFEST_REL = os.path.join('web', '.shared-assets.json')
ALLOWED_KEYS = {'schemaVersion', 'baseCommit', 'manualAssets', 'fonts'}
COMMIT_RE = re.compile(r'^[0-9a-f]{40}$')
SHA256_RE = re.compile(r'^[0-9a-f]{64}$')
BLOB_RE = re.compile(r'^[0-9a-f]{64}(\.[a-z0-9]+)?$')
MAX_REL_PATH_BYTES = 1024
MAX_SEGMENT_BYTES = 255
signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))

def reject_duplicate_keys(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError(f'duplicate JSON key: {key}')
        obj[key] = value
    return obj

def reject_json_constant(token):
    raise ValueError(f'invalid JSON constant: {token}')

def fsync_dir(path):
    fd = os.open(path, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def ensure_public_dir(path, created_dirs):
    existed = os.path.lexists(path)
    if not existed:
        os.mkdir(path, 0o755)
        created_dirs.append(path)
    info = os.lstat(path)
    if not stat.S_ISDIR(info.st_mode):
        raise RuntimeError(f'shared asset path is not a directory: {path}')
    if stat.S_IMODE(info.st_mode) != 0o755:
        os.chmod(path, 0o755)
    if not existed:
        parent = os.path.dirname(path)
        if parent and os.path.isdir(parent):
            fsync_dir(parent)

def ensure_dir_without_chmod(path, created_dirs):
    existed = os.path.lexists(path)
    if not existed:
        os.mkdir(path, 0o755)
        created_dirs.append(path)
    info = os.lstat(path)
    if not stat.S_ISDIR(info.st_mode):
        raise RuntimeError(f'hydration parent path is not a directory: {path}')
    if not existed:
        parent = os.path.dirname(path)
        if parent and os.path.isdir(parent):
            fsync_dir(parent)

def ensure_file_mode(path, info):
    if stat.S_IMODE(info.st_mode) != 0o644 and info.st_uid == os.geteuid():
        os.chmod(path, 0o644)

def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()

def assert_real_dir(path, label):
    if not os.path.lexists(path):
        raise RuntimeError(f'missing {label} directory: {path}')
    info = os.lstat(path)
    if not stat.S_ISDIR(info.st_mode):
        raise RuntimeError(f'{label} path is not a directory: {path}')

def assert_existing_parents_real(release, rel_parts):
    current = release
    for part in rel_parts:
        current = os.path.join(current, part)
        if not os.path.lexists(current):
            return
        if not stat.S_ISDIR(os.lstat(current).st_mode):
            raise RuntimeError(f'hydration parent path is not a directory: {current}')

def validate_rel_manual_path(rel_path):
    if not isinstance(rel_path, str) or '\0' in rel_path or '\\' in rel_path:
        raise RuntimeError('invalid manual asset path in manifest')
    if len(rel_path.encode('utf-8')) > MAX_REL_PATH_BYTES:
        raise RuntimeError(f'manual asset path exceeds byte limit: {rel_path[:64]}')
    if not rel_path.startswith(MANUAL_PREFIX):
        raise RuntimeError(f'manual asset path outside allowed prefix: {rel_path}')
    parts = rel_path.split('/')
    if len(parts) <= 4 or any(p in ('', '.', '..') for p in parts):
        raise RuntimeError(f'unsafe manual asset path in manifest: {rel_path}')
    if any(len(p.encode('utf-8')) > MAX_SEGMENT_BYTES for p in parts):
        raise RuntimeError(f'manual asset path segment exceeds {MAX_SEGMENT_BYTES} bytes')
    return parts

def copy_atomic(src, dst, created_files):
    parent = os.path.dirname(dst)
    fd, tmp_path = tempfile.mkstemp(dir=parent, prefix='.hydrate-')
    try:
        with open(src, 'rb') as reader, os.fdopen(fd, 'wb') as writer:
            fd = -1
            shutil.copyfileobj(reader, writer, length=1 << 20)
            writer.flush()
            os.fsync(writer.fileno())
            os.fchmod(writer.fileno(), 0o644)
        os.link(tmp_path, dst)
        created_files.append(dst)
    finally:
        if fd >= 0:
            os.close(fd)
        try:
            os.unlink(tmp_path)
        except FileNotFoundError:
            pass

def link_immutable(src, dst, created_files, require_public_read):
    linked = False
    try:
        os.link(src, dst)
        created_files.append(dst)
        linked = True
    except OSError as exc:
        if exc.errno not in (errno.EXDEV, errno.EPERM):
            raise
        copy_atomic(src, dst, created_files)
    info = os.lstat(dst)
    ensure_file_mode(dst, info)
    if require_public_read:
        info = os.lstat(dst)
        if stat.S_IMODE(info.st_mode) & 0o444 != 0o444:
            if not linked:
                raise RuntimeError(f'hydrated web asset is not publicly readable: {dst}')
            os.unlink(dst)
            created_files.remove(dst)
            copy_atomic(src, dst, created_files)
            if stat.S_IMODE(os.lstat(dst).st_mode) & 0o444 != 0o444:
                raise RuntimeError(f'hydrated web asset is not publicly readable: {dst}')

def hydrate(release, root):
    assert_real_dir(release, 'release')
    assert_real_dir(os.path.join(root, 'shared'), 'shared')
    web_dir = os.path.join(release, 'web')
    manifest_path = os.path.join(release, MANIFEST_REL)
    if os.path.lexists(web_dir) and not stat.S_ISDIR(os.lstat(web_dir).st_mode):
        raise RuntimeError(f'release web path is not a directory: {web_dir}')
    if not os.path.lexists(manifest_path):
        print('skipped (full bundle)')
        return
    manifest_info = os.lstat(manifest_path)
    if not stat.S_ISREG(manifest_info.st_mode):
        raise RuntimeError('shared asset manifest is not a regular file')
    try:
        with open(manifest_path, 'r', encoding='utf-8') as f:
            manifest = json.load(f, object_pairs_hook=reject_duplicate_keys, parse_constant=reject_json_constant)
    except (OSError, ValueError) as exc:
        raise RuntimeError(f'shared asset manifest is unreadable or invalid JSON: {exc}')
    if not isinstance(manifest, dict):
        raise RuntimeError('shared asset manifest must be a JSON object')
    unknown = sorted(set(manifest.keys()) - ALLOWED_KEYS)
    if unknown:
        raise RuntimeError(f'unknown shared asset manifest keys: {", ".join(unknown)}')
    schema_version = manifest.get('schemaVersion')
    if type(schema_version) is not int or schema_version != 1:
        raise RuntimeError('unsupported shared asset manifest schemaVersion')
    base_commit = manifest.get('baseCommit')
    if not isinstance(base_commit, str) or not COMMIT_RE.fullmatch(base_commit):
        raise RuntimeError('invalid shared asset manifest baseCommit')

    manual_assets = manifest.get('manualAssets', {})
    if not isinstance(manual_assets, dict):
        raise RuntimeError('manualAssets must be an object')
    fonts = manifest.get('fonts', None)
    if fonts is not None and not isinstance(fonts, dict):
        raise RuntimeError('fonts must be an object or null')

    # Phase 1: read-only full validation before mutating $release.
    plan = []
    manual_count = 0
    if manual_assets:
        manual_parent = os.path.join(root, 'shared', 'manual-assets')
        manual_store = os.path.join(manual_parent, 'sha256')
        assert_real_dir(manual_parent, 'shared manual-assets')
        assert_real_dir(manual_store, 'shared manual-assets/sha256')
        for rel_path in sorted(manual_assets):
            blob = manual_assets[rel_path]
            parts = validate_rel_manual_path(rel_path)
            if not isinstance(blob, str) or not BLOB_RE.fullmatch(blob):
                raise RuntimeError(f'invalid manual asset blob key for {rel_path}')
            expected_digest = blob[:64]
            src = os.path.join(manual_store, blob)
            if not os.path.lexists(src):
                raise RuntimeError(f'missing shared manual asset blob: {blob}')
            if not stat.S_ISREG(os.lstat(src).st_mode):
                raise RuntimeError(f'shared manual asset blob is not a regular file: {blob}')
            actual_digest = sha256_file(src)
            if actual_digest != expected_digest:
                raise RuntimeError(f'shared manual asset checksum mismatch: {blob}')
            assert_existing_parents_real(release, parts[:-1])
            dst = os.path.join(release, *parts)
            if os.path.lexists(dst):
                raise RuntimeError(f'hydration target already exists: {rel_path}')
            plan.append((src, parts, dst, True))
        manual_count = len(manual_assets)

    font_count = 0
    if fonts is not None:
        if set(fonts.keys()) != {'combined', 'files'}:
            raise RuntimeError('fonts manifest must contain exactly combined and files')
        combined = fonts.get('combined')
        font_files = fonts.get('files')
        if not isinstance(combined, str) or not SHA256_RE.fullmatch(combined):
            raise RuntimeError('invalid fonts combined digest')
        if not isinstance(font_files, dict) or not font_files:
            raise RuntimeError('fonts.files must be a non-empty object')
        for name, expected_digest in font_files.items():
            if name not in FONT_FILES:
                raise RuntimeError(f'font file is not in allowlist: {name}')
            if not isinstance(expected_digest, str) or not SHA256_RE.fullmatch(expected_digest):
                raise RuntimeError(f'invalid digest for font file: {name}')
        present = [(name, font_files[name]) for name in FONT_FILES if name in font_files]
        rebuilt = hashlib.sha256(''.join(f'{n}\0{d}\n' for n, d in present).encode()).hexdigest()
        if rebuilt != combined:
            raise RuntimeError('fonts combined digest mismatch')
        fonts_parent = os.path.join(root, 'shared', 'fonts')
        fonts_store = os.path.join(fonts_parent, combined)
        assert_real_dir(fonts_parent, 'shared fonts')
        assert_real_dir(fonts_store, f'shared fonts/{combined}')
        for name, expected_digest in present:
            src = os.path.join(fonts_store, name)
            if not os.path.lexists(src):
                raise RuntimeError(f'missing shared font file: {combined}/{name}')
            if not stat.S_ISREG(os.lstat(src).st_mode):
                raise RuntimeError(f'shared font file is not a regular file: {combined}/{name}')
            if sha256_file(src) != expected_digest:
                raise RuntimeError(f'shared font checksum mismatch: {combined}/{name}')
            parts = ['server', 'assets', 'fonts', name]
            assert_existing_parents_real(release, parts[:-1])
            dst = os.path.join(release, *parts)
            if os.path.lexists(dst):
                raise RuntimeError(f'hydration target already exists: {"/".join(parts)}')
            plan.append((src, parts, dst, False))
        font_count = len(present)

    # Phase 2: link validated files atomically; roll back partial output on unexpected error.
    created_dirs = []
    created_files = []
    dirty_dirs = set()
    try:
        for src, parts, dst, is_public_web in plan:
            current = release
            for part in parts[:-1]:
                current = os.path.join(current, part)
                if is_public_web:
                    ensure_public_dir(current, created_dirs)
                else:
                    ensure_dir_without_chmod(current, created_dirs)
            link_immutable(src, dst, created_files, is_public_web)
            dirty_dirs.add(current)
        for directory in sorted(dirty_dirs):
            fsync_dir(directory)
    except BaseException:
        for path in reversed(created_files):
            try:
                os.unlink(path)
            except OSError:
                pass
        for path in reversed(created_dirs):
            try:
                os.rmdir(path)
            except OSError:
                pass
        raise
    # Only remove the manifest after every hydrated file and directory is durably fsync'd.
    os.unlink(manifest_path)
    fsync_dir(os.path.dirname(manifest_path))
    print(f'hydrated manual={manual_count} fonts={font_count} base={base_commit[:12]}')

try:
    hydrate(sys.argv[1], sys.argv[2])
except Exception as error:
    print('Shared asset hydration failed: ' + str(error), file=sys.stderr)
    sys.exit(1)
PY
)
step 'hydrate shared assets'
/usr/bin/python3 -I -c "$hydrate_shared_assets" "$release" "$root"
# Stage 1 additive warm-up for shared static assets (no symlinks, deletions, or pruning under $release yet).
# Directories use 0755 and files 0644 so Nginx (www-data) can serve them in a later stage.
warm_shared_assets=$(cat <<'PY'
import hashlib, os, shutil, signal, stat, sys, tempfile

FONT_FILES = ('BambookDocumentSans-Regular.woff2', 'BambookDocumentSans-Bold.woff2')
signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))

def fsync_dir(path):
    fd = os.open(path, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def ensure_public_dir(path):
    existed = os.path.lexists(path)
    if not existed:
        os.makedirs(path, mode=0o755, exist_ok=True)
    info = os.lstat(path)
    if not stat.S_ISDIR(info.st_mode):
        raise RuntimeError(f'shared asset path is not a directory: {path}')
    if stat.S_IMODE(info.st_mode) != 0o755:
        os.chmod(path, 0o755)
    if not existed:
        parent = os.path.dirname(path)
        if parent and os.path.isdir(parent):
            fsync_dir(parent)

def ensure_file_mode(path, info):
    if stat.S_IMODE(info.st_mode) != 0o644 and info.st_uid == os.geteuid():
        os.chmod(path, 0o644)

def cleanup_stale_tmp(dst_dir):
    removed = 0
    for name in os.listdir(dst_dir):
        if not name.startswith('.tmp-'):
            continue
        path = os.path.join(dst_dir, name)
        try:
            info = os.lstat(path)
        except FileNotFoundError:
            continue
        if not stat.S_ISREG(info.st_mode):
            continue
        try:
            os.unlink(path)
            removed += 1
        except FileNotFoundError:
            pass
    return removed

def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()

def place_immutable(src, dst_dir, dst_name):
    dst = os.path.join(dst_dir, dst_name)
    if os.path.lexists(dst):
        info = os.lstat(dst)
        if not stat.S_ISREG(info.st_mode):
            raise RuntimeError(f'shared asset target is not a regular file: {dst}')
        ensure_file_mode(dst, info)
        return False
    fd, tmp_path = tempfile.mkstemp(dir=dst_dir, prefix='.tmp-')
    try:
        with open(src, 'rb') as reader, os.fdopen(fd, 'wb') as writer:
            fd = -1
            shutil.copyfileobj(reader, writer, length=1 << 20)
            writer.flush()
            os.fsync(writer.fileno())
            os.fchmod(writer.fileno(), 0o644)
        try:
            # Atomic no-overwrite placement (equivalent to mv -n without TOCTOU race).
            os.link(tmp_path, dst)
        except FileExistsError:
            info = os.lstat(dst)
            if not stat.S_ISREG(info.st_mode):
                raise RuntimeError(f'shared asset target is not a regular file: {dst}')
            ensure_file_mode(dst, info)
            return False
        return True
    finally:
        if fd >= 0:
            os.close(fd)
        try:
            os.unlink(tmp_path)
        except FileNotFoundError:
            pass

def warm_manual_assets(release, root):
    src_root = os.path.join(release, 'web', 'manual', 'assets', 'lessons')
    if not os.path.isdir(src_root) or stat.S_ISLNK(os.lstat(src_root).st_mode):
        return 0, 0
    parent = os.path.join(root, 'shared', 'manual-assets')
    dst_dir = os.path.join(parent, 'sha256')
    ensure_public_dir(parent)
    ensure_public_dir(dst_dir)
    removed_tmp = cleanup_stale_tmp(dst_dir)
    seen = 0
    added = 0
    for folder, dirs, files in os.walk(src_root, followlinks=False):
        dirs.sort()
        for name in sorted(files):
            src = os.path.join(folder, name)
            info = os.lstat(src)
            if not stat.S_ISREG(info.st_mode):
                continue
            ensure_file_mode(src, info)
            digest = sha256_file(src)
            ext = os.path.splitext(name)[1].lower()
            seen += 1
            if place_immutable(src, dst_dir, digest + ext):
                added += 1
    if added or removed_tmp:
        fsync_dir(dst_dir)
    return seen, added

def warm_fonts(release, root):
    src_dir = os.path.join(release, 'server', 'assets', 'fonts')
    if not os.path.isdir(src_dir) or stat.S_ISLNK(os.lstat(src_dir).st_mode):
        return 0, 0
    present = []
    for name in FONT_FILES:
        src = os.path.join(src_dir, name)
        if not os.path.lexists(src):
            continue
        if not stat.S_ISREG(os.lstat(src).st_mode):
            continue
        present.append((name, src, sha256_file(src)))
    if not present:
        return 0, 0
    combined = hashlib.sha256(''.join(f'{n}\0{d}\n' for n, _, d in present).encode()).hexdigest()
    parent = os.path.join(root, 'shared', 'fonts')
    dst_dir = os.path.join(parent, combined)
    ensure_public_dir(parent)
    ensure_public_dir(dst_dir)
    removed_tmp = cleanup_stale_tmp(dst_dir)
    added = 0
    for name, src, _ in present:
        if place_immutable(src, dst_dir, name):
            added += 1
    if added or removed_tmp:
        fsync_dir(dst_dir)
    return len(present), added

release, root = sys.argv[1], sys.argv[2]
m_seen, m_added = warm_manual_assets(release, root)
f_seen, f_added = warm_fonts(release, root)
print(f'manual={m_seen}(+{m_added}) fonts={f_seen}(+{f_added})')
PY
)
step 'warm shared assets'
/usr/bin/python3 -I -c "$warm_shared_assets" "$release" "$root"
# Carry over only the previous active release's own content-hashed Vite bundles under web/assets/
# via hard-links (no overwrite, strictly 1 generation via .web-assets-own.json outside web/) so
# already-open browser tabs never hit 404 / "页面未能加载" on lazy route navigation across deploys.
carry_prev_web_assets=$(cat <<'PY'
import errno, json, os, re, shutil, signal, stat, sys, tempfile

HASHED_ASSET_RE = re.compile(r'^[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8}\.(?:js|css|mjs|woff2?|png|svg|webp)$')
OWN_MANIFEST = '.web-assets-own.json'
MAX_CARRY_FILES = 400
signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))

def fsync_dir(path):
    fd = os.open(path, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def is_real_dir(path):
    try:
        info = os.lstat(path)
    except OSError:
        return False
    return stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode)

def ensure_public_mode(path):
    info = os.lstat(path)
    if stat.S_IMODE(info.st_mode) != 0o755 and info.st_uid == os.geteuid():
        os.chmod(path, 0o755)

def list_hashed_regular(assets_dir):
    out = []
    if not is_real_dir(assets_dir):
        return out
    for name in sorted(os.listdir(assets_dir)):
        if not HASHED_ASSET_RE.match(name):
            continue
        full = os.path.join(assets_dir, name)
        try:
            info = os.lstat(full)
        except OSError:
            continue
        if stat.S_ISREG(info.st_mode):
            out.append(name)
    return out

def read_manifest_if_valid(release):
    manifest_path = os.path.join(release, OWN_MANIFEST)
    try:
        info = os.lstat(manifest_path)
        if not stat.S_ISREG(info.st_mode):
            return None
        with open(manifest_path, 'r', encoding='utf-8') as f:
            parsed = json.load(f)
        if isinstance(parsed, list) and all(isinstance(n, str) and HASHED_ASSET_RE.match(n) for n in parsed):
            return sorted(set(parsed))
    except (OSError, ValueError):
        return None
    return None

def write_own_manifest(release, names):
    path = os.path.join(release, OWN_MANIFEST)
    fd, tmp = tempfile.mkstemp(dir=release, prefix='.tmp-own-')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            fd = -1
            json.dump(names, f)
            f.write('\n')
            f.flush()
            os.fsync(f.fileno())
            os.fchmod(f.fileno(), 0o644)
        os.replace(tmp, path)
    finally:
        if fd >= 0:
            os.close(fd)
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass

def copy_public_asset(src, dst_dir, dst):
    fd, tmp = tempfile.mkstemp(dir=dst_dir, prefix='.tmp-carry-')
    try:
        with open(src, 'rb') as reader, os.fdopen(fd, 'wb') as writer:
            fd = -1
            shutil.copyfileobj(reader, writer, length=1 << 20)
            writer.flush()
            os.fsync(writer.fileno())
            os.fchmod(writer.fileno(), 0o644)
        try:
            os.link(tmp, dst)
            return True
        except FileExistsError:
            return False
    except OSError as exc:
        print(f'Warning: skipped unreadable previous asset {os.path.basename(src)}: {exc}', file=sys.stderr)
        return False
    finally:
        if fd >= 0:
            os.close(fd)
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass

def carry(release, prev_release):
    web_dir = os.path.join(release, 'web')
    dst_dir = os.path.join(web_dir, 'assets')
    if not is_real_dir(web_dir) or not is_real_dir(dst_dir):
        return 0
    ensure_public_mode(web_dir)
    ensure_public_mode(dst_dir)

    # Idempotency: preserve the original own-manifest across re-activations of the same release
    # so previously carried chunks are never laundered into own chunks.
    existing_own = read_manifest_if_valid(release)
    if existing_own is not None:
        own_names = [n for n in existing_own if os.path.isfile(os.path.join(dst_dir, n))]
    else:
        own_names = list_hashed_regular(dst_dir)
        if not own_names:
            return 0
        write_own_manifest(release, own_names)

    own_set = set(own_names)
    same_release = bool(prev_release and os.path.realpath(prev_release) == os.path.realpath(release))
    mutated = False
    for name in os.listdir(dst_dir):
        is_tmp = name.startswith('.tmp-carry-')
        is_stale_carried = (not same_release) and bool(HASHED_ASSET_RE.match(name)) and (name not in own_set)
        if is_tmp or is_stale_carried:
            stale_path = os.path.join(dst_dir, name)
            try:
                if stat.S_ISREG(os.lstat(stale_path).st_mode):
                    os.unlink(stale_path)
                    mutated = True
            except OSError:
                pass

    if not prev_release or same_release:
        if mutated:
            fsync_dir(dst_dir)
        return 0
    prev_web = os.path.join(prev_release, 'web')
    prev_dir = os.path.join(prev_web, 'assets')
    if not is_real_dir(prev_web) or not is_real_dir(prev_dir):
        if mutated:
            fsync_dir(dst_dir)
        return 0

    prev_own = read_manifest_if_valid(prev_release)
    candidates = prev_own if prev_own is not None else list_hashed_regular(prev_dir)
    carried = 0
    for name in candidates[:MAX_CARRY_FILES]:
        if name in own_set:
            continue
        src = os.path.join(prev_dir, name)
        dst = os.path.join(dst_dir, name)
        if os.path.lexists(dst):
            continue
        try:
            info = os.lstat(src)
        except OSError:
            continue
        if not stat.S_ISREG(info.st_mode):
            continue
        world_readable = (stat.S_IMODE(info.st_mode) & 0o444) == 0o444
        if world_readable:
            try:
                os.link(src, dst)
                carried += 1
                mutated = True
                continue
            except OSError as exc:
                if exc.errno == errno.EEXIST:
                    continue
                if exc.errno not in (errno.EXDEV, errno.EPERM, errno.EACCES):
                    raise
        if copy_public_asset(src, dst_dir, dst):
            carried += 1
            mutated = True

    if mutated:
        fsync_dir(dst_dir)
    return carried

release, prev_release = sys.argv[1], sys.argv[2]
print(f'carried_prev_chunks={carry(release, prev_release)}')
PY
)
step 'carry previous hashed web assets'
/usr/bin/python3 -I -c "$carry_prev_web_assets" "$release" "$active_release"
# Root-owned application configuration must contain shell-compatible KEY=value lines.
set -a
source "$environment"
set +a
: "${DATABASE_URL:?dedicated development database required}"
: "${JWT_SECRET:?development authentication secret required}"
: "${SYSTEM_CONFIG_ENCRYPTION_KEY:?configuration encryption key required}"
[[ "${MIST_LOCAL_WORKSPACE:-0}" != 1 ]]
[[ "${MIST_HOST:-127.0.0.1}" == 127.0.0.1 ]]
[[ "${BAMBOOK_HOST:-}" == 127.0.0.1 ]]
[[ "${PDML_SYNC_DISABLED:-}" == true ]]
if [[ "$schema_state" != unchanged ]]; then
  step 'verify migration history (read-only)'
  rows=$(mktemp "$root/.migrations.XXXXXX")
  if ! node -e "$read_migrations" > "$rows" 2>/dev/null; then
    rm -f "$rows"
    echo 'Schema gate: migration history could not be read. Activation refused; the active release and database are unchanged.' >&2
    exit 3
  fi
  if ! /usr/bin/python3 -I -c "$schema_gate" verify-db "$release" "$active_release" "$rows"; then rm -f "$rows"; exit 3; fi
  rm -f "$rows"
fi
previous_raw=$(readlink -f "$root/current" || true)
if [[ "$schema_state" != 'approved stop' && ! "$previous_raw" =~ ^$root/releases/[0-9a-f]{40}$ ]]; then
  echo 'Invalid previous release target; activation refused.' >&2
  exit 1
fi
previous=""
if [[ "$previous_raw" =~ ^$root/releases/[0-9a-f]{40}$ && -d "$previous_raw" ]]; then previous=$previous_raw; fi
# Restore target on failure. An approved schema change without a compatibility statement for the
# previous code stops the services instead of running old code on the migrated database.
restore_to=$previous
if [[ "$schema_state" == 'approved stop' ]]; then restore_to=""; fi
if [[ -n "$restore_to" && ! "$restore_to" =~ ^$root/releases/[0-9a-f]{40}$ ]]; then
  echo 'Invalid restore target; activation refused.' >&2
  exit 1
fi
# Marker lets the receiver undo the switch if this script is killed (timeout) before it finishes.
marker_tmp=$(mktemp "$root/.activation.json.XXXXXX")
if ! /usr/bin/python3 -I -c 'import json,os,sys; p,prev,rel=sys.argv[1:4]; f=open(p,"w",encoding="utf-8"); json.dump({"previous":prev,"release":rel},f); f.write("\n"); f.flush(); os.fsync(f.fileno()); f.close()' "$marker_tmp" "$restore_to" "$release"; then
  rm -f "$marker_tmp"
  exit 1
fi
chmod 0644 "$marker_tmp"
mv -f "$marker_tmp" "$root/.activation.json"
step 'switch current'
ln -sfn "$release" "$root/.current-next"
mv -Tf "$root/.current-next" "$root/current"
rollback() {
  local rb_ok=1
  if [[ -n "$restore_to" ]]; then
    ln -sfn "$restore_to" "$root/.current-rollback"
    mv -Tf "$root/.current-rollback" "$root/current"
    if ! sudo -n /usr/bin/systemctl restart bambook-dev.service || ! sudo -n /usr/bin/systemctl is-active --quiet bambook-dev.service; then
      rb_ok=0
    fi
    if ! sudo -n /usr/bin/systemctl restart bambook-dev-mist.service || ! sudo -n /usr/bin/systemctl is-active --quiet bambook-dev-mist.service; then
      rb_ok=0
    fi
  else
    rm -f "$root/current"
    sudo -n /usr/bin/systemctl stop bambook-dev.service || rb_ok=0
    sudo -n /usr/bin/systemctl stop bambook-dev-mist.service || rb_ok=0
  fi
  if [[ "$rb_ok" -eq 1 ]]; then
    rm -f "$root/.activation.json"
  else
    echo "Rollback service recovery failed; preserving $root/.activation.json for retry." >&2
    return 1
  fi
}
trap 'rollback; echo "Activation interrupted; previous release restored when available." >&2; exit 1' TERM INT
# Keep the active and previous releases plus the newest few; each release carries its own node_modules.
prune() {
  local kept=0 candidate
  while IFS= read -r candidate; do
    [[ "$candidate" =~ ^$root/releases/[0-9a-f]{40}$ ]] || continue
    if [[ "$candidate" == "$release" || "$candidate" == "$previous" ]]; then continue; fi
    kept=$((kept + 1))
    if (( kept > keep_releases - 2 )); then rm -rf -- "$candidate"; fi
  done < <(ls -1dt "$root"/releases/*/ 2>/dev/null | sed 's#/$##')
}
if ! sudo -n /usr/bin/systemctl restart bambook-dev.service || ! sudo -n /usr/bin/systemctl restart bambook-dev-mist.service; then
  rollback
  exit 1
fi
# Main API (business, admin) and Mist workspace API must both report a healthy database connection.
healthy() {
  curl --fail --silent --max-time 3 "http://127.0.0.1:$1/api/health" > "$root/.health.json" && \
    /usr/bin/python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); assert d.get("status")=="ok" and d.get("database")=="ok" and d.get("mode")!="local"' "$root/.health.json"
}
for attempt in $(seq 1 45); do
  if healthy "${PORT:-8081}" && healthy "${MIST_PORT:-8082}"; then
    trap - TERM INT
    rm -f "$root/.activation.json"
    step "activated $(basename "$release")"
    prune || echo 'Old release cleanup failed; activation is unaffected.' >&2
    exit 0
  fi
  sleep 2
done
rollback
echo 'Health verification failed; previous release restored when available.' >&2
exit 1
