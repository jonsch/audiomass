// Exercise focus and physical pointer geometry inside the cross-origin editor.
const assert = require('node:assert/strict');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const {openStudio,engine} = require('./studio-sandbox.cjs');
const {installFixture} = require('./recording-calibration-browser.cjs');

(async () => {
  const browser = await chromium.launch({headless:true,args:['--mute-audio','--autoplay-policy=no-user-gesture-required',
    '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:1000},deviceScaleFactor:2,serviceWorkers:'block'});
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror',e => errors.push(e.message));
    const frame = await openStudio(page);
    await frame.evaluate(installFixture);
    const before = await frame.evaluate(() => cal.state());
    const menu = async (name, item) => {
      await frame.getByText(name,{exact:true}).click();
      await frame.getByText(item).first().click();
    };
    await menu('Edit','Audio Preferences');
    const launch = frame.getByRole('button',{name:'Calibrate recording delay',exact:true});
    await launch.click();
    const dialog = frame.getByRole('dialog',{name:'Calibrate recording delay'});
    const button = name => dialog.getByRole('button',{name,exact:true});
    const slider = dialog.getByRole('slider');
    const focused = el => el.evaluate(e => document.activeElement === e);
    const capture = async (locator,name) => {
      if (process.env.STUDIO_EVIDENCE) await locator.screenshot({path:process.env.STUDIO_EVIDENCE+'/studio-v160-'+name+'.png'});
    };
    assert.ok(await focused(button('Record scratch vocal')));
    await page.keyboard.press('Enter');
    await button('Record again').waitFor();
    const rect = await dialog.locator('.sb_voice canvas').boundingBox();
    const x = Math.floor(rect.x + rect.width / 2), y = Math.floor(rect.y + rect.height / 2);
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x - 22,y,{steps:6});
    await page.mouse.up();
    const drag = Math.round(22 * 4000 / rect.width);
    assert.equal(await slider.inputValue(),String(drag));
    await button('Earlier').click();
    assert.equal(await slider.inputValue(),String(drag + 5));
    await button('Later').click();
    assert.equal(await slider.inputValue(),String(drag));
    await slider.press('ArrowLeft');
    await slider.press('Shift+ArrowRight');
    assert.equal(await slider.inputValue(),String(drag - 9));
    await slider.fill('87');
    await button('Play loop').click();
    await frame.waitForFunction(() => cal.ctx.currentTime >= cal.starts.at(-1).when + 1.5);
    await capture(dialog,'calibration');
    await page.setViewportSize({width:390,height:844});
    await frame.waitForFunction(() => window.innerWidth < 390);
    await capture(dialog,'narrow');
    assert.ok(await dialog.evaluate(e => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().right <= innerWidth));
    assert.equal(await slider.inputValue(),'87');
    await page.getByRole('button',{name:'Save',exact:true}).focus();
    await button('Play loop').waitFor();
    await frame.waitForFunction(() => cal.starts.every(s => s.ended));
    await slider.press('Escape');
    await dialog.waitFor({state:'hidden'});
    assert.ok(await focused(launch));
    assert.equal(await frame.evaluate(() => PKAudioEditor.audioDevices.recordingAlignmentMs()),0);
    await page.setViewportSize({width:1440,height:1000});
    await frame.waitForFunction(() => window.innerWidth > 1200);
    await frame.locator('.sb_devices_modal').getByText('CLOSE',{exact:true}).click();
    assert.deepEqual(await frame.evaluate(() => cal.edits),[]);
    assert.equal(await frame.evaluate(() => cal.state()),before);
    console.log('PASS mouse, 1/5/10 ms, responsive dialog, blur, Escape, focus and discard',drag);
    const keys = frame.getByRole('dialog',{name:'Keyboard shortcuts'});
    await menu('Help','Keyboard shortcuts');
    await keys.waitFor();
    await capture(keys,'shortcuts');
    await page.keyboard.press('r');
    await page.keyboard.press('Escape');
    await keys.waitFor({state:'hidden'});
    assert.equal(await frame.evaluate(() => cal.requests.length),1);
    await page.keyboard.press('Shift+Slash');
    await keys.getByRole('button',{name:'Done'}).click();
    const view = () => frame.evaluate(() => {
      const main = document.querySelector('.pk_mt_main'), s = PKAudioEditor.multitrack.getState();
      return {pps:s.px_per_sec, cursor:s.cursor, snap:s.beat_division, left:main.scrollLeft, width:main.clientWidth};
    });
    await frame.evaluate(() => {
      const mt = PKAudioEditor.multitrack;
      mt.LoadState({...mt.getState(),selected_clip:'mc1',px_per_sec:370});
    });
    await page.keyboard.press('f');
    const clip = await view();
    assert.ok(Math.abs(clip.pps * 8 - .9 * clip.width) < 1,JSON.stringify(clip));
    await frame.evaluate(() => {
      PKAudioEditor.fireEvent('RequestRegionSet',2,5);
      PKAudioEditor.fireEvent('RequestSetLoop');
    });
    const region = await view();
    await menu('View','Fit Selection');
    const zoom = await view();
    assert.ok(Math.abs(zoom.pps * 3 - .9 * zoom.width) < 1,JSON.stringify(zoom));
    assert.ok(Math.abs(zoom.left + zoom.width / 2 - zoom.pps * 3.5) < 1);
    assert.equal(zoom.cursor,region.cursor);
    assert.equal(zoom.snap,32);
    await frame.evaluate(() => PKAudioEditor.fireEvent('RequestDeselect'));
    await page.keyboard.press('f');
    assert.equal((await view()).pps,zoom.pps);
    assert.deepEqual(errors,[]);
    console.log('PASS shortcuts, clip and loop fit, centering, empty selection',engine,zoom);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
