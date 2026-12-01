/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text.
 */

/* The release scripts, each run for real in a throw-away repository with
 * stand-ins for the builders: what a release hands out carries nothing private,
 * the two Android packages both arrive, a container, Mac or Android build leaves
 * the tree as it found it, a download that failed is asked for once more, a new
 * version number reaches the Android project, and a provenance written again is
 * signed again.
 *   node --test tests/unit/
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const VERSION = '9.9.9';
/* Not a real one: what tools/private-strings.txt would hold. */
const SECRET = 'secret-host.invalid';
const PUBLIC = 'your-server.example';
const have = (tool) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0;
const skip = ['bash', 'git', 'zip', 'unzip', 'tar', 'shasum', 'ssh-keygen'].filter((tool) => !have(tool));
const options = skip.length ? { skip: `needs ${skip.join(', ')}` } : {};

const write = (dir, file, text, mode) => {
  const full = path.join(dir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
  if (mode) fs.chmodSync(full, mode);
  return full;
};
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
const there = (dir, file) => fs.existsSync(path.join(dir, file));
const zipOf = (target, files) => {
  const from = fs.mkdtempSync(path.join(os.tmpdir(), 'poorija-zip-'));
  for (const [name, text] of Object.entries(files)) write(from, name, text);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.rmSync(target, { force: true });
  execFileSync('zip', ['-qr', target, '.'], { cwd: from });
  fs.rmSync(from, { recursive: true, force: true });
  return target;
};

function repository(t, tracked = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poorija-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const copy = ['scripts/export-artifacts.sh', 'scripts/build-github-folder.sh', 'scripts/github-release-files.sh',
    'scripts/github-release-notes.mjs', 'scripts/check-private-strings.sh', 'scripts/build-android.sh', 'scripts/mobile-env.sh',
    'scripts/build-native-docker.sh', 'scripts/build-windows-docker.sh', 'scripts/keep-tree.sh', 'tools/release-provenance.mjs',
    'scripts/build-macos.sh', 'tools/bump-version.cjs'];
  for (const file of copy) if (fs.existsSync(path.join(ROOT, file))) write(dir, file, fs.readFileSync(path.join(ROOT, file)), 0o755);
  write(dir, 'package.json', JSON.stringify({ version: VERSION, buildTag: 'chat-v999' }));
  write(dir, 'package-lock.json', '{"as":"committed"}\n');
  write(dir, 'src-tauri/tauri.conf.json', JSON.stringify({ version: VERSION }));
  write(dir, 'src-tauri/gen/schemas/acl-manifests.json', 'as committed\n');
  write(dir, 'config/Dockerfile.builder-linux', 'FROM scratch\n');
  write(dir, 'config/Dockerfile.builder-windows', 'FROM scratch\n');
  write(dir, '.gitignore', 'Export/\nGitHub/\n*.provenance.txt\ntools/private-strings.txt\nsrc-tauri/target/\nsrc-tauri/gen/android/\ndist/\nbin/\n');
  for (const [file, text] of Object.entries(tracked)) write(dir, file, text);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, stdio: 'pipe' }).toString();
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'tree');
  write(dir, 'tools/private-strings.txt', `# kept off the public tree\n${SECRET}\t${PUBLIC}\n`);
  return { dir, git };
}
const run = (dir, script, args = [], env = {}) => {
  const result = spawnSync('bash', [script, ...args], { cwd: dir, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 60000 });
  return { code: result.status, text: `${result.stdout}${result.stderr}` };
};

test('the source archive is the public export, not the private tree', options, (t) => {
  const { dir } = repository(t, { 'deploy-notes.txt': `connect to ${SECRET} first\n` });
  const done = run(dir, 'scripts/export-artifacts.sh');
  assert.equal(done.code, 0, done.text);
  const archive = `Export/Source/p00rija-chat-${VERSION}-source.tar.gz`;
  assert.ok(there(dir, archive), done.text);
  const inside = execFileSync('tar', ['-xzOf', path.join(dir, archive), `p00rija-chat-${VERSION}/deploy-notes.txt`]).toString();
  assert.equal(inside, `connect to ${PUBLIC} first\n`);
  assert.match(read(dir, 'Export/Source/COMMIT.txt'), /public export/);
});

