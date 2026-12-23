# Deco in the Fawn extension

Puts a small **Deco** button on Gemini's page. Press Connect, and Gemini can use
Deco Mesh and read GitHub through this Mac. There is no public address, account
link or code to type. **Tested on a stand-in page, not yet on Gemini itself.**

```bash
node scripts/build-fawn-call.mjs          # from browser/chromium: the normal extension
node extension-plugins/deco/install.mjs   # a separate local copy with Deco added
```

Then load `out/fawn-call-deco` once in `chrome://extensions` (Developer mode, Load
unpacked) and switch the plain Fawn extension off, so a call is not changed twice.
The normal build never contains this or asks for its permission.

## What happens

1. Connect sends Gemini one message that lists the tools and a key made for that page.
2. Gemini writes a call as a code block. The extension passes it to `helper.mjs`,
   which Chrome starts on this Mac for this extension only.
3. The result goes back as the next message, to Google like anything typed there.

| Call | What it needs |
| --- | --- |
| Reading the mesh or GitHub, private repositories included | Nothing |
| Anything that changes something | **Allow**, or **Always in this chat** |
| Approving a publish or deploy, or changing a machine's state | **Allow**, every time |

`helper.mjs` decides which is which; a tool it does not know counts as a change.
GitHub is read only. A call counts only in Gemini's own reply and with the page's
key, so text in a document, an old chat or a repository cannot make one directly.
It can still talk Gemini into making one, which is why changes ask. Reloading the
page or pressing Disconnect ends it. After 20 calls in a row it waits for you.

Calls are logged in `~/.local/share/deco/chrome-link/calls.jsonl`. `key.txt` is a
public key that fixes the extension's ID; its private half was never kept.

```bash
BROWSER=<Chromium that loads unpacked extensions> node --test deco.test.mjs
```
