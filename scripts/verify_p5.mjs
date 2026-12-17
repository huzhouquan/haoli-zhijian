import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

process.chdir(path.resolve(import.meta.dirname, '..'));
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE ??
  path.resolve('.verification/node_modules/playwright-core/index.mjs')));
const chromePath = process.env.CHROME_PATH ?? (process.platform === 'win32'
  ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/chromium');
const python = process.env.PYTHON_EXE ?? (process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
const evidence = process.env.P5_EVIDENCE_DIR ?? 'evidence/p5/windows';
let origin = process.env.P5_ORIGIN;
const external = Boolean(origin);
await fs.mkdir('.verification', { recursive: true });
await fs.mkdir(evidence, { recursive: true });

let service;
let browser;
let page;
const log = [];
const emit = line => { log.push(line); console.log(line); };
const errors = [];

async function api(route, method = 'GET', body) {
  const response = await fetch(`${origin}/api${route}`, { method, headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) });
  assert.ok(response.ok, await response.clone().text());
  return response.json();
}

async function start() {
  if (!external) {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address();
    server.close();
    await once(server, 'close');
    origin = `http://127.0.0.1:${port}`;
    const dataDir = await fs.mkdtemp(path.resolve('.verification/p5-browser-data-'));
    service = spawn(python, ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', String(port), '--no-access-log'],
      { windowsHide: true, stdio: 'inherit', env: { ...process.env, HAOLI_DATA_DIR: dataDir } });
  } else {
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  }
  for (let retry = 0; retry < 60; retry++) {
    const health = await api('/health').catch(() => null);
    if (health?.status === 'ok' && health.version) return;
    await setTimeout(150);
  }
  throw new Error('P5 service did not respond');
}

async function snapshot(revision) {
  const saved = await api(`/revisions/${revision}/reports`, 'POST', {});
  const [response, report] = await Promise.all([
    fetch(`${origin}${saved.html}`).then(result => result.text()), api(`/reports/${saved.id}.json`),
  ]);
  assert.match(response, /仍有待办/);
  assert.ok(report.details.some(detail => detail.images.some(image => image.png)));
  return { cells: report.cells, counts: report.counts, issues: report.issues, audit: report.audit,
    details: report.details, saved_scopes: report.saved_scopes };
}

try {
  await start();
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(20000);
  page.on('pageerror', error => errors.push(error.message));
  const session = await page.context().newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.setCacheDisabled', { cacheDisabled: true });
  await page.goto(`${origin}/#/lab`);
  await page.getByRole('button', { name: '导入校园实验图' }).click();
  const runButton = page.getByRole('button', { name: '运行轨迹' });
  await runButton.waitFor();
  await page.waitForFunction(() => document.querySelector('.lab-controls .primary')?.disabled === false);
  const albumId = await page.getByLabel('实验图册').inputValue();
  const album = await api(`/albums/${albumId}`);
  const [old, revision] = album.revisions;
  const comparison = await api(`/comparisons/${revision.id}/alignment`, 'POST', { old_id: old.id, decision: 'aligned' });
  assert.equal(comparison.state, 'aligned');
  const before = await snapshot(revision.id);
  const baseline = await api('/tile-metrics');
  const hasPressure = baseline.memory.available;
  if (external) assert.equal(baseline.memory.limit, Number(process.env.P5_LIMIT_BYTES ?? 536870912));
  const signatures = new Map();
  const aggregates = [];
  const tracks = process.env.P5_TRACKS?.split(',') ?? ['cold', 'jumps', 'revisit'];
  for (const track of tracks) {
    await page.getByLabel('轨迹').selectOption(track);
    for (const strategy of hasPressure ? ['A', 'B', 'C', 'D'] : ['A', 'B', 'C']) {
      await page.getByLabel('策略').selectOption(strategy);
      await page.getByLabel('我的预测').fill('回访时固定预算缓存可能减少读取，连续跳转时更重视当前停靠。');
      await runButton.click();
      const download = page.getByRole('button', { name: '下载本轮 JSON' });
      await page.waitForFunction(button => [...document.querySelectorAll('button')]
        .some(element => element.textContent === button && !element.disabled), '下载本轮 JSON');
      const saving = page.waitForEvent('download');
      await download.click();
      const artifact = await saving;
      const file = path.join(evidence, `${strategy}-${track}.json`);
      await artifact.saveAs(file);
      const result = JSON.parse(await fs.readFile(file, 'utf8'));
      assert.equal(result.strategy, strategy);
      assert.equal(result.rows.length, 8);
      assert.equal(result.rows.at(-1).status, 'ready');
      assert.ok(!result.rows.some(row => row.status === 'failed' || row.status === 'timeout'));
      if (track !== 'jumps') assert.ok(result.rows.every(row => row.status === 'ready'));
      const times = [];
      for (const row of result.rows.filter(row => row.status === 'ready')) {
        assert.ok(row.pixel_signatures.every(Boolean) && row.pixel_signatures.length === 2);
        const key = JSON.stringify(row.target);
        if (signatures.has(key)) assert.deepEqual(row.pixel_signatures, signatures.get(key));
        signatures.set(key, row.pixel_signatures);
        times.push(Math.max(row.left_ms, row.right_ms));
      }
      times.sort((a, b) => a - b);
      const count = times.length;
      const stats = result.summary?.session;
      const record = { strategy, track, ready: count, superseded: result.rows.filter(item => item.status === 'superseded').length,
        median_ms: (times[Math.floor((count - 1) / 2)] + times[Math.floor(count / 2)]) / 2, hits: stats?.hits ?? null,
        requests: stats?.requests ?? null, cancelled: stats?.cancelled ?? 0, obsolete_bytes: stats?.obsolete_bytes ?? 0,
        max_queue: stats?.queue_peak ?? null, memory_bytes: result.summary?.memory?.current ?? null };
      aggregates.push(record);
      emit(JSON.stringify(record));
    }
  }
  if (!hasPressure) {
    await page.getByLabel('策略').selectOption('D');
    await page.getByText('D 组无数据。当前环境继续使用固定预算策略。', { exact: true }).waitFor();
    assert.equal(await runButton.isDisabled(), true);
    await page.screenshot({ path: path.join(evidence, 'pressure-unavailable.png') });
    await page.getByLabel('策略').selectOption('C');
    await runButton.click();
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent === '下载本轮 JSON' && !button.disabled));
  }
  await page.getByRole('region', { name: '真实回放结果' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(evidence, 'lab-replay.png') });
  assert.deepEqual(await api(`/revisions/${revision.id}/handoff`).then(({ cells, counts, issues }) => ({ cells, counts, issues })),
    { cells: before.cells, counts: before.counts, issues: before.issues });
  assert.deepEqual(await snapshot(revision.id), before);
  assert.deepEqual(errors, []);
  const metrics = await api('/tile-metrics');
  assert.ok(metrics.total.running_peak <= metrics.max_workers && metrics.total.queue_peak <= metrics.max_queue);
  assert.ok(metrics.total.cache_peak <= metrics.cache_limit);
  const jobs = await Promise.all(album.revisions.map(draft =>
    api(`/revisions/${draft.id}/handoff`).then(handoff => handoff.revision.pixel_sha256)));
  await fs.writeFile(path.join(evidence, 'summary.json'), JSON.stringify({
    backend: external ? 'openEuler-via-SSH' : 'Windows-local', chrome: browser.version(), viewport: [1440, 1000, 1],
    cache: 'Chromium cache disabled; empty isolated application lane each replay; OS page cache uncontrolled',
    pixel_sha256: jobs, results: aggregates, global: metrics, pressure_result: hasPressure ? 'actual' : 'unavailable',
  }, null, 2) + '\n');
  emit(`Matching original-pixel signatures at ${signatures.size} distinct stops. Review and report data matched before and after.`);
  if (!hasPressure) emit('D: unavailable; no D measurements were collected.');
  await fs.writeFile(path.join(evidence, 'browser.txt'), log.join('\n') + '\n', 'utf8');
} catch (error) {
  if (page && !page.isClosed()) await page.screenshot({ path: '.verification/p5-browser-failure.png' });
  throw error;
} finally {
  if (browser?.isConnected()) await browser.close();
  if (service && service.exitCode === null && service.signalCode === null) {
    const exited = once(service, 'exit');
    service.kill();
    await exited;
  }
}
