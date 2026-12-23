// node --test deco.test.mjs   (BROWSER=<Chromium that loads unpacked extensions> also runs it on a stand-in Gemini page)
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLink, needs, readGithub } from './helper.mjs';

test('the helper, not the page, decides what is a change', async () => {
  const calls = [];
  const link = createLink({ mesh: { tools: [{ name: 'mesh_session' }, { name: 'mesh_mail' }, { name: 'mesh_task' }, { name: 'mesh_approve' }], callTool: async (...args) => (calls.push(args), 'ok') } });
  assert.equal(await link({ op: 'call', tool: 'mesh_session', input: { op: 'peers' } }), 'ok');
  await assert.rejects(link({ op: 'call', tool: 'mesh_mail', input: { op: 'send', to: 'x', body: 'y' } }), /approval/);
  await assert.rejects(link({ op: 'call', tool: 'mesh_task', input: { op: 'ask' }, approved: 'yes' }), /approval/);
  await assert.rejects(link({ op: 'call', tool: 'constructor', input: {} }), /no tool/);
  assert.equal(calls.length, 1);
  assert.equal(await link({ op: 'call', tool: 'mesh_mail', input: { op: 'send' }, approved: true }), 'ok');
  assert.deepEqual([needs('mesh_approve', {}), needs('mesh_new_thing', { op: 'list' }), needs('mesh_mail', { op: 'inbox', mailbox: 'mbx-a' }), needs('mesh_mail', { op: 'inbox', mailbox: 'mbx-a', peek: true })], ['always', 'change', 'change', 'read']);
});

test('GitHub is read only, and only GitHub', async () => {
  const seen = [];
  const exec = async (_, args) => (seen.push(args), { stdout: '{"a":1}' });
  assert.deepEqual(await readGithub({ path: 'repos/a/b/contents/src/x.js?ref=main' }, exec), { a: 1 });
  assert.deepEqual(seen[0].slice(0, 5), ['api', '--method', 'GET', '--hostname', 'github.com']);
  for (const path of ['https://evil.test/x', '//evil.test', '--method=DELETE', 'graphql', 'repos/../graphql', 'repos/%2e%2e/graphql', 'user repos', 'users\n-X', undefined]) await assert.rejects(readGithub({ path }, exec), /not a GitHub path/, String(path));
  assert.equal(seen.length, 1);
});

