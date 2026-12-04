# Handoff

For the next person, or the next AI agent, to pick this up without asking.

Package version: **2.21.11** (build chat-v53).

## What this is

An end-to-end encrypted messenger: one-to-one chat, groups, voice and video
calls (one-to-one and group), files, and chat on the same Wi-Fi with no server.
A web app that installs as an app, and a relay you run yourself. It was cut out
of P00RIJA Cryptography and is independent of it: its own repository, port
(1122), containers, settings directory (`~/.config/p00rija-chat/`) and releases.
No wire compatibility with it is kept since 2.7 (accounts here are identity v4,
which that app cannot read), and `tests/e2e/interop.mjs` is declared not runnable
in the gate.

Read, in this order: [README.md](README.md), [docs/PROTOCOL.md](docs/PROTOCOL.md),
[docs/SPEC.md](docs/SPEC.md), [docs/DESIGN.md](docs/DESIGN.md),
[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Things that cost a day each

- **The chat's parts behave as one scope.** `js/chat/NN-*.js` are ES modules
  loaded in order, and each publishes its top-level names on `window` as live
  accessors ([js/chat/README.md](js/chat/README.md)). So a name from another part
  is simply in scope, and `window.name = function …` replaces what the part itself
  calls, which is how `js/messenger.js` follows the chat's own functions;
  assigning to a published `const` throws. `js/messenger.js` is loaded after them.
- **The old stylesheet wins every ordinary argument.** Do not edit
  `css/styles.css` to change how something looks; add to `css/ui/` and rebuild
  (`node tools/build-ui-css.cjs`). The built file is one cascade layer of
  `!important` rules, which beats the old ones regardless of specificity. A
  property a script sets inline needs `!normal` in the source.
- **The old frame pinned `direction: rtl`**, so an English chat was laid out right
  to left. `css/ui/10-shell.css` undoes it. Use logical properties.
- **A hidden element must stay in the page.** The chat holds many controls by id
  (the buttons on a row, the old toolbar, the settings panes). Hide them with CSS;
  do not delete the markup until the code that wires them is gone too. The row
  menu, the head of the list and the microphone button press the originals.
- **A suite that fails in bulk at its first network step is the setup**
  ([docs/DEVELOPMENT.md](docs/DEVELOPMENT.md): three kinds of suite). Compare with
  `git stash` before calling anything a regression.
- **Never edit a served file while a suite runs**, and never run two suites on
  one port.
- **A deploy's exit code is not a verdict.** Run `bash scripts/deploy.sh --check`.
- **Compose project names.** `name: p00rija-chat` is set in the compose files and
  the scripts pass `-p p00rija-chat`. A project named after its folder (`config`)
  would be taken by compose for any other stack in a folder of that name on the
  same host and recreated under this one's settings. Keep the name fixed.

## Rules of the house

- Commits are authored and committed as `p00rija <p00rija@tutamail.com>`, with no
  trailer and no mention of a tool. A release is the change, then a commit that
  only moves the version (`release: X.Y.Z — …`).
- A security fix is a test that fails first (the attacker played in a browser),
  then the fix. The existing ones are the pattern: `downgrade`, `prekeysig`,
  `oracle`, `holdhybrid`.
- Both languages for every string that a person reads: `t('persian', 'english')`.
- A message sealed to a contact who can do better is held, not sent weaker
  (`prekeyHybridOwed`); do not add a path that seals around it.

## Where it stands

Done: the interface, the key exchange with ML-KEM-768, hybrid prekeys for offline
messages, signed prekeys, no downgrade, the hold policy, identity v4 (Ed25519 and
X25519), the Double Ratchet with its post-quantum step, key transparency, Sender
Keys for group texts, group calls through an SFU, a relay in parts with SQLite
storage, the native shells for desktop and Android (`src-tauri/`, built by
`build-native.sh`; iOS as an Xcode project to sign yourself), the monitor, the
installer, deployment on its own ports. Not done, and written down so nobody
assumes otherwise:

- Part of the code of the tools that were cut out is still in `js/app.js` and
  `js/advanced-crypto.js`, only reached from controls that are gone.
  `tools/audit-dom.removed.txt` lists the ids it still names; the DOM audit
  accepts those and fails on any new one. Cutting the code and the list down
  together is a job of its own.
- A ratchet per pair of devices: an account's devices share one with each contact.
- MLS for very large groups.
- Signing the native packages for distribution (macOS notarisation, a Windows
  certificate, a signed iOS build).
- An independent security audit.
- A first prekey from a relay that leaves out the second half is accepted until
  the contact has been seen with both ([docs/PROTOCOL.md](docs/PROTOCOL.md)).
