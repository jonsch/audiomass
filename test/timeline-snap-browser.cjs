// The real SwitchBeats Studio route with local test identity and in-memory API fixtures.
// Start Wrangler and vite.studio-preview.config.ts per SWITCHBEATS.md before running.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const app = 'http://127.0.0.1:5194';
const engine = 'http://127.0.0.1:8787';
const audioUrl = 'https://studio-fixture.test/clip.wav';
const projectId = '123e4567-e89b-42d3-a456-426614174000';
const assetId = '123e4567-e89b-42d3-a456-426614174001';
const wav = Buffer.alloc(44 + 48000 * 2);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36);
wav.writeUInt32LE(wav.length - 44, 40);

const stamp = '2026-12-07T12:00:00.000Z';
let project = {
  id: projectId, title: 'Snap fixture', status: 'saved', revision: 1, schemaVersion: 1,
  createdAt: stamp, updatedAt: stamp, savedAt: stamp, durationSeconds: 1.23, trackCount: 2,
  audioBytes: wav.length, trashedAt: null, discardAt: null,
  manifest: {
    schemaVersion: 1, sampleRate: 48000, durationSeconds: 1.23, bpm: 137,
    sources: [{ id: 's1', type: 'asset', assetId, name: 'Test clip' }],
    tracks: [
      { id: 'mt1', name: 'Channel 1', clips: [{ id: 'mc1', sourceId: 's1', start: 0.23, offset: 0, duration: 1, name: 'Test clip' }] },
      { id: 'mt2', name: 'Channel 2', clips: [] },
    ],
    engine: { name: 'audiomass', version: 'audiomass-switchbeats-1', state: { beatOn: true, beatSnap: true, pxPerSec: 320 } },
  },
};

