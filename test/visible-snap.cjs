// Test the painted canvas, independently of the editor's grid math.
const assert = require('node:assert/strict');
module.exports = async function visibleSnap(page, frame) {
  await frame.evaluate(() => {
    const mt = PKAudioEditor.multitrack;
    const buffer = mt.GetAudioContext().createBuffer(1, 120 * 8000, 8000);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = .3 * Math.sin(i / 8);
    mt.LoadState({ tracks: [{id:'mt1', name:'Channel 1'}],
      clips:[{id:'mc1', track:'mt1', name:'Synthetic long track', buffer, in:0, out:120, start:18.23}],
      beat_on:true, beat_division:64, beat_bpm:137, px_per_sec:12 });
  });
  const snap = frame.getByLabel('Timeline snap', {exact:true});
  const clip = frame.locator('[data-clip="mc1"]');
  const settle = () => frame.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  async function geometry() {
    return frame.evaluate(() => {
      const grid = document.querySelector('.pk_mt_beatgrid');
      const rect = grid.getBoundingClientRect(), ratio = grid.width / rect.width;
      const row = grid.getContext('2d').getImageData(0, 5, grid.width, 1).data;
      const lines = [];
      for (let i=0; i<grid.width; i++) if (row[i*4+3]) {
        let end=i;
        while (end+1<grid.width && row[(end+1)*4+3]) end++;
        lines.push(rect.left+(i+end+1)/(2*ratio));
        i=end;
      }
      const state = PKAudioEditor.multitrack.getState();
      return {edge:document.querySelector('[data-clip="mc1"]').getBoundingClientRect().left,
        scroll:document.querySelector('.pk_mt_main').scrollLeft, lines, start:state.clips[0].start,
        scale:state.px_per_sec, bpm:state.beat_bpm};
    });
  }
  // The first mouse-down is on an unselected waveform; no preselection click.
  for (const [phase, divisions] of [[0,[64,32,16,8,4,0]],[1,[16,0]],[2,[64,32,16,8,4,0]]]) {
    if (phase === 1) {
      await frame.locator('input.pk_mtbeat_bpm').fill('103');
      await frame.locator('input.pk_mtbeat_bpm').press('Enter');
      await frame.evaluate(()=>{PKAudioEditor.multitrack.ZoomUI('h',-1);});
    }
    if (phase === 2) await frame.evaluate(()=>{
      for(let i=0;i<15;i++) PKAudioEditor.multitrack.ZoomUI('h',-1);
    });
    await frame.evaluate(()=>{
      const s=PKAudioEditor.multitrack.getState(), main=document.querySelector('.pk_mt_main');
      main.scrollLeft=Math.max(0,s.clips[0].start*s.px_per_sec-130);
    });
    for (const d of divisions) {
      await settle();
      const initial = await geometry();
      await snap.selectOption(String(d));
      await settle();
      const before = await geometry();
      assert.equal(before.start,initial.start);
      assert.ok(before.scroll>0);
      const rect = await clip.boundingBox(), x=Math.round(rect.x+46), y=Math.round(rect.y+30);
      await page.mouse.move(x,y); await page.mouse.down();
      for (const dx of [7,15,24,34,49,58,39,25]) {
        if (phase===0 && d===64 && dx===24) {
          await frame.locator('.pk_mt_main').evaluate(el=>{el.scrollLeft+=19;}); await settle();
        }
        await page.mouse.move(x+dx,y);
        const state=await geometry(), raw=before.edge+dx;
        if (!d) assert.ok(Math.abs(state.edge-raw)<.05,'Freeform must follow the mouse');
        else {
          const nearest=state.lines.reduce((best,v)=>Math.min(best,Math.abs(v-raw)),Infinity);
          const gap=Math.min(...state.lines.map(v=>Math.abs(v-state.edge)));
          assert.ok(gap<=.8 && Math.abs(state.edge-raw)<=nearest+.8,
            `1/${d} at ${state.bpm} BPM, ${state.scale} px/s: clip edge ${state.edge.toFixed(2)} is ${gap.toFixed(2)} CSS px from painted grid (mouse delta ${dx})`);
          const unit=240/state.bpm/d;
          assert.ok(Math.abs(state.start/unit-Math.round(state.start/unit))<1e-6);
          if (unit*state.scale>=8) assert.ok(Math.abs(state.edge-raw)<=unit*state.scale/2+.05);
        }
      }
      const last=await geometry();
      await page.mouse.up(); await settle();
      const placed=await geometry();
      assert.ok(Math.abs(last.edge-placed.edge)<.05);
      assert.equal(last.start,placed.start);
    }
  }
  // Edge handles edit the clip, not the waveform's placement.
  const state=()=>frame.evaluate(()=>{const c=PKAudioEditor.multitrack.getState().clips[0];return [c.start,c.in,c.out,c.fi];});
  await snap.selectOption('0');
  const old=await state();
  for(const handle of ['.pk_mt_trim_l','.pk_mt_fade_l']) {
    const r=await clip.locator(handle).boundingBox();
    const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
    await page.mouse.move(x,y); await page.mouse.down(); await page.mouse.move(x+26,y,{steps:3}); await page.mouse.up();
    const now=await state();
    assert.ok(now[1]>old[1] && now[2]===old[2],'trim changes in-point only, not whole clip');
    if(handle.includes('fade')) assert.ok(now[3]>old[3],'fade handle remains a fade');
  }
  console.log('PASS long waveform: clip edge vs painted lines during every mousemove and drop, 12 px/s to fine zoom, scrolled, 137/103 BPM, all divisions and Freeform.');
  // At 120 BPM and 320 px/s each 1/64 is exactly 10 CSS pixels.
  // Read the actual alpha at each level; do not infer contrast from settings.
  await frame.evaluate(() => {
    const mt=PKAudioEditor.multitrack;
    mt.LoadState({...mt.getState(),beat_on:true,beat_bpm:120,beat_division:64,px_per_sec:320});
    document.querySelector('.pk_mt_main').scrollLeft=0;
  });
  for (const division of [64,32,16,8,4]) {
    await snap.selectOption(String(division)); await settle();
    const alpha=await frame.locator('.pk_mt_beatgrid').evaluate(c=>{
      const ratio=c.width/c.clientWidth, ctx=c.getContext('2d');
      return [0,10,20,40,80,160].map(x=>ctx.getImageData(Math.round(x*ratio),5,1,1).data[3]);
    });
    const expected=[89,division===64?27:0,division>=32?32:0,division>=16?41:0,division>=8?41:0,56];
    assert.ok(alpha.every((a,i)=>Math.abs(a-expected[i])<=1), `1/${division}: painted alpha ${alpha} vs ${expected}`);
  }
  console.log('PASS fine snap lines are quieter at their original pixels; shared coarse, beat and bar lines retain their contrast.');
};
