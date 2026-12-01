# Working on it

## The shape of the code

| Where | What |
|---|---|
| `index.html`, `sw.js`, `manifest.webmanifest` | The page, the service worker (offline shell, push), the install manifest |
| `js/chat/NN-*.js` | The messenger, in **ordered** ES modules that publish their top-level names on `window` and so behave as one scope: messages, groups, calls, files, stickers, devices ([js/chat/README.md](../js/chat/README.md)). |
| `js/messenger.js` | The shell: the tab bar, the head of the lists, the menus, the microphone-or-send button. Loaded **last**. |
| `js/app.js`, `js/vault-profiles.js`, `js/crypto-core.js` | The vault, the lock, settings, languages |
| `js/local-link.js`, `js/local-mesh.js`, `js/local-room.js` | Chat and calls on the same Wi-Fi with no server |
| `css/styles.css` | The old frame's stylesheet, 28,000 lines; read-only in practice |
| `css/ui/*.css` → `css/chat-ui.css` | The interface ([docs/DESIGN.md](DESIGN.md)) |
| `js/crypto/` | The protocol modules (ES modules, unit-tested in `tests/unit/`): identity, binding, ratchet, key transparency, Sender Keys, SFrame |
| `scripts/server/NN-*.js`, `scripts/server-main.js`, `scripts/lib/` | The relay and the monitor: ordered parts joined and run as one module (`node scripts/server.js` starts it) |
| `scripts/sfu.js` | The media forwarder of larger group calls |
| `src-tauri/` | The native shells ([README.md](../README.md#native-apps)) |
| `config/`, `docker/`, `standalone-relay/` | nginx, the compose stacks, the stand-alone relay |
| `tests/e2e/` | Playwright suites that drive real browsers against a real relay |
| `tools/` | Guards (`check-*.cjs`), the CSS build, the ML-KEM bundle, the panel |

## Running it

```bash
npm install
PORT=8123 npm run dev            # the static app on http://localhost:8123
MONITOR_PASSWORD='at-least-twelve-characters' npm run relay
```

The page talks to the relay at its own origin in production (nginx proxies
`/chat-signal` and the rest). Locally the relay listens on its own ports
(`11220`, `11221`) and the harness points the page at it.

## Checking it

```bash
npm run test:all     # the guards and the core suites
```

That runs `check:versions`, `check:ui`, `check:assets`, `check:collisions`,
`check:mlkem`, and the suites for the chat, the shell, the composer, the key
exchange, the prekeys, the downgrade, the oracle, the hold policy and the
confirmation before an emergency erase. The full gate runs every suite on a stack
of its own ([docs/REGRESSION.md](REGRESSION.md)):

```bash
node tests/regression.mjs --static           # the guards and unit tests only
node tests/regression.mjs --workers 3        # everything
```

A single suite is run on its own:

```bash
node tests/e2e/<name>.mjs
```

Three kinds, by what they need:

1. **Bring up their own relay** (those that import `_two-stacks.mjs`,
   `_three-stacks.mjs` or `_relay-fleet.mjs`): nothing to start. `messenger`,
   `chatonly`, `hybrid`, `holdhybrid`, `delivery`, `siblingsync`, `sealedsender`
   and many of the newer ones.
2. **Want the page and the relay on one origin** (older ones: `groups`,
   `grouplife`, `groupparity`): run them through the stack that serves both:
   `E2E_PORT=8261 node tests/e2e/_local-stack.mjs groups grouplife groupparity`.
   Run with a separate static server and relay they all fail at the first thing
   that needs the network; that is the setup, not a regression.
3. **Want a private relay with its data in a directory** (`forwardsecrecy`,
   `offline`): start `scripts/server.js` with `CHAT_DATA_DIR`,
   `CHAT_OFFLINE_STORE_PATH` and `MONITOR_PASSWORD` set, a static server for the
   tree, and give the suite `PKG_URL`, `PKG_RELAY`, `RELAY_URL` and the same two
   paths.

Do not edit a served file while a suite runs; the suites load the working tree.

A failing suite is the evidence: the security suites each play the attacker and
failed before the fix they cover. Write the failing test first.

## The stylesheet

```bash
node tools/build-ui-css.cjs           # css/ui/*.css  →  css/chat-ui.css
node tools/build-ui-css.cjs --check   # CI: is the built file current?
```

## Versions

One number, in many places. `node tools/bump-version.cjs <version> <chat-vN>`
moves it (the web app, the relay packages, the lockfiles, the native project
files, `README.md`, `HANDOFF.md`, `INSTALL-LINUX-SERVER.md`) and
`npm run check:versions` checks that they agree. The build tag (`chat-vN`) goes up
with every release so that browsers and the service worker fetch the new files. A
release is a commit of the change and then a commit that only moves the version,
a signed tag and provenance (`npm run release:verify -- <version>`).

## Looking at the interface

`tests/e2e/_shots-chat.mjs` and `_inspect.mjs` ([docs/DESIGN.md](DESIGN.md)).

## Deploying

[INSTALL-LINUX-SERVER.md](../INSTALL-LINUX-SERVER.md): `bash scripts/deploy.sh`,
then `bash scripts/deploy.sh --check`. The exit code of a deploy is not a
verdict: read the check.
