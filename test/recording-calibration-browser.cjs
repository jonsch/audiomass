// Local Studio preview + engine per SWITCHBEATS.md. No account, project API or hardware.
// --44100 exercises the same workflow at a non-integer number of frames per ms.
const assert = require('node:assert/strict');

function installFixture() {
  const editor = PKAudioEditor, mt = editor.multitrack, ctx = mt.GetAudioContext(), sr = ctx.sampleRate;
  // Keep the synthetic mic producing silence through the delayed end of capture.
  const beat = ctx.createBuffer(1, 8 * sr, sr), vocal = ctx.createBuffer(1, 5 * sr, sr);
  const music = beat.getChannelData(0), voice = vocal.getChannelData(0), tau = 2 * Math.PI;
  const cursor = 1.137, delay = Math.round(.087 * sr);
  // Synthetic percussion and distinct syllable envelopes. No fixture audio on disk.
  let seed = 42;
  for (let i = 0; i < music.length; ++i) {
    const t = i / sr, x = (t + 2 - cursor) % 2, kick = x % .5, hat = x % .125;
    const noise = (seed = seed * 16807 % 2147483647) / 1073741824 - 1;
    const bass = .55 * Math.sin(tau * (48 * kick + 1 - Math.exp(-45 * kick))) * Math.exp(-17 * kick);
    const snare = x % 1 >= .5 ? .32 * noise * Math.exp(-26 * kick) : 0;
    music[i] = bass + snare + .17 * noise * Math.exp(-85 * hat)
      + .09 * Math.sin(tau * (x < 1 ? 110 : 165) * t) * Math.exp(-6 * (x % .25));
  }
  for (const [start, length, pitch] of [[.125,.27,145],[.415,.13,170],[.625,.27,152],[.98,.4,129],
    [1.62,.16,162],[1.81,.34,143],[2.32,.29,138],[2.66,.15,168],[2.835,.33,159],[3.36,.25,140],[3.65,.34,132]]) {
    for (let i = 0; i < length * sr; ++i) {
      const t = i / sr, phase = tau * (pitch * t - 23 * t * t);
      voice[Math.round(start * sr) + i] = (.4 * Math.sin(phase) + .13 * Math.sin(2 * phase) + .09 * Math.sin(5 * phase))
        * Math.min(1, 100 * t) * Math.pow(1 - t / length, .7) * (.82 + .18 * Math.sin(t * 58));
    }
  }
  mt.LoadState({tracks:[{id:'mt1',name:'Backing track',vol:.85},{id:'mt2',name:'Lead vocal',rec:true}],
    clips:[{id:'mc1',name:'Night shift',track:'mt1',start:0,in:0,out:8,buffer:beat}],
    cursor,marker:cursor,selected_track:'mt2',beat_on:true,beat_division:32,beat_bpm:120});
  const expected = mt.Mixdown([cursor, cursor + 4]).getChannelData(0);
  const cal = window.cal = {streams:[],requests:[],starts:[],edits:[],ctx,delay,voice,mode:'normal'};
  const original = music.slice();
  cal.state = () => {
    const state = mt.getState();
    if (state.clips[0]?.buffer !== beat || !music.every((sample, i) => sample === original[i]))
      throw Error('Project audio changed');
    return JSON.stringify(state);
  };
  for (const event of ['StateRequestPush', 'StateRequestClearAll', 'DidUpdateMultitrack'])
    editor.listenFor(event, () => cal.edits.push(event));
  navigator.mediaDevices.enumerateDevices = async () => [
    {kind:'audioinput',deviceId:'studio-input',label:'Studio mic'},
    {kind:'audiooutput',deviceId:'studio-output',label:'Studio headphones'},
  ];
  ctx.setSinkId = async id => { cal.sink = id; };
  navigator.mediaDevices.getUserMedia = async constraints => {
    cal.requests.push(constraints.audio);
    if (cal.mode === 'denied') throw new DOMException('Microphone permission denied.', 'NotAllowedError');
    if (cal.mode === 'pending') await new Promise(resolve => { cal.resolve = resolve; });
    const stream = ctx.createMediaStreamDestination().stream;
    cal.streams.push(stream);
    return stream;
  };
  // Inject at the mic boundary, bypassing variable MediaStream buffering only.
  // The actual recorder, worklet, mixdown and audition still run in the iframe.
  let mic;
  ctx.createMediaStreamSource = stream => {
    if (!cal.streams.includes(stream)) throw Error('Unexpected microphone');
    mic = ctx.createBufferSource();
    mic.buffer = vocal;
    return mic;
  };
  // Tap the actual destination graph. Capture a known window on the same sample
  // clock, then compare rendered PCM with the expected beat + delayed syllables.
  const tap = ctx.createGain(), connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function(destination, ...args) {
    if (destination === ctx.destination) connect.call(this,tap);
    return connect.call(this,destination,...args);
  };
  cal.rendered = ms => new Promise((resolve,reject) => {
    const anchor = Math.round(cal.starts.find(s => s.node.loop).when * sr);
    const from = Math.round((ctx.currentTime + .08) * sr);
    const meter = new AudioWorkletNode(ctx,'pk-recorder',{processorOptions:{size:16384,startFrame:from}});
    const mute = ctx.createGain();
    mute.gain.value = 0;
    tap.connect(meter); meter.connect(mute); connect.call(mute,ctx.destination);
    const timer = setTimeout(() => reject(Error('No rendered loop audio')),3000);
    meter.port.onmessage = ({data}) => {
      clearTimeout(timer);
      meter.port.onmessage = null; meter.port.postMessage(0);
      tap.disconnect(meter); meter.disconnect(); mute.disconnect();
      let cross = 0, measured = 0, target = 0;
      for (let i = 0; i < data.length; i++) {
        const index = (from + i - anchor) % expected.length;
        const sample = expected[index] + (voice[index + Math.round(ms * sr / 1000) - delay] || 0);
        cross += data[i] * sample; measured += data[i] ** 2; target += sample ** 2;
      }
      resolve(cross / Math.sqrt(measured * target));
    };
  });
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function(when, offset = 0, ...rest) {
    const entry = {node:this,when,offset,ended:false};
    cal.starts.push(entry);
    this.addEventListener('ended', () => { entry.ended = true; });
    if (!this.loop && mic) {
      entry.lead = when - ctx.currentTime;
      entry.matchesBeat = this.buffer.getChannelData(0).every((v,i) => v === expected[i]);
      start.call(mic, (Math.round(when * sr) + delay) / sr);
      mic = null;
    }
    return start.call(this, when, offset, ...rest);
  };
  cal.released = () => !editor.rec.isBusy() && cal.streams.every(s => s.getTracks().every(t => t.readyState === 'ended'));
}

