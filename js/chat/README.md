# Secure Chat, in parts

The messenger: 76 ordered files, `01-constants.js` to `76-sticker-alpha.js`, and
`sfu-worklet.js` (a worklet of the group-call media path, loaded by the code that
uses it). The first parts were cut out of one `js/chat.js` of 22,096 lines by
`tools/split-chat.cjs`; later features were added as parts of their own.

## ES modules that behave as one scope

Since 2.12 each numbered part is an ES module. A module has a scope of its own,
so every part ends with a block, marked `published to globalThis`, that publishes
its top-level names on `globalThis` as live accessors:

- `get` reads the module's own binding, so a value it changes later is seen;
- `set` writes it, so `window.name = …` (or a bare assignment from another part)
  changes what the part itself calls. Assigning to a published `const` throws.

A name from another part therefore resolves through the global object, and no
part imports another. What is different from classic scripts: the code is
strict. The reasons and the conversion are in the header of `tools/esm-chat.cjs`:

    node tools/esm-chat.cjs            # report what strict mode would break
    node tools/esm-chat.cjs --write    # rewrite the parts and index.html

## Order matters

Module scripts run in document order, and the numeric prefixes *are* that order.
`index.html` and `sw.js` both list the parts; keep the three in step
(`npm run check:assets`). Two parts must not declare the same top-level name
(`npm run check:collisions`).

## Finding a feature

The file names say what each part holds. The numbers are the load order, not a
ranking: a later part may wrap a function of an earlier one.
