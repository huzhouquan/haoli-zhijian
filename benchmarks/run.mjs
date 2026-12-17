import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

process.chdir(path.resolve(import.meta.dirname, '..'));
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE ??
  path.resolve('.verification/node_modules/playwright-core/index.mjs')));
const origin = process.env.P6_ORIGIN ?? 'http://127.0.0.1:18000';
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const limit = Number(process.argv[2]);
const pressure = process.argv.includes('--pressure');
const requirePsi = pressure || process.argv.includes('--psi');
assert.ok([512, 1024].includes(limit), 'Pass 512 or 1024 MiB');
const root = process.env.P6_RESULTS ?? (requirePsi ? 'evidence/psi' : 'evidence/p6');
const dir = path.resolve(root, pressure ? 'pressure' : '', String(limit));
await fs.mkdir(dir, { recursive: true });
const save = (name, value) => fs.writeFile(path.join(dir, name), JSON.stringify(value, null, 2) + '\n');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function api(route, data) {
  const upload = Buffer.isBuffer(data);
  const response = await fetch(origin + '/api' + route, {
    method: data === undefined ? 'GET' : upload ? 'PUT' : 'POST',
    headers: { 'Content-Type': upload ? 'application/octet-stream' : 'application/json' },
    body: upload ? data : JSON.stringify(data), signal: AbortSignal.timeout(90000),
  });
  if (!response.ok) throw new Error(route + ' ' + response.status + ' ' + await response.text());
  return response.json();
}

const start = await api('/tile-metrics');
assert.equal(start.memory.limit, limit * 1048576);
if (requirePsi) {
  assert.equal(start.memory.version, 2);
  assert.equal(start.memory.available, true);
  assert.equal(Number(start.memory.swap_limit), 0);
  assert.equal(start.pressure_stage, pressure ? 2 : 0);
}
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ??
  'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const cdp = await context.newCDPSession(page);
