import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
process.chdir(root);
const playwright = process.env.PLAYWRIGHT_MODULE ??
  path.resolve('.verification/node_modules/playwright-core/index.mjs');
const { chromium } = await import(pathToFileURL(playwright));
const chromePath = process.env.CHROME_PATH ?? (process.platform === 'win32'
  ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/chromium');
const python = process.env.PYTHON_EXE ?? (process.platform === 'win32'
  ? '.venv/Scripts/python.exe' : '.venv/bin/python');
const native = process.env.P610_NATIVE === '1';
const screens = native || process.env.P6_SCREENS === '1' ? await import('./p6_screens.mjs') : null;
const evidence = process.env.P4_EVIDENCE_DIR ?? (native ? 'evidence/windows-125' : screens ? 'evidence/p6/three' : 'evidence/p4');
const samples = 'frontend/public/samples/campus';
await fs.mkdir('.verification', { recursive: true });
await fs.mkdir(evidence, { recursive: true });
const dataDir = await fs.mkdtemp(path.resolve('.verification/p4-browser-data-'));

const socket = createServer();
socket.listen(0, '127.0.0.1');
await once(socket, 'listening');
const { port } = socket.address();
socket.close();
await once(socket, 'close');
const origin = `http://127.0.0.1:${port}`;
const output = [];
function log(message) { output.push(message); console.log(message); }

let service;
let browser;
let page;
const errors = [];
const origins = new Set();

async function api(route) {
  const response = await fetch(`${origin}/api${route}`);
  assert.ok(response.ok, await response.clone().text());
  return response.json();
}

async function startService() {
  service = spawn(python, ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', String(port), '--no-access-log'],
    { windowsHide: true, stdio: 'inherit', env: { ...process.env, HAOLI_DATA_DIR: dataDir } });
  for (let attempt = 0; attempt < 60; attempt++) {
    const health = await api('/health').catch(() => null);
    if (health?.status === 'ok') return;
    await setTimeout(150);
  }
  throw Error('P4 service did not start');
}

async function stopService() {
  if (!service || service.exitCode !== null || service.signalCode !== null) return;
  const closed = once(service, 'exit');
  service.kill();
  await closed;
}

async function openBrowser() {
  browser = await chromium.launch({ executablePath: chromePath, headless: !native,
    args: native ? ['--start-maximized'] : [] });
  page = await browser.newPage(screens ? { viewport: null } : { viewport: { width: 1440, height: 1050 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(12000);
  if (screens) await screens.setup(page, origin, evidence);
  page.on('pageerror', failure => errors.push(failure.message));
  page.on('request', request => {
    if (request.url().startsWith('http')) origins.add(new URL(request.url()).origin);
  });
}

const handoff = () => page.getByRole('region', { name: '校对交接' });
const gridButton = (col, row) => handoff().locator(`.handoff-cells button[data-cell=grid-${col}-${row}]`);
const count = state => handoff().locator(`.handoff-counts [data-state=${state}]`);

async function state(col, row, value) {
  await handoff().locator(`.handoff-cells button[data-cell=grid-${col}-${row}][data-state=${value}]`).waitFor();
  assert.equal(await handoff().locator(`svg [data-cell=grid-${col}-${row}]`).getAttribute('data-state'), value);
}

async function enterCell(col, row) {
  await gridButton(col, row).click();
  await handoff().getByRole('button', { name: '进入原图复核' }).click();
}

async function importNext(number) {
  await page.getByRole('button', { name: '导入新版' }).click();
  await page.getByRole('heading', { name: '导入新版' }).waitFor();
  await page.getByLabel('选择 PNG 图稿').setInputFiles(`${samples}/campus-v${number}.png`);
  await page.getByRole('button', { name: '我已核对，两稿同坐标' }).click();
  await page.getByText('已声明同坐标，按原图像素核对', { exact: true }).waitFor();
}

async function box(from, to) {
  const svg = handoff().locator('svg');
  await page.getByRole('button', { name: '查看校对交接' }).click();
  await svg.scrollIntoViewIfNeeded();
  const [start, stop] = await svg.evaluate((element, points) => {
    const { x: left, y: top, width, height } = element.getBoundingClientRect();
    const view = element.viewBox.baseVal;
    const scale = Math.min(width / view.width, height / view.height);
    return points.map(([x, y]) => [left + (width - view.width * scale) / 2 + x * scale,
      top + (height - view.height * scale) / 2 + y * scale]);
  }, [from, to]);
  assert.ok(await svg.evaluate((element, [x, y]) => element.contains(document.elementFromPoint(x, y)), start));
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...stop, { steps: 12 });
  await page.mouse.up();
}

async function download(name, filename) {
  const waiting = page.waitForEvent('download');
  await handoff().getByRole('link', { name }).click();
  const item = await waiting;
  await item.saveAs(path.join(evidence, filename));
}

try {
  await startService();
  await openBrowser();
  await page.goto(origin);
  await screens?.empty();
  await page.getByRole('button', { name: '新建图册' }).click();
  await page.getByLabel('图册名称').fill('校园导览图 · 三稿校对交接');
  await page.getByRole('button', { name: '创建图册' }).click();
  await screens?.imports(samples);
  await page.getByLabel('选择 PNG 图稿').setInputFiles(`${samples}/campus-v1.png`);
  await gridButton(3, 0).waitFor();
  const route = page.url();
  const albumId = route.split('/').pop();
  assert.equal(await count('pending').textContent(), '16');
  for (const [col, row] of [[3, 0], [3, 3]]) {
    await enterCell(col, row);
    await page.getByRole('button', { name: '确认当前分段', exact: true }).click();
    await state(col, row, 'confirmed');
  }
  await screens?.notes(gridButton);
  await handoff().getByRole('button', { name: '框选关联', exact: true }).click();
  await box([650, 650], [730, 720]);
  await handoff().getByText('请拖动框选第二处区域。', { exact: true }).waitFor();
  await box([1660, 1640], [1765, 1730]);
  await handoff().getByRole('button', { name: '保存关联' }).click();
  await handoff().getByRole('button', { name: '解除关联' }).waitFor();
  await screens?.shot('linked');
  log('Draft 1: imported from an empty album, confirmed two cells at original size, and drew two linked rectangles.');

  await importNext(2);
  await state(3, 0, 'carried');
  await state(3, 3, 'recheck');
  await screens?.compare((await api(`/albums/${albumId}`)).revisions);
  await gridButton(3, 3).click();
  await handoff().getByText('远端关联', { exact: false }).waitFor();
  await enterCell(0, 0);
  const segment = page.getByLabel('当前分段');
  const confirm = page.getByRole('button', { name: '确认此分段', exact: true });
  for (let index = 0; index < 4; index++) {
    if (index) await segment.selectOption(String(index));
    await confirm.click();
    await page.getByRole('button', { name: '撤销对照确认' }).waitFor();
    if (!index) await state(0, 0, 'recheck');
  }
  await state(0, 0, 'confirmed');
  await gridButton(2, 0).click();
  const comment = '请核对原图等高线 <标记> & 左侧道路。\n' + '长中文批注用于离线打印核验。'.repeat(34);
  await handoff().getByLabel('问题处理说明').fill(comment);
  await handoff().getByRole('button', { name: '退回修改' }).click();
  await state(2, 0, 'awaiting_reply');
  await screens?.shot('awaiting');
  log('Draft 2: a remote linked cell lost eligibility. Four drawn original-size split segments confirmed one cell; a returned issue stayed independent.');

  await importNext(3);
  await state(3, 0, 'carried');
  await state(0, 0, 'carried');
  await state(2, 0, 'awaiting_reply');
  assert.equal(await count('carried').textContent(), '2');
  assert.equal(await count('confirmed').textContent(), '0');
  assert.equal(await confirm.isDisabled(), true);
  if (screens) await screens.shot('confirmation-blocked');
  else await page.screenshot({ path: path.join(evidence, 'confirmation-blocked.png') });
  await gridButton(3, 0).click();
  await handoff().getByText(/第 1 稿 → 第 2 稿 → 第 3 稿/).waitFor();
  await page.getByRole('button', { name: '查看校对交接' }).click();
  await screens?.shot('carry-chain');
  await handoff().getByRole('button', { name: '生成报告快照' }).click();
  await download('下载 HTML', 'campus-handoff.html');
  await download('下载 JSON', 'campus-handoff.json');
  await screens?.lab();
  const report = JSON.parse(await fs.readFile(path.join(evidence, 'campus-handoff.json'), 'utf8'));
  const album = await api(`/albums/${albumId}`);
  const third = album.revision.id;
  const before = await api(`/revisions/${third}/handoff`);
  assert.deepEqual(report.cells, before.cells);
  assert.deepEqual(report.issues, before.issues);
  assert.deepEqual(report.counts, before.counts);
  assert.deepEqual(report.issues[0].body, comment);
  assert.ok(report.has_pending);
  assert.deepEqual(report.cells.filter(cell => ['confirmed', 'carried'].includes(cell.state)).map(cell => cell.id), ['grid-0-0', 'grid-3-0']);
  log('Draft 3: two valid origins, no new confirmations and one awaiting reply. No erroneous carry or release in the checked cells.');

  await browser.close();
  await stopService();
  await startService();
  await openBrowser();
  await page.goto(route);
  await page.getByRole('button', { name: '查看校对交接' }).click();
  await state(3, 0, 'carried');
  await gridButton(3, 0).click();
  await handoff().getByText(/第 1 稿 → 第 2 稿 → 第 3 稿/).waitFor();
  assert.deepEqual(await api(`/revisions/${third}/handoff`), before);
  assert.deepEqual(await api(`/reports/${report.id}.json`), report);
  const regeneratedHtml = await (await fetch(`${origin}/api/reports/${report.id}.html`)).text();
  assert.equal(regeneratedHtml, await fs.readFile(path.join(evidence, 'campus-handoff.html'), 'utf8'));
  if (screens) await screens.shot('handoff-restored');
  else await page.screenshot({ path: path.join(evidence, 'handoff-restored.png') });
  log('Closed Chrome and stopped Uvicorn, then reopened both using the same SQLite directory. UI status, JSON and HTML matched the saved snapshot.');

  await stopService();
  await page.goto(pathToFileURL(path.resolve(evidence, 'campus-handoff.html')).href);
  await page.getByText('仍有待办', { exact: true }).waitFor();
  assert.ok((await page.locator('img').count()) > 0);
  assert.ok(await page.locator('img').evaluateAll(images => images.every(image => image.complete && image.naturalWidth > 0)));
  assert.equal(await page.locator('script').count(), 0);
  await screens?.finish();
  assert.match(await page.textContent('body'), /<标记> & 左侧道路/);
  const pdf = await page.pdf({ path: path.join(dataDir, 'print-check.pdf'), preferCSSPageSize: true, printBackground: true });
  assert.ok(pdf.length > 5000 && pdf.subarray(0, 4).toString() === '%PDF');
  assert.deepEqual(errors, []);
  assert.deepEqual([...origins], [origin]);
  log('The standalone HTML opened after the service stopped. Embedded PNG details, escaped text, and offline print-to-PDF passed.');
  await fs.writeFile(path.join(evidence, 'browser.txt'), output.join('\n') + '\n', 'utf8');
} catch (error) {
  if (page && !page.isClosed()) await page.screenshot({ path: '.verification/p4-browser-failure.png' });
  throw error;
} finally {
  if (browser?.isConnected()) await browser.close();
  await stopService();
}
