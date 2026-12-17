// Optional probes for the three-revision workflow in verify_p4.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';

let page, dir, cdp, display;
const native = process.env.P610_NATIVE === '1';
const captures = [], unexpected = [], injected = [];
const expired = [], checks = [], missing = new Set();
const button = name => page.getByRole('button', { name, exact: true });
const label = name => page.getByLabel(name);
const view = (width, height, deviceScaleFactor = 1) => cdp.send('Emulation.setDeviceMetricsOverride',
  { width, height, deviceScaleFactor, mobile: false });

export async function setup(tab, origin, destination) {
  page = tab;
  dir = destination;
  if (native) {
    assert.equal(process.platform, 'win32');
    assert.equal(page.viewportSize(), null);
    display = JSON.parse(await fs.readFile(dir + '/during.json', 'utf8')).display;
    assert.deepEqual(display.dpi, [120, 120]);
    assert.equal(await page.evaluate(() => devicePixelRatio), 1.25);
  } else {
    cdp = await page.context().newCDPSession(page);
    await view(1366, 768);
  }
  await page.context().route(/^https?:/, route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    unexpected.push('off-site request');
    return route.abort();
  });
  page.on('console', msg => {
    if (msg.type() !== 'error') return;
    const path = msg.location().url;
    if (missing.has(path) && msg.text().includes('404')) injected.push('missing tile');
    else if (path.includes('/api/tile-work/') && msg.text().includes('409')) expired.push('console 409');
    else unexpected.push(msg.text());
  });
  page.on('response', res => {
    if (res.status() === 409 && res.url().includes('/api/tile-work/')) {
      checks.push(res.json().then(({ detail }) => {
        if (/^图块(计划|视口)已过期$/.test(detail)) expired.push(detail);
        else unexpected.push(detail);
      }).catch(() => unexpected.push('unverified 409')));
    } else if (res.status() >= 400 && !(missing.has(res.url()) && res.status() === 404))
      unexpected.push(res.status() + ' ' + new URL(res.url()).pathname);
  });
  if (!captures.length) await page.route('**/api/albums', async route => {
    await wait(750);
    await route.continue();
  }, { times: 1 });
}

export async function shot(name) {
  await wait(180);
  const frame = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
    overflow: document.documentElement.scrollWidth - innerWidth }));
  captures.push({ name, time: new Date().toISOString(), ...frame });
  const png = await page.screenshot({ path: dir + '/' + name + '.png' });
  if (native) {
    assert.equal(frame.dpr, 1.25);
    const screenCss = await page.evaluate(() => [screen.width, screen.height]);
    const pngPixels = [png.readUInt32BE(16), png.readUInt32BE(20)];
    assert.ok(screenCss.every((x, i) => Math.abs(x * frame.dpr - display.pixels[i]) <= 1));
    assert.ok([frame.width, frame.height].every((x, i) => Math.abs(x * frame.dpr - pngPixels[i]) <= 2));
    Object.assign(captures.at(-1), { screenCss, pngPixels, chrome: page.context().browser().version() });
  }
  assert.ok(frame.overflow <= 1, name);
  console.log(name);
}

export async function empty() {
  await page.getByText(/正在读取图册/).waitFor();
  await shot('loading');
  await page.locator('.library-empty').waitFor();
  await shot('empty');
}

export async function imports(samples) {
  const input = label('选择 PNG 图稿');
  let resume;
  const held = new Promise(resolve => { resume = resolve; });
  const upload = '**/api/imports/*/content';
  await page.route(upload, async route => { await held; await route.abort().catch(() => {}); });
  await input.setInputFiles(samples + '/campus-v1.png');
  await button('取消导入').waitFor();
  await shot('upload');
  await button('取消导入').click();
  await page.getByText(/导入已取消/).waitFor();
  resume();
  await page.unroute(upload);
  await shot('cancelled');
  await input.setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('invalid png') });
  await button('重试处理').waitFor();
  await shot('failed');
  const retry = page.waitForResponse(r => r.url().endsWith('/retry'));
  await button('重试处理').click();
  assert.ok((await retry).ok());
  await button('重试处理').waitFor();
  await button('清除失败作业').click();
  await page.getByText(/导入已取消/).waitFor();
}

export async function notes(grid) {
  const text = '请核对道路指向及入口标记。'.repeat(24);
  const note = page.locator('#imported-note');
  await page.locator('.imported-region').first().click();
  await note.fill(text);
  const issue = label('问题处理说明');
  await grid(1, 0).press('Enter');
  await issue.fill(text);
  await grid(2, 0).press('Enter');
  assert.equal(await issue.inputValue(), '');
  await page.getByRole('link', { name: '图册', exact: true }).click();
  await page.locator('.album-button').waitFor();
  await shot('recent');
  await page.goBack();
  for (let i = 0; i < 2; i++) {
    if (i) await page.reload();
    await page.locator('.imported-region').first().click();
    await grid(1, 0).click();
    assert.equal(await issue.inputValue(), text);
    assert.equal(await note.inputValue(), text);
  }
  await issue.scrollIntoViewIfNeeded();
  await shot('draft-restored');
  await issue.fill('');
  await note.fill('');
  if (!native) await view(1440, 900);
}