module.exports = {installFixture};

async function run() {
  const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const {openStudio,engine} = require('./studio-sandbox.cjs');
  const browser = await chromium.launch({headless:true, executablePath:process.env.CHROMIUM_PATH,
    args:['--mute-audio','--autoplay-policy=no-user-gesture-required','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:1000},serviceWorkers:'block'});
    if (process.argv.includes('--44100')) await page.addInitScript(() => {
      window.AudioContext = class extends AudioContext {
        constructor(options) { super({...options,sampleRate:44100}); }
      };
    });
    const errors = [], writes = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    page.on('request', req => {
      if (req.method() !== 'GET') writes.push([req.method(),new URL(req.url()).pathname]);
    });
    const frame = await openStudio(page);
    assert.equal(new URL(page.url()).pathname,'/studio/editor/new');
    assert.match(await page.title(),/Studio Editor/);
    assert.equal(await frame.title(),'SwitchBeats Studio Editor');
    await frame.evaluate(installFixture);
    if (process.argv.includes('--44100')) assert.equal(await frame.evaluate(() => cal.ctx.sampleRate),44100);
    const before = await frame.evaluate(() => cal.state());
    const dialog = frame.getByRole('dialog',{name:'Calibrate recording delay',exact:true});
    const button = name => dialog.getByRole('button',{name,exact:true});
    const launch = frame.getByRole('button',{name:'Calibrate recording delay',exact:true});
    const slider = dialog.getByRole('slider',{name:'Recording alignment (ms)',exact:true});
    const input = frame.getByLabel('Recording input (next take)');
    const output = frame.getByLabel('Playback output',{exact:true});
    const manual = frame.locator('.sb_devices_modal').getByRole('spinbutton',{name:'Recording alignment (ms)'});
    const record = button('Record scratch vocal'), play = button('Play loop'), save = button('OK');
    const correction = frame.getByRole('switch',{name:'Correct recording delay',exact:true});
    function previewGate(type='prepare-sample-preview') {
      return page.evaluate(({origin,type}) => new Promise((resolve,reject) => {
        const target = document.querySelector('iframe[title="Studio Editor"]').contentWindow;
        const id = crypto.randomUUID(), timeout = setTimeout(() => reject(Error('No bridge reply')),3000);
        window.addEventListener('message',function receive(event) {
          if (event.origin !== origin || event.source !== target || event.data.id !== id) return;
          clearTimeout(timeout); window.removeEventListener('message',receive);
          resolve(event.data.payload.ok ? 'ok' : event.data.payload.error.code);
        });
        target.postMessage({ns:'switchbeats.studio-editor',v:1,id,type},origin);
      }),{origin:engine,type});
    }
    async function open() {
      await launch.click();
      await dialog.waitFor();
      assert.ok(await save.isDisabled() && await play.isDisabled(),'No scratch take on open');
    }
    async function closed() {
      await dialog.waitFor({state:'hidden'});
      await launch.waitFor();
      await frame.waitForFunction(() => cal.released() && cal.starts.every(s => s.ended), null, {timeout:2500});
      assert.equal(await frame.evaluate(() => cal.state()),before,'No clip, cursor, snap or track changes');
      assert.deepEqual(await frame.evaluate(() => cal.edits),[],'No undo or project dirty events');
    }
    async function start() {
      const count = await frame.evaluate(() => cal.starts.length);
      await record.click();
      await frame.waitForFunction(n => cal.starts.length > n, count);
      assert.ok(await save.isDisabled() && await play.isDisabled(),'Cannot save or audition during capture');
    }
    async function checkLoop(ms) {
      await frame.waitForFunction(value => {
        const last = cal.starts.at(-1);
        return last.node.loop && Math.abs(last.node.loopStart * 1000 - value) < .1 && last.when < cal.ctx.currentTime;
      },ms,{timeout:2500});
      const proof = await frame.evaluate(() => {
        const beat = cal.starts.find(e => e.node.loop && e.node.buffer.numberOfChannels === 2);
        const vocal = cal.starts.at(-1), node = vocal.node, sr = cal.ctx.sampleRate;
        const raw = node.buffer.getChannelData(0);
        const phase = (vocal.when - beat.when) % 4;
        return {
          rawMatches:raw.length >= 4.5 * sr && raw.every((v,i) => v === (cal.voice[i - cal.delay] || 0)),
          beatLoops:cal.starts.filter(e => e.node.loop && e.node.buffer.numberOfChannels === 2).length,
          sync:(vocal.offset - node.loopStart - phase) * sr,
          loop:node.loop && !vocal.ended && !beat.ended,
          adjustment:node.loopStart * sr, duration:node.loopEnd - node.loopStart, sr,
        };
      });
      assert.ok(proof.rawMatches,'The raw take is precisely the delayed vocal, without backing or prior correction');
      assert.equal(proof.beatLoops,1,'A/B does not restart the beat');
      assert.ok(proof.loop && Math.abs(proof.sync) <= 1,'Vocal and beat must remain in phase to one sample');
      assert.ok(Math.abs(proof.duration - 4) < 1 / proof.sr,'Vocal loop has the exact beat duration');
      assert.equal(Math.round(proof.adjustment),Math.round(ms * proof.sr / 1000));
      const correlation = await frame.evaluate(value => cal.rendered(value),ms);
      assert.ok(correlation > .999,'Rendered beat and vocal must match the selected timing; correlation ' + correlation);
      console.log('PASS loop at',ms,'ms,',proof.sr,'Hz, phase error',proof.sync.toFixed(3),'frames, rendered correlation',correlation.toFixed(5));
    }
    await frame.getByText('Edit',{exact:true}).click();
    await frame.getByText('Audio Preferences',{exact:true}).click();
    await input.selectOption('studio-input');
    await output.selectOption('studio-output');
    await frame.waitForFunction(() => PKAudioEditor.audioDevices.outputId === 'studio-output');
    await manual.fill('23');
    await manual.press('Tab');
    await correction.uncheck();
    assert.ok(await manual.isDisabled() && await launch.isDisabled());
    await correction.check();
    await open();
    assert.equal(await frame.evaluate(() => cal.requests.length),0,'No passive microphone access');
    assert.equal(await previewGate(),'recording_active','The Library cannot start playback in calibration');
    assert.equal(await previewGate('add-audio'),'recording_active','No import while calibrating');
    await start();
    const capture = await frame.evaluate(() => ({
      lead:cal.starts[0].lead, matchesBeat:cal.starts[0].matchesBeat, duration:cal.starts[0].node.buffer.duration,
      sink:cal.sink, constraints:cal.requests[0],
    }));
    assert.ok(capture.lead >= .85 && capture.matchesBeat && capture.duration === 4,'Count-in and four seconds from playhead');
    assert.equal(capture.sink,'studio-output');
    assert.deepEqual(capture.constraints,{deviceId:{exact:'studio-input'},echoCancellation:false,
      noiseSuppression:false,autoGainControl:false,latency:{ideal:0}});
    await button('Record again').waitFor();
    assert.ok(await frame.evaluate(() => cal.released() && cal.starts.length === 1),'No auto-monitoring after record');
    assert.ok(await play.isEnabled() && await save.isEnabled());
    assert.equal(await slider.inputValue(),'23');
    await slider.fill('87');
    await play.click();
    await checkLoop(87);
    assert.equal(await previewGate(),'recording_active');
    await button('Original').click();
    await checkLoop(0);
    assert.equal(await slider.inputValue(),'87','A/B keeps the draft');
    await button('Adjusted').click();
    await checkLoop(87);
    await button('Original').click();
    await slider.fill('92');
    await checkLoop(92);
    await slider.fill('500');
    await checkLoop(500);
    // Prove wrap-around (including delayed audio at the end of the take) before
    // changing phase again on the next pass. The backing must still be continuous.
    await frame.waitForFunction(() => cal.ctx.currentTime >= cal.starts.find(s => s.node.loop).when + 4);
    await checkLoop(500);
    await slider.fill('87');
    await checkLoop(87);
    await button('Stop loop').click();
    await frame.waitForFunction(() => cal.starts.every(s => s.ended));
    assert.equal(await frame.evaluate(() => PKAudioEditor.audioDevices.recordingAlignmentMs()),23,'Audition does not save');
    await play.click();
    await save.click();
    await closed();
    assert.equal(await previewGate(),'ok','The Library can preview again after calibration');
    assert.equal(await manual.inputValue(),'87');
    const saved = await frame.evaluate(() => localStorage.getItem('sb_recording_alignment_v1'));
    assert.deepEqual(JSON.parse(saved),{enabled:true,calibration:{input:'studio-input',output:'studio-output',ms:87}});
    await output.selectOption('');
    await frame.waitForFunction(() => PKAudioEditor.audioDevices.outputId === '');
    assert.equal(await manual.inputValue(),'0','A new route starts uncalibrated');
    await output.selectOption('studio-output');
    await frame.waitForFunction(() => PKAudioEditor.audioDevices.outputId === 'studio-output');
    assert.equal(await manual.inputValue(),'87','Returning to the calibrated route restores it');
    console.log('PASS capture, explicit 87 ms save, scratch release and exact route matching');

    await open();
    await start();
    await dialog.getByText(/Get ready/).waitFor();
    await frame.waitForFunction(() => cal.ctx.currentTime >= cal.starts.at(-1).when + .2);
    await dialog.getByText(/Recording scratch vocal/).waitFor();
    await button('Cancel').click();
    await closed();
    await open();
    await frame.evaluate(() => { cal.mode = 'pending'; });
    await record.click();
    await frame.waitForFunction(() => !!cal.resolve);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    const streams = await frame.evaluate(() => { cal.resolve(); return cal.streams.length; });
    await frame.waitForFunction(n => cal.streams.length > n,streams);
    await closed();
    await open();
    await frame.evaluate(() => { cal.mode = 'denied'; });
    await record.click();
    await dialog.getByText(/permission denied/i).waitFor();
    assert.ok(await record.isEnabled() && await save.isDisabled());
    await frame.evaluate(() => { cal.mode = 'normal'; });
    await start();
    await frame.evaluate(() => {
      const track = cal.streams.at(-1).getAudioTracks()[0];
      track.stop(); track.dispatchEvent(new Event('ended'));
    });
    await frame.waitForFunction(() => cal.released(),null,{timeout:2000});
    await dialog.getByText(/microphone disconnected/i).waitFor();
    assert.ok(await save.isDisabled());
    await button('Cancel').click();
    await closed();
    await open();
    await start();
    await button('Cancel recording').click();
    await frame.waitForFunction(() => cal.released(),null,{timeout:2000});
    assert.ok(await record.isEnabled() && await save.isDisabled());
    await start();
    await button('Close').click();
    await closed();
    await open();
    await start();
    await button('Record again').waitFor();
    await slider.fill('157');
    await play.click();
    await frame.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange')));
    await frame.waitForFunction(() => cal.starts.every(s => s.ended),null,{timeout:2000});
    assert.ok(await save.isDisabled() && await play.isDisabled(),'A route change invalidates the scratch take');
    await button('Cancel').click();
    await closed();
    assert.equal(await frame.evaluate(() => localStorage.getItem('sb_recording_alignment_v1')),saved);
    assert.equal(await manual.inputValue(),'87');
    await frame.locator('.sb_devices_modal').getByText('CLOSE',{exact:true}).click();
    const micCount = await frame.evaluate(() => {
      PKAudioEditor.multitrack.LoadState({tracks:[{id:'mt1',name:'Empty'}],clips:[]});
      return cal.requests.length;
    });
    await frame.getByText('Edit',{exact:true}).click();
    await frame.getByText('Audio Preferences',{exact:true}).click();
    await open();
    await dialog.getByRole('status').filter({hasText:/audible part of your beat/}).waitFor();
    assert.ok(await record.isDisabled(),'Empty project must not open the mic');
    assert.equal(await frame.evaluate(() => cal.requests.length),micCount);
    await button('Cancel').click();
    assert.deepEqual(writes,[]);
    assert.deepEqual(errors,[]);
    assert.equal(await page.locator('vite-error-overlay').count(),0);
    console.log('PASS Cancel, late permission, denial, mic disconnect, route change; no project/audio/undo/network writes');
  } finally { await browser.close(); }
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
