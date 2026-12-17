// Run after the browser benchmark, while the same loopback service is still running.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

process.chdir(path.resolve(import.meta.dirname, '..'));
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE ??
  path.resolve('.verification/node_modules/playwright-core/index.mjs')));
const origin = process.env.P6_ORIGIN ?? 'http://127.0.0.1:18000';
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const dir = process.env.P6_RESULTS ?? 'evidence/p6';
const manifest = JSON.parse(await fs.readFile(path.join(dir, '1024/manifest.json'), 'utf8'));
const albums = await (await fetch(origin + '/api/albums')).json();
const album = albums.find(entry => entry.id === manifest.album);
assert.deepEqual(album.revisions.map(r => r.pixel_sha256), manifest.inputs.map(item => item.pixel_sha256));
const trace = (await fs.readFile(path.join(dir, '1024/stops.csv'), 'utf8')).trim().split('\n').slice(1)
  .map(row => row.split(',')).filter(([mode,,round]) => mode === 'A' && round === '1')
  .map(([,track,,stop,x,y]) => ({ track, stop, x: Number(x) + 128, y: Number(y) + 128 }));
assert.equal(trace.length, 90);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ??
  'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(origin + '/osd-test', route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><style>body{display:flex}div.viewer{width:480px;height:550px}</style><div class="viewer"></div><div class="viewer"></div>' }));
  await page.goto(origin + '/osd-test');
  await page.addScriptTag({ path: 'frontend/node_modules/openseadragon/build/openseadragon/openseadragon.min.js' });
  const results = await page.evaluate(async ({ revisions, trace }) => {
    const viewers = await Promise.all(revisions.map((revision, index) => new Promise((resolve, reject) => {
      const viewer = OpenSeadragon({ element: document.querySelectorAll('.viewer')[index], drawer: 'canvas',
        showNavigationControl: false, blendTime: 0, minPixelRatio: 0.99, animationTime: 0 });
      const source = new OpenSeadragon.TileSource({ width: revision.width, height: revision.height,
        tileSize: revision.tile_size, tileOverlap: 0, maxLevel: revision.max_level });
      source.getTileUrl = (level, col, row) => '/api/revisions/' + revision.id + '/tiles/' + level + '/' + col + '/' + row + '.png';
      viewer.addOnceHandler('open', () => resolve(viewer));
      viewer.addOnceHandler('open-failed', () => reject(Error('Could not open tile source')));
      viewer.open({ tileSource: source });
    })));
    const rows = [];
    for (const point of trace) {
      const drawn = [false, false];
      const callbacks = viewers.map((viewer, index) => {
        const handler = ({ tile }) => {
          if (tile.level === revisions[index].max_level && tile.x === Math.floor(point.x / 512)
              && tile.y === Math.floor(point.y / 512) && tile.loaded) drawn[index] = true;
        };
        viewer.addHandler('tile-drawn', handler);
        viewer.viewport.zoomTo(viewer.viewport.imageToViewportZoom(1), undefined, true);
        viewer.viewport.panTo(viewer.viewport.imageToViewportCoordinates(point.x, point.y), true);
        viewer.forceRedraw();
        return handler;
      });
      const start = performance.now();
      while (!drawn.every(Boolean) && performance.now() - start < 2000) await new Promise(requestAnimationFrame);
      const offsets = viewers.map((viewer, i) => {
        viewer.removeHandler('tile-drawn', callbacks[i]);
        const actual = viewer.viewport.viewportToImageCoordinates(viewer.viewport.getCenter(true));
        return Math.hypot(actual.x - point.x, actual.y - point.y);
      });
      rows.push({ ...point, drawn, offsets });
    }
    return { version: OpenSeadragon.version.versionStr, rows };
  }, { revisions: album.revisions.slice(-2), trace });
  await fs.writeFile(path.join(dir, 'viewer.json'), JSON.stringify(results, null, 2) + '\n');
  assert.deepEqual(errors, []);
  assert.ok(results.rows.every(row => row.drawn.every(Boolean) && row.offsets.every(offset => offset <= 1)),
    'One or more common target tiles were missing or off center. See viewer.json.');
  console.log(results.version, results.rows.length, 'pairs, ready', results.rows.filter(row => row.drawn.every(Boolean)).length,
    'max center error', Math.max(...results.rows.flatMap(row => row.offsets)));
} finally {
  await browser.close();
}