export async function compare([first, second]) {
  const confirm = button('确认此分段');
  const full = () => button('按原尺寸核对').click();
  const ready = () => page.getByText('两侧原图已完整呈现', { exact: true }).waitFor();
  const right = '**/api/tile-work/*/*/' + second.id + '/' + second.max_level + '/**';
  const select = label('查看稿次');
  await page.getByRole('button', { name: /像素变化 1/ }).click();
  assert.ok(await confirm.isDisabled());
  let release, pending = 0;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(right, async route => {
    const response = await route.fetch().catch(() => null);
    if (!response) return route.abort().catch(() => {});
    pending++;
    await gate;
    await route.fulfill({ response }).catch(() => {});
  });
  await full();
  await page.waitForFunction(() => document.querySelector('.pair-left .pair-quality')?.textContent.includes('原图层'));
  for (let i = 0; i < 50 && !pending; i++) await wait(30);
  assert.ok(pending && await confirm.isDisabled());
  await shot('waiting');
  await select.selectOption(first.id);
  await select.selectOption(second.id);
  await page.getByRole('button', { name: /像素变化 1/ }).click();
  await confirm.waitFor();
  await confirm.evaluate(element => { if (!element.disabled) throw Error('premature confirmation'); element.click(); });
  release();
  await page.unroute(right);
  await wait(300);
  assert.ok(await confirm.isDisabled());
  await page.route(right, route => {
    missing.add(route.request().url());
    return route.fulfill({ status: 404, body: 'Missing tile' });
  });
  await page.getByRole('button', { name: /像素变化 1/ }).click();
  await full();
  await page.getByText('新稿图块加载失败', { exact: true }).waitFor();
  assert.ok(await confirm.isDisabled());
  await shot('missing');
  await page.unroute(right);
  await button('重试图块').first().click();
  await ready();
  const sizes = native ? [null] : [[1366,768], [1920,1080], [1093,614,1.25], [1440,900]];
  for (const args of sizes) {
    if (args) await view(...args);
    await wait(300);
    await full();
    await ready();
    const offsets = await page.locator('.pair-pane').evaluateAll(panes => panes.map(pane => {
      const a = pane.getBoundingClientRect(), b = pane.querySelector('.pair-segment').getBoundingClientRect();
      return Math.hypot(a.x + (a.width - b.width) / 2 - b.x, a.y + (a.height - b.height) / 2 - b.y);
    }));
    assert.ok(offsets.length === 2 && offsets.every(x => x <= 1), JSON.stringify(offsets));
    assert.equal(await page.locator('.pair-zoom').textContent(), '100%');
    await confirm.scrollIntoViewIfNeeded();
    assert.ok(await confirm.isEnabled());
    await shot(native ? 'split-native' : 'split-' + args[0]);
    captures.at(-1).centerErrors = offsets;
    if (native) {
      const canvases = await page.locator('.pair-pane canvas').evaluateAll(nodes => nodes.map(canvas => {
        const rect = canvas.getBoundingClientRect();
        return { css: [rect.width, rect.height], pixels: [canvas.width, canvas.height] };
      }));
      assert.equal(canvases.length, 2);
      for (const { css, pixels } of canvases) {
        assert.ok(css.every((n, i) => n > 0 && Math.abs(n * 1.25 - pixels[i]) <= 1));
      }
      captures.at(-1).canvases = canvases;
    }
  }
  const drag = async (selector, delta) => {
    const b = await page.locator(selector).boundingBox();
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y, { steps: 5 });
    await page.mouse.up();
  };
  await drag('.pair-left', 200);
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => document.querySelector('.pair-zoom').textContent !== '100%');
  assert.ok(await confirm.isDisabled());
  await full();
  await ready();
  await button('叠看').click();
  await label('分隔线').fill('67');
  await drag('.pair-divider', -60);
  assert.ok(Number(await label('分隔线').inputValue()) < 67 && await confirm.isDisabled());
  await shot('wipe');
  await button('并排').click();
  await button('定位列表').click();
  await button('差异轮廓').click();
  assert.equal(await page.locator('.pair-outline').count(), 0);
  await shot('collapsed');
  await button('差异轮廓').click();
  await button('定位列表').click();
  await full();
  await ready();
  await confirm.click();
  await button('撤销对照确认').click();
  await confirm.waitFor();
}

export async function lab() {
  await page.getByRole('link', { name: '实验室' }).click();
  await label('策略').selectOption('D');
  await page.getByText(/D 组无数据/).waitFor();
  if (!native) await view(1920, 1080);
  await shot('fallback');
  await label('策略').selectOption('C');
  await label('回放规模').selectOption('extended');
  await button('运行轨迹').click();
  await button('取消回放').click();
  await button('重置实验').waitFor();
  await page.getByText('用户取消', { exact: true }).scrollIntoViewIfNeeded();
  await shot('lab-cancel');
  await button('重置实验').click();
  await page.getByText('本轮暂无数据。').waitFor();
}

export async function finish() {
  await page.emulateMedia({ media: 'print' });
  await shot('print');
  await page.getByText(/长中文批注/).first().scrollIntoViewIfNeeded();
  await shot('print-note');
  await Promise.all(checks);
  await fs.writeFile(dir + '/screens.json', JSON.stringify({ captures, injected, expired, unexpected }, null, 2) + '\n');
  assert.deepEqual(unexpected, []);
}