test('no source archive at all when the export cannot be made clean, and no old one stays', options, (t) => {
  const { dir } = repository(t);
  const archive = `Export/Source/p00rija-chat-${VERSION}-source.tar.gz`;
  write(dir, archive, 'left by an earlier run');
  /* A rule whose replacement still holds it: the export refuses itself. */
  write(dir, 'tools/private-strings.txt', `${SECRET}\t${SECRET}\n`);
  write(dir, 'notes.txt', SECRET);
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'add', 'notes.txt'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'notes'], { cwd: dir });
  const done = run(dir, 'scripts/export-artifacts.sh');
  assert.ok(!there(dir, archive), done.text);
  assert.match(done.text, /source archive/i);
});

test('release files are refused while anything in them is private, and the string is not printed', options, (t) => {
  const { dir } = repository(t);
  const ios = path.join(dir, `Export/iOS/P00RIJA-Chat-${VERSION}-iOS-project.zip`);
  const release = () => run(dir, 'scripts/github-release-files.sh', ['--allow-missing']);
  const refused = (what) => {
    const done = release();
    assert.notEqual(done.code, 0, `${what}: ${done.text}`);
    assert.ok(!there(dir, 'Export/GitHub'), `${what}: a folder to upload was left`);
    assert.ok(!done.text.includes(SECRET), `${what}: the string was printed`);
    assert.match(done.text, /private/i);
  };

  zipOf(ios, { 'project/readme.txt': 'nothing private' });
  const clean = release();
  assert.equal(clean.code, 0, clean.text);
  assert.ok(there(dir, 'Export/GitHub/SHA256SUMS.txt'), clean.text);

  zipOf(ios, { 'project/readme.txt': `host: ${SECRET}` });
  refused('inside the iOS zip');
  zipOf(ios, { 'project/readme.txt': 'nothing private' });

  write(dir, 'dist/tauri/js/app.js', `const host = '${SECRET}';`);
  refused('in the web payload the apps embed');
  fs.rmSync(path.join(dir, 'dist'), { recursive: true });

  const source = path.join(dir, `Export/Source/p00rija-chat-${VERSION}-source.tar.gz`);
  const from = fs.mkdtempSync(path.join(os.tmpdir(), 'poorija-src-'));
  write(from, 'a.txt', SECRET);
  fs.mkdirSync(path.dirname(source), { recursive: true });
  execFileSync('tar', ['-czf', source, '-C', from, 'a.txt']);
  fs.rmSync(from, { recursive: true, force: true });
  refused('in the source archive');
  fs.rmSync(source);

  write(dir, 'RELEASE-NOTES.md', `# P00RIJA Chat ${VERSION}\n\nmoved to ${SECRET}\n`);
  refused('in the release notes');
  fs.rmSync(path.join(dir, 'RELEASE-NOTES.md'));
  const again = release();
  assert.equal(again.code, 0, again.text);
});