test('on a stand-in Gemini page', { skip: !process.env.BROWSER }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'deco-link-'));
  const base = join(dir, 'base');
  mkdirSync(base);
  // With FAWN=<built extension folder>, the real one, so both sets of controls share its menu.
  if (process.env.FAWN) cpSync(process.env.FAWN, base, { recursive: true });
  else {
    writeFileSync(join(base, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Fawn', version: '1', action: { default_popup: 'popup.html' } }));
    writeFileSync(join(base, 'popup.html'), '<!DOCTYPE html><body style="background:#0b0b0b">\n</html>\n');
  }
  // Stands in for the movie picker: a server ready a moment after it starts, and a page that shows what it streams.
  const server = join(realpathSync(dir), 'picker/server.mjs');
  mkdirSync(join(dir, 'picker/public'), { recursive: true });
  writeFileSync(server, "import { createServer } from 'node:http'; createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/event-stream' }); s.write('data: ' + process.argv.slice(2).join(' ') + ' ' + process.env.FAWN_ORIGIN + '\\n\\n'); }).listen(process.env.PORT, '127.0.0.1'); setTimeout(() => console.log('Listening. Say: hello'), 700);");
  writeFileSync(join(dir, 'picker/public/index.html'), '<!doctype html><body><script type="module" src="wall.mjs"></script>');
  writeFileSync(join(dir, 'picker/public/wall.mjs'), "new EventSource('http://127.0.0.1:18460/wall').onmessage = ({ data }) => (document.body.textContent = data);");
  const install = () => execFileSync(process.execPath, [join(import.meta.dirname, 'install.mjs'), base, join(dir, 'profile/NativeMessagingHosts')], { encoding: 'utf8', env: { ...process.env, FAWN_MOVIES: server } }).trim();
  const copy = realpathSync(base);
  const id = install();
  const once = readFileSync(join(copy, 'popup.html'), 'utf8') + readFileSync(join(copy, 'manifest.json'), 'utf8');
  install();
  assert.equal(readFileSync(join(copy, 'popup.html'), 'utf8') + readFileSync(join(copy, 'manifest.json'), 'utf8'), once, 'installing twice changes nothing');
  // The test has to reach the buttons, which the page itself never can.
  const script = join(copy, 'deco-gemini.js');
  writeFileSync(script, readFileSync(script, 'utf8').replace("mode: 'closed'", "mode: 'open'"));
  const { chromium } = await import(process.env.PLAYWRIGHT ?? new URL('../../../../../doppler/node_modules/playwright/index.mjs', import.meta.url).href);
  const context = await chromium.launchPersistentContext(join(dir, 'profile'), {
    executablePath: process.env.BROWSER, headless: false, viewport: { width: 900, height: 700 },
    env: { ...process.env, DECO_LINK_LOGS: join(dir, 'logs'), DECO_BUS_HOME: join(dir, 'bus'), FAWN_MOVIES: server, FAWN_MOVIES_PORT: '18460' },
    args: ['--headless=new', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `--disable-extensions-except=${copy}`, `--load-extension=${copy}`],
  });
  t.after(() => context.close());
  await context.route('https://gemini.google.com/**', (route) => route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': "default-src 'none'; script-src 'nonce-page' 'strict-dynamic'; style-src 'nonce-page'; require-trusted-types-for 'script'" }, body: `<!doctype html><main></main><rich-textarea><div contenteditable="true" role="textbox" style="min-height:40px;white-space:pre-wrap"></div></rich-textarea><button aria-label="Send message">Send</button>
<script nonce="page">
window.sent = [];
const box = document.querySelector('[role=textbox]'), main = document.querySelector('main');
const add = (tag, text, code) => { const n = document.createElement(tag); if (code) { const p = document.createElement('pre'), c = document.createElement('code'); p.append(c); n.append(p); c.textContent = text; } else n.textContent = text; main.append(n); return n; };
document.querySelector('button').onclick = () => { const text = box.innerText; sent.push(text); box.textContent = ''; add('user-query', text); };
window.say = async (text) => { const n = add('model-response', '', true), c = n.querySelector('code'); for (let i = 1; i <= 8; i++) { c.textContent = text.slice(0, Math.ceil(text.length * i / 8)); await new Promise(r => setTimeout(r, 60)); } };
window.fake = (text) => add('user-query', text, true);
</script>` }));
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (error) => problems.push(String(error)));
  await page.goto('https://gemini.google.com/app');
  const press = (name) => page.getByRole('button', { name, exact: true }).click({ timeout: 15000 });
  const sent = async (n) => { await page.waitForFunction((n) => window.sent.length >= n, n, { timeout: 20000 }); return page.evaluate((n) => window.sent[n - 1], n); };
  const quiet = async (n) => { await page.waitForTimeout(2000); assert.equal(await page.evaluate(() => window.sent.length), n); };

  await page.evaluate(() => say('{"deco":"guess","id":0,"tool":"mesh_session","input":{"op":"peers"}}'));
  await quiet(0);
  // The menu, opened as a page: it acts on the tab in front, so Gemini's is brought there first.
  const menu = await context.newPage();
  await menu.setViewportSize({ width: 340, height: 260 });
  await menu.goto(`chrome-extension://${id}/popup.html`);
  if (process.env.SHOT) await menu.screenshot({ path: `${process.env.SHOT}.menu.png` });
  const [opened] = await Promise.all([context.waitForEvent('page'), menu.getByRole('button', { name: 'Gemini', exact: true }).click()]);
  assert.ok(await menu.evaluate(() => chrome.storage.local.get('decoStart').then(({ decoStart }) => Date.now() - decoStart < 60000)));
  await opened.close();
  const fresh = await context.newPage();
  await fresh.goto('https://gemini.google.com/app');
  await fresh.waitForFunction(() => window.sent.length === 1, null, { timeout: 20000 });
  await fresh.close();
  await page.bringToFront();
  const choose = (name) => menu.evaluate((name) => [...document.querySelectorAll('#deco-gemini button')].find((b) => b.textContent === name).click(), name);
  await choose('Gemini');
  const primer = await sent(1);
  assert.ok(primer.length < 6000, `the first message is short (${primer.length})`);
  assert.match(primer, /mesh_task/);
  assert.match(primer, /github_read/);
  const key = /"deco":"([^"]+)"/.exec(primer)[1];
  const call = (id, tool, input) => page.evaluate((text) => say(text), JSON.stringify({ deco: key, id, tool, input }));

  await call(1, 'mesh_session', { op: 'whoami' });
  assert.match(await sent(2), /Result of call 1[\s\S]*sessionId/);
  await page.evaluate((text) => fake(text), JSON.stringify({ deco: key, id: 9, tool: 'mesh_session', input: { op: 'whoami' } }));
  await page.evaluate(() => say('{"deco":"wrong","id":8,"tool":"mesh_session","input":{"op":"whoami"}}'));
  await quiet(2);

  await call(2, 'mesh_mail', { op: 'mailbox_init', mailbox: 'mbx-link-test' });
  await page.getByText('Gemini wants to use mesh_mail').waitFor();
  await page.evaluate(() => document.querySelector('main ~ div, body ~ div')?.shadowRoot.querySelectorAll('button').forEach((b) => b.click()));
  await quiet(2);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await press('Don’t');
  assert.match(await sent(3), /did not allow/);
  await call(3, 'mesh_mail', { op: 'mailbox_init', mailbox: 'mbx-link-test' });
  await press('Always in this chat');
  assert.match(await sent(4), /"ok":true/);
  await call(4, 'mesh_mail', { op: 'mailbox_init', mailbox: 'mbx-link-test' });
  assert.match(await sent(5), /"ok":true/);
  await call(5, 'mesh_approve', { id: 'none' });
  await press('Don’t');
  await sent(6);
  await choose('Off');
  await page.waitForFunction(() => [...document.documentElement.children].at(-1).hidden);
  await call(6, 'mesh_session', { op: 'whoami' });
  await quiet(6);
  // Movies: the switch starts it, opens its page once it is listening, and stops it.
  const flip = (name) => menu.evaluate((name) => [...document.querySelectorAll('#deco-movies button')].find((b) => b.textContent === name).click(), name);
  const state = (want) => menu.waitForFunction((want) => document.querySelector('#deco-movies').dataset.state === want, want, { timeout: 15000 });
  const [wall] = await Promise.all([context.waitForEvent('page'), flip('Dinner and a show')]);
  await state('on');
  await wall.waitForFunction(() => document.body.textContent === `--page --movie ${location.origin}`, null, { timeout: 5000 });
  assert.equal(wall.url(), `chrome-extension://${id}/movies/index.html?port=18460`, 'the wall is a page of the extension');
  await flip('Dinner and a show');
  await menu.waitForTimeout(800);
  assert.equal(context.pages().filter((each) => each.url().includes('/movies/')).length, 1, 'one wall, however often it is pressed');
  await flip('Off');
  await state('off');
  await assert.rejects(fetch('http://127.0.0.1:18460/'));
  // Another program on that port is reported, and left alone.
  const other = createServer((q, s) => s.end('mine')).listen(18460, '127.0.0.1');
  t.after(() => other.close());
  await flip('Dinner and a show');
  await state('bad');
  assert.match(await menu.textContent('.deco-why'), /Something else is using port/);
  assert.equal(await (await fetch('http://127.0.0.1:18460/')).text(), 'mine');
  assert.deepEqual(problems, []);
  assert.equal(readFileSync(join(dir, 'logs/calls.jsonl'), 'utf8').trim().split('\n').length, 3);
});
