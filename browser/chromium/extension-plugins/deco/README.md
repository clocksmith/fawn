# Deco in the Fawn extension

Adds **Gemini** and **Dinner and a show** switches to Fawn's own menu. Turn Gemini on and Gemini can use Deco
Mesh and read GitHub through this Mac. There is no second extension, public
address, account link or code. **Checked on 2026-12-22 with the real Gemini page,
signed out: it asked who was connected, got the answer and explained it.** Changes
and approvals were checked only on a stand-in page.

```bash
node scripts/build-fawn-call.mjs          # from browser/chromium: the normal extension
node extension-plugins/deco/install.mjs   # adds Deco to that build, in place
```

Press Reload on Fawn in `chrome://extensions` afterwards. Run the second line after
every build, since a build removes it. **A build for other people must not have it**:
it adds a permission, and it is only of use on a Mac with Deco.

## Dinner and a show

Turn on **Dinner and a show** and a page of this extension opens. Talk, and films or places to eat appear. That page is the
microphone and the speaker: Chrome asks the first time, and closing the tab stops the listening.
**Off** stops everything. The words people say go to Claude, which can use every tool below.

The conversation runs from `hatch/fawn`, which must be beside this checkout. `movies.mjs` only
starts and stops it, and the installer copies its page in.

## An agent for a room

`agent.mjs` answers something said out loud, using the same tools, through Claude
Code on this Mac. It answers for Dinner and a show. **Nothing asks before
a change:** the owner chose full access, so anyone the microphone hears has it. The
words, and whatever the tools return, go to Claude.

```bash
node extension-plugins/deco/agent.mjs "who is working on this Mac right now?"
```

`FAWN_AGENT` picks the model (default `sonnet`). How to call it is at the top of the file.

## What happens

1. The switch opens Gemini if needed and sends one message that lists the tools and
   a key made for that page. A small card shows while it is on.
2. Gemini writes a request as a text block. The extension passes it to `helper.mjs`,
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
page or switching it off ends it. After 20 calls in a row it waits for you.

Calls are logged in `~/.local/share/deco/chrome-link/calls.jsonl`.

`FAWN=<built extension folder>` also tests it beside the real call controls.

```bash
BROWSER=<Chromium that loads unpacked extensions> node --test deco.test.mjs
```