test('the arm64 package and the universal one both reach Export, each as itself', options, (t) => {
  const { dir } = repository(t);
  const universal = zipOf(path.join(dir, 'bin/universal.zip'), { 'lib/arm64-v8a/a.so': 'u', 'lib/x86_64/a.so': 'u' });
  const small = zipOf(path.join(dir, 'bin/arm64.zip'), { 'lib/arm64-v8a/a.so': 's' });
  const slot = 'src-tauri/gen/android/app/build/outputs/apk/universal/release';
  const bundle = 'src-tauri/gen/android/app/build/outputs/bundle/universalRelease';
  /* As Gradle does it: whatever is asked for lands in the universal slot. */
  write(dir, 'bin/npx', `#!/bin/sh
mkdir -p ${slot} ${bundle}
case "$*" in *aarch64*) cp "${small}" ${slot}/app-universal-release.apk ;; *) cp "${universal}" ${slot}/app-universal-release.apk; echo aab > ${bundle}/app-universal-release.aab ;; esac
printf '{ "elements": [ { "versionName": "${VERSION}" } ] }' > ${slot}/output-metadata.json
`, 0o755);
  fs.mkdirSync(path.join(dir, 'src-tauri/gen/android'), { recursive: true });
  const sdk = fs.mkdtempSync(path.join(os.tmpdir(), 'poorija-sdk-'));
  t.after(() => fs.rmSync(sdk, { recursive: true, force: true }));
  const env = { PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, ANDROID_HOME: sdk, NDK_HOME: sdk };
  for (const mode of ['release', 'arm64']) {
    const built = run(dir, 'scripts/build-android.sh', mode === 'release' ? [] : [mode], env);
    assert.equal(built.code, 0, `${mode}: ${built.text}`);
  }
  const done = run(dir, 'scripts/export-artifacts.sh');
  assert.equal(done.code, 0, done.text);
  const same = (name, file) => assert.ok(there(dir, name) && fs.readFileSync(path.join(dir, name)).equals(fs.readFileSync(file)), `${name}\n${done.text}`);
  same(`Export/Android/P00RIJA-Chat-${VERSION}-universal.apk`, universal);
  same(`Export/Android/P00RIJA-Chat-${VERSION}-arm64.apk`, small);

  /* A new universal build drops the small one made before it: it is older code. */
  assert.equal(run(dir, 'scripts/build-android.sh', [], env).code, 0);
  assert.ok(!there(dir, 'src-tauri/gen/android/app/build/outputs/apk/arm64/release/app-arm64-release.apk'));
  /* And a universal package of another version is not put back after an arm64 build. */
  write(dir, `${slot}/output-metadata.json`, '{ "elements": [ { "versionName": "1.0.0" } ] }');
  assert.equal(run(dir, 'scripts/build-android.sh', ['arm64'], env).code, 0);
  assert.ok(!there(dir, `${slot}/app-universal-release.apk`));
});

for (const [name, script, args, bundle, made] of [
  ['Linux', 'scripts/build-native-docker.sh', ['true'], 'src-tauri/target/x86_64-unknown-linux-gnu/release/bundle/deb', 'x.deb'],
  ['Windows', 'scripts/build-windows-docker.sh', ['x86_64'], 'src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis', 'x.exe'],
]) test(`a ${name} container build uses the image already here when it cannot be rebuilt, and leaves the tree alone`, options, (t) => {
  const { dir, git } = repository(t);
  write(dir, 'bin/docker', `#!/bin/sh
case "$1" in
  info) exit 0 ;;
  build) echo "mirror unreachable" >&2; exit 1 ;;
  image) [ -f no-image ] && exit 1; echo "2026-01-02T03:04:05Z"; exit 0 ;;
  run) echo rewritten > package-lock.json; echo rewritten > src-tauri/gen/schemas/acl-manifests.json
       echo new > src-tauri/gen/schemas/linux-schema.json; mkdir -p ${bundle}; echo package > "${bundle}/${made}"; exit 0 ;;
esac
`, 0o755);
  const env = { PATH: `${path.join(dir, 'bin')}:${process.env.PATH}` };
  const done = run(dir, script, args, env);
  assert.equal(done.code, 0, done.text);
  assert.match(done.text, /2026-01-02/);
  assert.equal(git('status', '--porcelain').trim(), '', done.text);
  write(dir, 'bin/no-image', '');
  write(dir, 'no-image', '');
  const none = run(dir, script, args, env);
  assert.notEqual(none.code, 0, none.text);
});

