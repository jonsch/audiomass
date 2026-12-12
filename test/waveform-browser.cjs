// Exercise the same postMessage/catalog decode path as Import from Library.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const {openStudio,engine} = require('./studio-sandbox.cjs');
const baseline = process.argv.includes('--baseline');

(async () => {
  const browser = await chromium.launch({headless:true,args:['--mute-audio']});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:960},deviceScaleFactor:2,serviceWorkers:'block'});
    const errors = [];
    page.on('pageerror',e => errors.push(e.message));
    const frame = await openStudio(page);
    const sr = await frame.evaluate(() => PKAudioEditor.multitrack.GetAudioContext().sampleRate);
    await page.evaluate(async ({sr,engine}) => {
      const frames=sr*150, buffer=new ArrayBuffer(44+frames*4), view=new DataView(buffer);
      const text=(i,s)=>[...s].forEach((c,j)=>view.setUint8(i+j,c.charCodeAt(0)));
      const u16=(i,n)=>view.setUint16(i,n,true), u32=(i,n)=>view.setUint32(i,n,true);
      text(0,'RIFF');u32(4,buffer.byteLength-8);text(8,'WAVEfmt ');u32(16,16);u16(20,1);
      u16(22,2);u32(24,sr);u32(28,sr*4);u16(32,4);u16(34,16);text(36,'data');u32(40,frames*4);
      const pcm=new Int16Array(buffer,44);
      for(let i=0;i<frames;i++){
        const t=i/sr, beat=t%.5, subdivision=t%.125;
        const amp=.095+.47*Math.exp(-beat*22)+.21*Math.exp(-subdivision*87);
        pcm[2*i]=Math.round(32767*amp*Math.sin(i*.039));
        pcm[2*i+1]=Math.round(32767*amp*Math.cos(i*.041));
      }
      // An isolated right-channel transient between coarse cache boundaries.
      for(const second of [2,75,148]) pcm[2*(second*sr+Math.round(sr*.319)+7)+1]=32766;
      const target=document.querySelector('iframe[title="Studio Editor"]').contentWindow;
      await new Promise((resolve,reject)=>{
        const id=crypto.randomUUID(), timeout=setTimeout(()=>reject(Error('import timeout')),15000);
        function receive(e) {
          if(e.source!==target || e.origin!==engine || e.data.id!==id) return;
          clearTimeout(timeout);window.removeEventListener('message',receive);
          if(e.data.payload.ok) resolve();else reject(Error(JSON.stringify(e.data.payload.error)));
        }
        window.addEventListener('message',receive);
        target.postMessage({ns:'switchbeats.studio-editor',v:1,type:'add-audio',id,
          payload:{buffer,name:'Midnight keys · Synthetic stereo',source:{type:'catalog',productId:'midnight-keys',assetId:'master',version:1}}},engine,[buffer]);
      });
    },{sr,engine});
    const settle=()=>frame.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    await frame.evaluate(()=>{
      const mt=PKAudioEditor.multitrack, st=mt.getState();
      mt.LoadState({...st,selected_clip:st.clips[0].id,px_per_sec:86,beat_on:true,beat_division:32,beat_bpm:120});
    });
    await settle();
    const main=frame.locator('.pk_mt_main');
    if(process.env.WAVE_SCREENSHOT){
      const {x,y,width}=await main.boundingBox();
      await page.screenshot({path:process.env.WAVE_SCREENSHOT,clip:{x,y,width:Math.min(width,850),height:120}});
    }
    async function measure(second) {
      return frame.evaluate(second=>{
        const mt=PKAudioEditor.multitrack, state=mt.getState(), c=state.clips[0], sr=c.buffer.sampleRate;
        const cv=document.querySelector('.pk_mt_clip canvas'), rect=cv.getBoundingClientRect();
        const main=document.querySelector('.pk_mt_main'), parent=cv.parentNode.getBoundingClientRect();
        const time=second+(Math.round(sr*.319)+7)/sr;
        const cssX=parent.left+1+(time-c.in)*state.px_per_sec-rect.left;
        const x=Math.floor(cssX*cv.width/rect.width);
        const row=cv.getContext('2d').getImageData(x-3,3,7,1).data;
        const hits=Array.from({length:7},(_,i)=>row[i*4+1]>120?i-3:null).filter(v=>v!==null);
        return {width:cv.width,css:rect.width,clip:parent.width,view:main.clientWidth,ratio:devicePixelRatio,
          step:state.px_per_sec,scroll:main.scrollLeft,hits,source:c.buffer.getChannelData(1)[Math.round(time*sr)]};
      },second);
    }
    const initial=await measure(2);
    console.log('150 s stereo import:', initial);
    if(baseline) return;
    const check = m => {
      assert.ok(m.width<=Math.ceil((m.view+1024)*m.ratio),'raster bounded by viewport + overscan');
      assert.ok(Math.abs(m.width-m.css*m.ratio)<1.1,'device-pixel raster');
      assert.ok(m.source>.99,'master is unchanged');
      assert.ok(m.hits.length===1 && Math.abs(m.hits[0])<=1,'single-sample stereo spike occupies the correct pixel');
    };
    check(initial);
    const cdp=await page.context().newCDPSession(page);
    for (const scale of [1,2]) {
      await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:scale,mobile:false});
      await frame.waitForFunction(n=>{
        const c=document.querySelector('.pk_mt_clip canvas');
        return devicePixelRatio===n && Math.abs(c.width-n*c.getBoundingClientRect().width)<1.1;
      },scale,{timeout:4000});
      await settle();check(await measure(2));
    }
    for(const sec of [75,148,2]){
      await main.evaluate((el,sec)=>el.scrollLeft=sec*86-115,sec);
      await settle();check(await measure(sec));
    }
    await frame.evaluate(()=>{
      const mt=PKAudioEditor.multitrack, st=mt.getState();
      Object.assign(st.clips[0],{in:1.125,out:145,fi:.3,fo:.4});
      mt.LoadState({...st,px_per_sec:640});
      document.querySelector('.pk_mt_main').scrollLeft=350;
    });
    await settle();check(await measure(2));
    await page.setViewportSize({width:910,height:850});
    await frame.waitForFunction(()=>document.querySelector('.pk_mt_main').clientWidth<900);
    await settle();check(await measure(2));
    const metrics=await frame.evaluate(async()=>{
      const main=document.querySelector('.pk_mt_main'), elapsed=[];
      for(let n=0;n<16;n++){
        const t=performance.now();main.scrollLeft=n*3120;
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        elapsed.push(Math.round(performance.now()-t));
      }
      return {twoFrameMedianMs:elapsed.sort((a,b)=>a-b)[8],lastRaster:document.querySelector('.pk_mt_clip canvas').width};
    });
    console.log('16 scroll jumps:',metrics);
    const short = await frame.evaluate(()=>{
      const mt=PKAudioEditor.multitrack, b=mt.GetAudioContext().createBuffer(2,48000,48000);
      b.getChannelData(1)[7201]=1;
      b.getChannelData(0)[9640]=1; // not inside the trimmed clip
      document.querySelector('.pk_mt_main').scrollLeft=0;
      mt.LoadState({tracks:[{id:'mt1',name:'Short'}],px_per_sec:20,
        clips:[{id:'mc1',track:'mt1',start:0,in:0,out:.2001,buffer:b}]});
      const cv=document.querySelector('.pk_mt_clip canvas');
      const row=cv.getContext('2d').getImageData(0,1,cv.width,1).data;
      return Array.from({length:cv.width},(_,i)=>row[i*4+1]>120?i:null).filter(x=>x!==null);
    });
    assert.deepEqual(short,[6],'short clip uses timeline scale, not minimum hit width or post-trim audio');
    assert.deepEqual(errors,[]);
    console.log('PASS stereo transients, trim, scroll, resize, zoom and HiDPI');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