const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.href === audioUrl) return route.fulfill({ body: wav, contentType: 'audio/wav', headers: { 'access-control-allow-origin': app } });
      if (url.origin !== app && url.origin !== engine) return route.abort();
      if (url.pathname === `/api/studio-editor/projects/${projectId}/sources`) {
        return route.fulfill({ json: { sources: [{ id: 's1', status: 'ready', url: audioUrl, contentType: 'audio/wav' }] } });
      }
      if (url.pathname !== `/api/studio-editor/projects/${projectId}`) return route.continue();
      if (route.request().method() === 'PUT') {
        const input = route.request().postDataJSON();
        assert.equal(input.expectedRevision, project.revision);
        project = { ...project, ...input, revision: project.revision + 1 };
      }
      return route.fulfill({ json: { project } });
    });
    await page.goto(`${app}/studio/editor/new`);
    const freshSnap = page.frameLocator('iframe[title="Studio Editor"]').getByLabel('Timeline snap', {exact:true});
    await freshSnap.waitFor();
    assert.equal(await freshSnap.inputValue(), '32');
    await page.goto(`${app}/studio/editor/${projectId}`);
    const frame = page.frameLocator('iframe[title="Studio Editor"]');
    const snap = frame.getByLabel('Timeline snap', { exact: true });
    const clip = frame.locator('[data-clip="mc1"]');
    await clip.waitFor();
    await page.getByRole('button', { name: 'Save', exact: true }).waitFor();
    assert.equal(await snap.inputValue(), '4', 'legacy beat snap restores 1/4');
    assert.deepEqual(await snap.locator('option').allTextContents(), ['1/64', '1/32', '1/16', '1/8', '1/4', 'Freeform']);

    const read = () => page.frames().find(f => f.url().startsWith(engine)).evaluate(() => {
      const state = PKAudioEditor.multitrack.getState();
      return { start: state.clips[0].start, bpm: state.beat_bpm, scale: state.px_per_sec };
    });
    async function drag(delta, division, alt = false) {
      if (!(await clip.getAttribute('class')).includes('pk_mt_clip_sel')) await clip.click({ position: { x: 35, y: 30 } });
      const before = await read();
      const rect = await clip.boundingBox();
      assert.ok(rect);
      const x = Math.round(rect.x + 36);
      const y = Math.round(rect.y + 31);
      const raw = before.start + delta / before.scale;
      const step = division ? 240 / before.bpm / division : 0;
      const expected = Math.max(0, step && !alt ? Math.round(raw / step) * step : raw);
      if (alt) await page.keyboard.down('Alt');
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + delta, y, { steps: 3 });
      near((await read()).start, expected);
      const preview = await clip.boundingBox();
      near(preview.x - rect.x, (expected - before.start) * before.scale, 0.03);
      await page.mouse.up();
      if (alt) await page.keyboard.up('Alt');
      near((await read()).start, expected);
      near((await clip.boundingBox()).x, preview.x, 0.03);
      return expected;
    }

    assert.equal((await read()).bpm, 137);
    for (const [i, division] of [64, 32, 16, 8, 4, 0].entries()) {
      const before = await read();
      await snap.selectOption(String(division));
      near((await read()).start, before.start);
      await drag(i % 2 ? -59 : 83, division);
    }
    await snap.selectOption('16');
    await drag(51, 16, true); // Alt does not change the chosen mode.
    const placed = await drag(-42, 16);
    assert.equal(await snap.inputValue(), '16');

    const curve = {voice:'mt1',music:'mt2',db:-12,fade:.15,points:[[0,1],[1,.25],[2,1]]};
    await clip.evaluate((_, ducking) => {
      const mt = PKAudioEditor.multitrack;
      mt.LoadState({...mt.getState(), last_punch:.75, ducking});
    }, curve);
    async function saveAndReload(division, start) {
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.getByText('Saved. Saved projects are kept until you delete them.', { exact: true }).waitFor();
      assert.equal(project.manifest.bpm, 137);
      assert.equal(project.manifest.engine.state.lastPunch, .75);
      assert.deepEqual(project.manifest.engine.state.ducking, curve);
      assert.equal(project.manifest.engine.state.beatDivision, division);
      assert.equal(project.manifest.engine.version, 'audiomass-switchbeats-1.5.0');
      near(project.manifest.tracks[0].clips[0].start, start);
      await page.reload();
      await clip.waitFor();
      const restored = await clip.evaluate(() => PKAudioEditor.multitrack.getState()).then(s => [s.last_punch,s.ducking]);
      assert.deepEqual(restored, [.75,curve]);
      assert.equal(await snap.inputValue(), String(division));
      near((await read()).start, start);
      near((await clip.evaluate(node => parseFloat(node.style.left))) / 320, start, 0.00001);
    }
    await saveAndReload(16, placed);
    await snap.selectOption('0');
    near((await read()).start, placed);
    const freeform = await drag(59, 0);
    await saveAndReload(0, freeform);

    // A file dropped into a lane uses the same leading-edge grid calculation.
    const lane = frame.locator('.pk_mt_lane[data-track="mt2"]');
    for (const division of [16, 0]) {
      await snap.selectOption(String(division));
      const droppedClips = lane.getByText('Dropped clip.wav', { exact: true });
      const count = await droppedClips.count();
      const drop = await lane.evaluate((node, bytes) => {
        const rect = node.getBoundingClientRect();
        const x = Math.round(rect.left + 117);
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([new Uint8Array(bytes)], 'Dropped clip.wav', { type: 'audio/wav' }));
        node.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, dataTransfer }));
        return (x - rect.left) / PKAudioEditor.multitrack.getState().px_per_sec;
      }, [...wav]);
      await droppedClips.nth(count).waitFor();
      const starts = await lane.evaluate(() => PKAudioEditor.multitrack.getState().clips.filter(c => c.track === 'mt2').map(c => c.start));
      const step = 240 / 137 / division;
      near(starts.at(-1), division ? Math.round(drop / step) * step : drop);
    }
    assert.deepEqual(errors, []);
    await require('./visible-snap.cjs')(page, page.frames().find(f => f.url().startsWith(engine)));
    await require('./timeline-transport.cjs')(page, page.frames().find(f => f.url().startsWith(engine)));
    assert.deepEqual(errors, []);
    console.log('PASS Studio route: every snap division at 137 BPM, Freeform, Alt bypass, no mode-switch movement, preview/drop match, lane file drops, and grid/Freeform save/reload.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