test('a provenance written again is signed again', options, (t) => {
  const { dir, git } = repository(t);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'poorija-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, '.ssh'), { mode: 0o700 });
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'test', '-f', path.join(home, '.ssh', 'p00rija_release_signing')]);
  const signers = write(dir, '.github/allowed_signers', `p00rija@tutamail.com ${fs.readFileSync(path.join(home, '.ssh', 'p00rija_release_signing.pub'), 'utf8')}`);
  const json = path.join(dir, `release/provenance/${VERSION}.json`);
  const writeIt = () => execFileSync('node', ['tools/release-provenance.mjs', 'write', 'HEAD'], { cwd: dir, env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  writeIt();
  write(dir, 'more.txt', 'a later commit');
  git('add', 'more.txt');
  git('commit', '-qm', 'later');
  writeIt();
  const verdict = spawnSync('ssh-keygen', ['-Y', 'verify', '-f', signers, '-I', 'p00rija@tutamail.com', '-n', 'p00rija-release', '-s', `${json}.sig`], { input: fs.readFileSync(json) });
  assert.equal(verdict.status, 0, String(verdict.stderr));
});

test('the checksum list names nothing of the folder that is uploaded', options, (t) => {
  const { dir } = repository(t);
  write(dir, 'Export/GitHub/RELEASE-NOTES.md', 'of the release before this one');
  const done = run(dir, 'scripts/export-artifacts.sh');
  assert.equal(done.code, 0, done.text);
  const sums = read(dir, 'Export/SHA256SUMS.txt');
  assert.match(sums, /Source\/COMMIT\.txt/);
  assert.doesNotMatch(sums, /GitHub\//);
});

test('the commit note speaks of uncommitted changes only when one could be in a package', options, (t) => {
  const { dir, git } = repository(t, { 'js/app.js': 'as committed\n' });
  const note = () => {
    const done = run(dir, 'scripts/export-artifacts.sh');
    assert.equal(done.code, 0, done.text);
    return /uncommitted changes/.test(read(dir, 'Export/Source/COMMIT.txt'));
  };
  /* Somebody's own file beside the project goes into nothing. */
  write(dir, 'next_step.md', 'mine');
  assert.equal(note(), false, 'a file at the top that git does not know');
  write(dir, 'js/new.js', 'in the payload');
  assert.equal(note(), true, 'a new file in a folder the packages are made from');
  fs.rmSync(path.join(dir, 'js/new.js'));
  write(dir, 'js/app.js', 'changed\n');
  assert.equal(note(), true, 'a changed file');
  git('checkout', '--', 'js/app.js');
  assert.equal(note(), false);
});

test('an Android build leaves the tree alone, whatever is asked of it and however it ends', options, (t) => {
  const { dir, git } = repository(t);
  write(dir, 'bin/npx', `#!/bin/sh
echo rewritten > src-tauri/gen/schemas/acl-manifests.json
echo new > src-tauri/gen/schemas/android-new.json
[ -f bin/fail ] && exit 3
mkdir -p src-tauri/gen/android/app/build/outputs/apk/universal/release src-tauri/gen/android/app/build/outputs/apk/universal/debug
for kind in release debug; do echo package > src-tauri/gen/android/app/build/outputs/apk/universal/$kind/app-universal-$kind.apk; done
`, 0o755);
  fs.mkdirSync(path.join(dir, 'src-tauri/gen/android'), { recursive: true });
  const sdk = fs.mkdtempSync(path.join(os.tmpdir(), 'poorija-sdk-'));
  t.after(() => fs.rmSync(sdk, { recursive: true, force: true }));
  const env = { PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, ANDROID_HOME: sdk, NDK_HOME: sdk };
  for (const args of [[], ['arm64'], ['debug']]) {
    const done = run(dir, 'scripts/build-android.sh', args, env);
    assert.equal(done.code, 0, `${args}: ${done.text}`);
    assert.equal(git('status', '--porcelain').trim(), '', `${args}: ${done.text}`);
  }
  write(dir, 'bin/fail', '');
  for (const args of [[], ['arm64'], ['debug']]) {
    const failed = run(dir, 'scripts/build-android.sh', args, env);
    assert.notEqual(failed.code, 0, `${args}: ${failed.text}`);
    assert.equal(git('status', '--porcelain').trim(), '', `${args}: ${failed.text}`);
  }
});

test('a Mac build leaves the tree alone, whether it succeeds or not', options, (t) => {
  const { dir, git } = repository(t);
  const bundle = 'src-tauri/target/aarch64-apple-darwin/release/bundle';
  write(dir, 'bin/uname', '#!/bin/sh\necho Darwin\n', 0o755);
  write(dir, 'bin/codesign', '#!/bin/sh\nexit 0\n', 0o755);
  write(dir, 'bin/npx', `#!/bin/sh
echo rewritten > src-tauri/gen/schemas/acl-manifests.json
echo new > src-tauri/gen/schemas/macOS-schema.json
[ -f bin/fail ] && exit 3
mkdir -p "${bundle}/macos/P00RIJA Chat.app" ${bundle}/dmg
echo package > ${bundle}/dmg/x.dmg
`, 0o755);
  const env = { PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, APPLE_SIGNING_IDENTITY: '' };
  const done = run(dir, 'scripts/build-macos.sh', ['arm64'], env);
  assert.equal(done.code, 0, done.text);
  assert.equal(git('status', '--porcelain').trim(), '', done.text);
  write(dir, 'bin/fail', '');
  const failed = run(dir, 'scripts/build-macos.sh', ['arm64'], env);
  assert.equal(failed.code, 3, failed.text);
  assert.equal(git('status', '--porcelain').trim(), '', failed.text);
});

test('a Linux build whose linuxdeploy did not come whole is tried once more, and only then', options, (t) => {
  const { dir } = repository(t);
  const bundle = 'src-tauri/target/x86_64-unknown-linux-gnu/release/bundle/deb';
  /* bin/says: what the build prints when it fails. bin/failures: how many times it does. */
  write(dir, 'bin/docker', `#!/bin/sh
case "$1" in
  info|build) exit 0 ;;
  run) n=$(( $(cat bin/runs 2>/dev/null || echo 0) + 1 )); echo $n > bin/runs
       if [ $n -le $(cat bin/failures) ]; then cat bin/says >&2; exit 1; fi
       mkdir -p ${bundle}; echo package > ${bundle}/x.deb; exit 0 ;;
esac
`, 0o755);
  const env = { PATH: `${path.join(dir, 'bin')}:${process.env.PATH}` };
  const attempt = (failures, says) => {
    fs.rmSync(path.join(dir, 'bin/runs'), { force: true });
    write(dir, 'bin/failures', String(failures));
    write(dir, 'bin/says', says);
    const done = run(dir, 'scripts/build-native-docker.sh', ['true'], env);
    return { ...done, runs: Number(read(dir, 'bin/runs')) };
  };
  const flake = 'failed to bundle project `failed to run linuxdeploy`\n';
  const once = attempt(1, flake);
  assert.deepEqual([once.code, once.runs], [0, 2], once.text);
  const twice = attempt(2, flake);
  assert.deepEqual([twice.code !== 0, twice.runs], [true, 2], twice.text);
  const other = attempt(1, 'error[E0425]: cannot find value\n');
  assert.deepEqual([other.code !== 0, other.runs], [true, 1], other.text);
  assert.match(other.text, /E0425/);
});

test('a new version number reaches the generated Android project', options, (t) => {
  const { dir } = repository(t, {
    'package-lock.json': JSON.stringify({ version: VERSION, packages: { '': { version: VERSION } } }),
    'src-tauri/Cargo.lock': `[[package]]\nname = "p00rija-chat"\nversion = "${VERSION}"\n`,
  });
  const file = 'src-tauri/gen/android/app/tauri.properties';
  const bump = (...args) => execFileSync('node', ['tools/bump-version.cjs', ...args], { cwd: dir, stdio: 'pipe' });
  /* Without an Android project none is made. */
  bump('9.10.0', 'chat-v1000');
  assert.ok(!there(dir, file));
  /* Left behind at an older number than the one being left, as one was found. */
  write(dir, file, '// THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.\ntauri.android.versionName=9.9.1\ntauri.android.versionCode=9009001');
  bump('9.10.3', 'chat-v1001');
  assert.equal(read(dir, file), '// THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.\ntauri.android.versionName=9.10.3\ntauri.android.versionCode=9010003');
});
