// The local Studio preview and engine per SWITCHBEATS.md. No customer accounts
// or real devices. --baseline also runs against v1.4.2.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const baseline = process.argv.includes('--baseline'), native = process.argv.includes('--native-loop');
const deployed=process.argv.includes('--deployed'), preview='http://127.0.0.1:5194', localEngine='http://127.0.0.1:8787';
const app=deployed?'https://switchbeats.studio':preview, engine=deployed?'https://creator.switchbeats.studio':localEngine;

(async () => {
  const browser = await chromium.launch({headless:true, args:['--mute-audio',
    '--autoplay-policy=no-user-gesture-required','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  try {
    const p = await browser.newPage({viewport:{width:1440,height:1000},serviceWorkers:'block'}), errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    if(deployed) await p.routeWebSocket('**/*',()=>{}); // fixture HMR must not contact the live host
    await p.route('**/*',async r=>{
      const url=new URL(r.request().url());
      if(deployed && url.origin===preview && url.pathname.startsWith('/api/')){
        if(r.request().method()!=='GET' || url.pathname!=='/api/studio-editor') return r.abort();
        const response=await r.fetch();
        return r.fulfill({response,headers:{...response.headers(),'access-control-allow-origin':app}});
      }
      if(deployed && url.origin===app){
        // Serve the real workspace component with fixture identity/API from
        // localhost inside this isolated page only. The public production
        // engine and its postMessage origin checks run unmodified. No network
        // requests are forwarded to the real storefront or project API.
        if(url.pathname.startsWith('/api/') && r.request().method()!=='GET') return r.abort();
        const response=await r.fetch({url:preview+url.pathname+url.search});
        if(url.pathname==='/src/lib/studio-editor-engine.ts'){
          const js=await response.text();assert.ok(js.includes(localEngine));
          return r.fulfill({response,body:js.replaceAll(localEngine,engine)});
        }
        return r.fulfill({response});
      }
      if(url.origin===app || (url.origin===engine && r.request().method()==='GET')) return r.continue();
      return r.abort();
    });
    await p.goto(app+'/studio/editor/new');
    await p.getByRole('button',{name:'Save',exact:true}).waitFor();
    await p.waitForFunction(()=>!document.body.innerText.includes('Starting the editor'));
    let f=p.frames().find(x=>x.url().startsWith(engine+'/'));
    assert.equal(await f.title(),'SwitchBeats Studio Editor');
    await f.waitForFunction(()=>window.PKSwitchBeatsEmbed && PKAudioEditor.multitrack);
    async function instrument() {
      if(!baseline) assert.equal(await f.locator('script[src="multitrack.js?v=1.6.0"]').count(),1);
      await f.evaluate(native=>{
      const mt=PKAudioEditor.multitrack, ctx=mt.GetAudioContext(), sr=ctx.sampleRate;
      const loop=ctx.createDelay(1); // The controlled "headphones → mic" route.
      const input=ctx.createGain();
      loop.connect(input);
      const nativeSource=ctx.createMediaStreamSource.bind(ctx), nativeConnect=AudioNode.prototype.connect;
      const media=new WeakSet();
      window.streams=[];
      navigator.mediaDevices.getUserMedia=async constraints=>{
        const dest=ctx.createMediaStreamDestination();
        if(native) input.connect(dest);
        media.add(dest.stream); window.streams.push(dest.stream); window.lastConstraints=constraints.audio; return dest.stream;
      };
      ctx.createMediaStreamSource=stream=>{
        if(!media.has(stream)) throw Error('Unexpected microphone');
        if(native) return nativeSource(stream);
        // Inject at the device boundary to isolate editor timing from the browser's
        // uncalibrated MediaStream FIFO. Everything downstream is the real recorder.
        const tap=ctx.createGain();input.connect(tap);return tap;
      };
      AudioNode.prototype.connect=function(to,...args){
        if(this instanceof ChannelMergerNode && to===ctx.destination) nativeConnect.call(this,loop);
        return nativeConnect.call(this,to,...args);
      };
      const Worklet=AudioWorkletNode;
      window.AudioWorkletNode=class extends Worklet {constructor(context,name,opts){
        super(context,name,opts);
        if(name==='pk-recorder') window.trace.gateFrame=opts.processorOptions.startFrame;
      }};
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(when,offset,...rest){
        if(this.buffer===window.bed) Object.assign(window.trace,{backingWhen:when,backingOffset:offset});
        return start.call(this,when,offset,...rest);
      };
      window.prepareTake=(spec)=>{
        const {at,punch,ms,division,markers}=spec;
        const b=window.bed=ctx.createBuffer(1,Math.ceil((at+markers.at(-1)+1)*sr),sr);
        const data=b.getChannelData(0);
        // The short pre-punch click must not sneak into a compensated punch.
        if(punch) data.fill(.5,Math.round((at-.030)*sr),Math.round((at-.030)*sr)+8);
        for(const t of markers){const i=Math.round((at+t)*sr);data.fill(.5,i,i+8);}
        window.trace={sr,at,punch,ms,division,markers};
        loop.delayTime.value=ms/1000;
        mt.LoadState({tracks:[{id:'mt1',name:'Synthetic clicks'},{id:'mt2',name:'Synthetic loopback',rec:true}],
          clips:[{id:'mc1',track:'mt1',start:0,in:0,out:b.duration,name:'Timing ruler',buffer:b}],
          cursor:at,marker:at,beat_on:!!division,beat_division:division,beat_bpm:137});
      };
      window.measureTake=()=>{
        const c=mt.getState().clips.find(c=>c.name==='Recording');
        if(!c) return null;
        const data=c.buffer.getChannelData(0), onsets=[];let last=-10000;
        for(let i=0;i<data.length;i++) if(Math.abs(data[i])>.12){
          if(i-last>sr*.007) onsets.push(i); last=i;
        }
        const tr=window.trace;
        return {start:c.start,offset:c.in,frames:data.length,onsets,
          residualMs:tr.markers.map(t=>onsets.length?+((onsets.reduce((a,b)=>Math.abs(b/sr-t)<Math.abs(a/sr-t)?b:a)/sr-t)*1000).toFixed(3):null)};
      };
      window.stopTake=()=>new Promise(r=>{window.trace.stop=ctx.currentTime;mt.RecordStop(()=>r());});
      window.audioInfo=()=>({sr,base:ctx.baseLatency,output:ctx.outputLatency,timestamp:ctx.getOutputTimestamp?.(),constraints:window.lastConstraints});
    },native); }
    await instrument();
    const markers=[.175,.435,1.075,1.435];
    async function take({at,ms,punch=false,division=32,marks=markers,stopAt=marks.at(-1)+.2}){
      await f.evaluate(spec=>prepareTake(spec),{at,punch,ms,division,markers:marks});
      if(punch) await f.getByLabel('Pre-roll').selectOption('1');
      await (punch?f.getByRole('button',{name:'Punch and Roll',exact:true}):f.locator('.pk_transport .icon-rec')).click();
      await f.waitForFunction(()=>PKAudioEditor.multitrack.IsPlaying());
      await f.waitForFunction(t=>PKAudioEditor.multitrack.GetAudioContext().currentTime>=trace.backingWhen+(trace.at-trace.backingOffset)+t,stopAt);
      await f.evaluate(()=>stopTake());
      const result=await f.evaluate(()=>({trace,result:measureTake(),audio:audioInfo()}));
      assert.ok(result.result,'missing recorded take');
      assert.equal(result.result.start,at,'take anchor must not be snapped');
      return result;
    }
    async function show(tag,spec){
      const r=await take(spec);
      const t=r.trace, target=t.backingWhen+t.at-t.backingOffset;
      console.log(tag,JSON.stringify({sr:t.sr,delayMs:t.ms,clipStart:r.result.start,gateMinusPunchFrames:t.gateFrame-Math.round(target*t.sr),
        onsets:r.result.onsets.length,beats:r.result.residualMs,ctxBaseMs:r.audio.base*1000,ctxOutMs:r.audio.output*1000,
        capturedFrames:r.result.frames,stopFrame:Math.round((t.stop-target)*t.sr)}));
      return r;
    }
    const zero=await show('zero added delay, cold',{at:0,ms:0});
    const cold=await show('60 ms, overdub',{at:1.137,ms:60});
    const repeat=await show('60 ms, repeat / Freeform',{at:1.137,ms:60,division:0,marks:[.175,.835,2.375,4.435,6.075]});
    const punch=await show('60 ms, punch',{at:1.137,ms:60,punch:true});
    if(!native) for(const [r,expected] of [[zero,0],[cold,60],[repeat,60],[punch,60]]){
      assert.ok(r.result.residualMs.every(x=>Math.abs(x-expected)<.1),'uncorrected click positions');
      assert.equal(r.trace.gateFrame,Math.round((r.trace.backingWhen+r.trace.at-r.trace.backingOffset)*r.trace.sr));
    }
    async function roundTrip(r) {
      const loaded=await p.evaluate(async origin=>{
        const target=document.querySelector('iframe[title="Studio Editor"]').contentWindow;
        function request(type,payload={}) { return new Promise((resolve,reject)=>{
          const id=crypto.randomUUID(),timer=setTimeout(()=>{window.removeEventListener('message',receive);reject(Error(type+' timeout'));},10000);
          function receive(e){
            if(e.source!==target || e.origin!==origin || e.data.id!==id) return;
            clearTimeout(timer);window.removeEventListener('message',receive);
            if(e.data.payload.ok) resolve(e.data.payload.result); else reject(Error(JSON.stringify(e.data.payload.error)));
          }
          window.addEventListener('message',receive);
          target.postMessage({ns:'switchbeats.studio-editor',v:1,type,id,payload},origin);
        }); }
        const {manifest,newAudio}=await request('snapshot');
        const take=newAudio.find(a=>a.kind==='recording');
        if(!take || take.contentType!=='audio/flac' || String.fromCharCode(...new Uint8Array(take.buffer,0,4))!=='fLaC') throw Error('Expected FLAC take');
        const bindings=newAudio.map(a=>({sourceId:a.sourceId,assetId:crypto.randomUUID()}));
        await request('bind-sources',{bindings});
        manifest.sources=bindings.map(b=>({id:b.sourceId,type:'asset',assetId:b.assetId}));
        return request('load-project',{manifest,sources:newAudio.map(a=>({sourceId:a.sourceId,buffer:a.buffer}))});
      },engine);
      assert.deepEqual(loaded,{missingSourceIds:[],undecodableSourceIds:[]});
      assert.deepEqual(await f.evaluate(()=>measureTake()),r.result,'FLAC save/decode/reopen preserves onset sample indices and clip placement');
      console.log('PASS no codec padding: every click is at the same PCM index after real FLAC bridge round-trip.');
    }
    await roundTrip(punch);
    console.log('input constraints',zero.audio.constraints);
    assert.deepEqual(errors,[]);
    if(baseline) return;
    assert.deepEqual(zero.audio.constraints,{echoCancellation:false,noiseSuppression:false,autoGainControl:false,latency:{ideal:0}});
    const prefsFrame=p.frameLocator('iframe[title="Studio Editor"]');
    const alignment=prefsFrame.getByRole('spinbutton',{name:'Recording alignment (ms)'});
    const correction=prefsFrame.getByRole('switch',{name:'Correct recording delay',exact:true});
    async function openPrefs(){
      await f.getByText('Edit',{exact:true}).click();
      await f.getByText('Audio Preferences',{exact:true}).click();
      await correction.waitFor();
    }
    async function closePrefs(){await f.locator('.sb_devices_modal').getByText('CLOSE',{exact:true}).click();}
    async function reloadStudio(){
      await p.reload();await p.frameLocator('iframe[title="Studio Editor"]').getByLabel('Timeline snap').waitFor();
      await p.getByText('Starting the editor…',{exact:true}).waitFor({state:'hidden'});
      f=p.frames().find(x=>x.url().startsWith(engine+'/'));await instrument();
    }
    async function setAlignment(ms){
      await openPrefs();
      await alignment.fill(String(ms));await alignment.press('Tab');
      assert.equal(await f.evaluate(()=>PKAudioEditor.audioDevices.recordingAlignmentMs()),ms);
      if(process.env.ALIGNMENT_SCREENSHOT && ms===60) {
        await f.locator('.pk_oneup').waitFor({state:'hidden'});
        await alignment.focus();
        await f.locator('.sb_devices_modal').evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
        await f.locator('.sb_devices_modal').screenshot({path:process.env.ALIGNMENT_SCREENSHOT});
      }
      await closePrefs();
    }
    // Empirical native calibration is diagnostic; its FIFO can change on reopen.
    const ms=native?repeat.result.residualMs[2]:60;
    await openPrefs();
    assert.ok(await correction.isChecked());assert.equal(await alignment.inputValue(),'0');
    assert.ok(await correction.evaluate(n=>document.getElementById(n.getAttribute('aria-describedby')).textContent.includes('existing clips')));
    await closePrefs();
    await setAlignment(ms);
    assert.deepEqual(await f.evaluate(()=>measureTake()),punch.result,'changing alignment does not edit a finished take');
    const aligned=await show('calibrated, timeline zero',{at:0,ms:60});
    const punched=await show('calibrated, off-grid punch',{at:1.137,ms:60,punch:true});
    const long=await show('calibrated, Freeform repeat',{at:1.137,ms:60,division:0,marks:[.175,.835,2.375,4.435,6.075]});
    if(!native) {
      for(const r of [aligned,punched,long]){
        assert.equal(r.result.onsets.length,r.trace.markers.length,'no pre-punch bleed');
        assert.ok(r.result.residualMs.every(x=>Math.abs(x)<=1000/r.trace.sr),'within one sample');
        assert.equal(r.trace.gateFrame-Math.round((r.trace.backingWhen+r.trace.at-r.trace.backingOffset)*r.trace.sr),Math.round(ms*r.trace.sr/1000));
        assert.ok(Math.abs(r.result.frames-(r.trace.stop-(r.trace.backingWhen+r.trace.at-r.trace.backingOffset))*r.trace.sr)<=128,'preserve end of performance');
      }
      await roundTrip(long);
      await openPrefs();
      await correction.focus();await correction.press('Space');
      assert.equal(await correction.isChecked(),false);assert.equal(await alignment.inputValue(),'60');assert.ok(await alignment.isDisabled());
      assert.deepEqual(await f.evaluate(()=>measureTake()),long.result,'OFF never moves an existing take');
      await closePrefs();
      await reloadStudio();
      for(const punch of [false,true]){
        const bypass=await show('persisted OFF: '+(punch?'punch':'Full mix'),{at:1.137,ms:60,punch});
        assert.ok(bypass.result.residualMs.every(x=>Math.abs(x-60)<.1));
      }
      await openPrefs();assert.equal(await correction.isChecked(),false);assert.equal(await alignment.inputValue(),'60');
      await correction.check();assert.equal(await alignment.inputValue(),'60');await closePrefs();
      await reloadStudio();
      for(const punch of [false,true]){
        const restored=await show('persisted ON: '+(punch?'punch':'Full mix'),{at:1.137,ms:60,punch});
        assert.ok(restored.result.residualMs.every(x=>Math.abs(x)<=1000/restored.trace.sr));
      }
      // The last click has been rendered but is still in the simulated input
      // pipeline when Stop is pressed. The calibrated recorder must not lose it.
      await setAlignment(400);
      const tail=await show('calibrated, stop with last click in flight',{at:0,ms:400,marks:[.2,.6,1.0],stopAt:1.01});
      const stopSeconds=tail.trace.stop-tail.trace.backingWhen;
      assert.ok(stopSeconds>1 && stopSeconds<1.4,'last click is in flight at Stop');
      assert.equal(tail.result.onsets.length,3);
      assert.ok(tail.result.residualMs.every(x=>Math.abs(x)<=1000/tail.trace.sr));
      // Record immediately after a punch; stop before any compensated frames
      // have arrived. Valid short performances must survive that short drain.
      const short=await show('calibrated take shorter than the route delay',{at:1.137,ms:400,punch:true,marks:[.025],stopAt:.10});
      assert.ok(short.result.frames<.4*short.trace.sr && short.result.frames>0);
      assert.deepEqual(short.result.onsets,[Math.round(.025*short.trace.sr)]);
      await f.getByRole('button',{name:'Punch Again'}).click();
      await f.waitForFunction(()=>PKAudioEditor.multitrack.IsPlaying());
      // Stop *during pre-roll*: neither a new take nor any audio from before the punch.
      await f.evaluate(()=>stopTake());
      assert.equal(await f.evaluate(()=>PKAudioEditor.multitrack.getState().clips.length),2);
      // A project replacement during a pending drain must never attach the old take.
      await f.evaluate(()=>prepareTake({at:1,ms:400,punch:false,division:32,markers:[.15]}));
      await f.locator('.pk_transport .icon-rec').click();
      await f.waitForFunction(()=>PKAudioEditor.multitrack.GetCursor()>1.2);
      await f.evaluate(()=>{const mt=PKAudioEditor.multitrack;mt.RecordStop();mt.LoadState({tracks:[{id:'mt1',name:'Next synthetic project'}],clips:[]});});
      await f.waitForFunction(()=>!PKAudioEditor.multitrack.IsRecording());
      assert.equal(await f.evaluate(()=>PKAudioEditor.multitrack.getState().clips.length),0);
      // An isolated recording is not referenced to a backing playback route.
      await f.getByLabel('Playback while recording').selectOption('isolated');
      await f.evaluate(()=>prepareTake({at:1.137,ms:60,punch:false,division:32,markers:[.175]}));
      await f.locator('.pk_transport .icon-rec').click();
      await f.waitForFunction(()=>PKAudioEditor.multitrack.GetCursor()>1.5);
      await f.evaluate(()=>stopTake());
      assert.equal(await f.evaluate(()=>trace.backingWhen),undefined);
      assert.ok(await f.evaluate(()=>measureTake().frames>10000),'isolated take is not delayed by the 400 ms preference');
    }
    assert.ok(await f.evaluate(()=>streams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))),'all test microphone tracks released');
    assert.equal(await p.locator('vite-error-overlay').count(),0);assert.deepEqual(errors,[]);
    console.log('PASS recording alignment, clip anchors, PCM timing and mic cleanup in the embedded Studio route.');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