await cdp.send('Network.enable');
await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
const manifest = {
  commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  started: new Date().toISOString(), limit, start, chrome: browser.version(), service: await api('/health'),
  inputs: [], errors, cache: 'HTTP off, fresh application lane per strategy/track, OS page cache retained',
};
const oracle = JSON.parse(await fs.readFile('tests/campus_changes.json', 'utf8')).measurements['16384'];
const runs = [];
const samples = [];
const rounds = [];
const store = async () => {
  await save('manifest.json', manifest);
  await save('rounds.json', rounds);
  if (requirePsi) await save('samples.json', samples);
  const keys = ['strategy','track','round','stop','x','y','status','left_ms','right_ms','elapsed_ms','left_pixels','right_pixels'];
  await fs.writeFile(path.join(dir, 'stops.csv'), [keys, ...runs].map(row => row.join(',')).join('\n') + '\n');
};
async function report(id) {
  const links = await api('/revisions/' + id + '/reports', {});
  const payload = await api('/reports/' + links.id + '.json');
  const response = await fetch(origin + links.html);
  assert.ok(response.ok);
  const html = await response.text();
  assert.ok(html.includes(links.id) && html.includes('仍有待办') && html.includes('data:image/png'));
  const { generated_at, id: snapshot, ...content } = payload;
  return { data: hash(JSON.stringify(content)), html: hash(html.replaceAll(generated_at, '').replaceAll(snapshot, '')) };
}
try {
  const name = '校园导览图 · ' + limit + ' MiB';
  const resume = pressure || process.argv.includes('--resume');
  const saved = resume && JSON.parse(await fs.readFile(path.join(pressure ? path.resolve(root, String(limit)) : dir, 'manifest.json'), 'utf8'));
  const album = resume ? (await api('/albums')).find(item => saved.album ? item.id === saved.album : item.name === name) : await api('/albums', { name });
  manifest.album = album.id;
  let base = null;
  if (resume) {
    assert.deepEqual(saved.inputs.map(item => item.sha256), album.revisions.map(item => item.source_sha256));
    assert.equal(saved.commit, manifest.commit);
    manifest.inputs = saved.inputs;
    if (pressure) {
      assert.ok(saved.finished && !saved.errors.length);
      manifest.reused_inputs = 'Same-limit normal run. Browser replay only.';
    } else manifest.previous_errors = saved.errors;
    base = album.revision.id;
  }
  for (const number of resume ? [] : [1, 2, 3]) {
    const filename = 'campus-v' + number + '.png';
    const bytes = await fs.readFile(path.join('data/campus-full', filename));
    const started = performance.now();
    let job = await api('/albums/' + album.id + '/imports', { filename, size: bytes.length, base_revision_id: base });
    await api('/imports/' + job.id + '/content', bytes);
    do {
      await wait(200);
      job = await api('/imports/' + job.id);
      assert.ok(performance.now() - started < 180000, 'Import timeout');
    } while (!['failed', 'cancelled', 'ready'].includes(job.state));
    const item = { filename, state: job.state, error: job.error, upload_to_ready_ms: performance.now() - started,
      sha256: hash(bytes), source_bytes: bytes.length, metrics: job.metrics };
    manifest.inputs.push(item);
    await save('manifest.json', manifest);
    assert.equal(job.state, 'ready', job.error ?? 'Import failed');
    const revision = (await api('/albums/' + album.id)).revision;
    assert.equal(revision.source_sha256, item.sha256);
    assert.equal(revision.width, 16384);
    assert.equal(revision.height, 16384);
    item.pixel_sha256 = revision.pixel_sha256;
    if (base) {
      const result = await api('/comparisons/' + revision.id + '/alignment', { old_id: base, decision: 'aligned' });
      const changes = oracle[number - 2].changes;
      assert.equal(result.state, 'aligned');
      assert.deepEqual(new Set(result.changed_tiles.map(String)), new Set(changes.flatMap(change => change.tiles).map(String)));
      item.changed_tiles = result.changed_tiles;
      item.pixels = result.items.reduce((sum, entry) => sum + (entry.pixels ?? 0), 0);
      assert.equal(item.pixels, changes.reduce((sum, entry) => sum + entry.pixels, 0));
    }
    base = revision.id;
    console.log(filename, job.state, Math.round(item.upload_to_ready_ms), 'ms');
  }
  manifest.before = await report(base);
  if (pressure) assert.deepEqual(manifest.before, saved.after);
  await page.goto(origin + '/#/lab');
  await page.getByLabel('实验图册').selectOption(album.id);
  await page.getByLabel('回放规模').selectOption('extended');
  const modes = start.memory.available ? ['A','B','C','D'] : ['A','B','C'];
  if (!start.memory.available) manifest.D = { status: 'unavailable', reason: start.memory.detail };
  for (const track of pressure ? ['jumps'] : ['cold','jumps','revisit']) {
    await page.getByLabel('轨迹').selectOption(track);
    for (const strategy of modes) {
      await page.getByLabel('策略').selectOption(strategy);
      await page.getByRole('button', { name: '运行轨迹' }).click();
      const download = page.waitForEvent('download', { timeout: 360000 });
      await page.getByRole('button', { name: '下载本轮 JSON' }).click({ timeout: 355000 });
      const data = JSON.parse(await fs.readFile(await (await download).path(), 'utf8'));
      assert.equal(data.rows.length, 150);
      assert.equal(data.revisions[1], base);
      assert.equal(data.strategy, strategy);
      assert.equal(data.track, track);
      assert.equal(data.rounds.length, 5);
      if (requirePsi) {
        samples.push({ strategy, track, samples: data.samples });
        assert.ok(data.samples.length && data.samples.every(s => s.pressure_stage === (pressure ? 2 : 0)));
        assert.ok(data.summary.memory.available);
      }
      data.rows.forEach((row, index) => runs.push([strategy, track, row.round, index % 30 + 1, row.target.x0,
        row.target.y0, row.status, row.left_ms, row.right_ms, row.elapsed_ms, row.pixel_signatures[0], row.pixel_signatures[1]]));
      rounds.push({ strategy, track, recorded_at: data.recorded_at, viewport: data.browser_viewport,
        rounds: data.rounds, memory: data.summary?.memory });
      await store();
      assert.deepEqual(await report(base), manifest.before);
      console.log(limit, strategy, track, data.rows.filter(row => row.status === 'ready').length, '/150 ready');
    }
  }
  manifest.after = await report(base);
  manifest.finished = new Date().toISOString();
  manifest.end = await api('/tile-metrics');
  assert.deepEqual(errors, []);
  assert.deepEqual(manifest.before, manifest.after);
  assert.equal(manifest.end.memory.limit, start.memory.limit);
} catch (error) {
  errors.push(error.message);
  throw error;
} finally {
  await store();
  await browser.close();
}
