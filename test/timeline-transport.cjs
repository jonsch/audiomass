const assert = require('node:assert/strict');
module.exports = async function transport(page, frame) {
  const follow = frame.getByRole('checkbox', {name:'Follow Playhead', exact:true});
  const start = frame.locator('.pk_transport .icon-previous2'), end = frame.locator('.pk_transport .icon-next2');
  const settle = () => frame.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  async function view() {
    return frame.evaluate(()=>{
      const main=document.querySelector('.pk_mt_main'), mt=PKAudioEditor.multitrack;
      const x=document.querySelector('.pk_mt_playhead').getBoundingClientRect().left;
      const left=main.getBoundingClientRect().left+main.clientLeft;
      return {x,scroll:main.scrollLeft,width:main.clientWidth,overflow:main.scrollWidth-main.clientWidth,
        visible:x>=left && x<left+main.clientWidth, cursor:mt.GetCursor(), duration:mt.GetDuration()};
    });
  }
  async function scroll(x) {
    await frame.locator('.pk_mt_main').evaluate((el,v)=>{el.scrollLeft=v;},x); await settle();
  }
  async function endpoint(which,shortcut=false) {
    if(shortcut) await page.keyboard.press('Shift+Arrow'+(which==='start'?'Left':'Right'));
    else await (which==='start'?start:end).click();
    await settle();
    const v=await view();
    assert.equal(v.cursor,which==='start'?0:v.duration);
    assert.ok(v.visible,'transport '+which+' did not reveal the actual playhead: '+JSON.stringify(v));
  }
  assert.equal(await follow.isChecked(),false,'default off');
  await scroll(665);
  assert.ok((await view()).scroll>0);
  await endpoint('start'); await endpoint('end');
  await endpoint('start',true); await endpoint('end',true);
  await endpoint('start');
  await scroll(665);
  const manual=(await view()).scroll;
  await frame.locator('.pk_transport .pk_play').click();
  await frame.waitForFunction(()=>PKAudioEditor.multitrack.GetCursor()>.15);
  assert.equal((await view()).scroll,manual,'off leaves manual scroll alone');
  await follow.check(); await settle(); assert.ok((await view()).visible);
  // Position the real running transport just before the right edge, then let it cross.
  await frame.evaluate(()=>{
    const mt=PKAudioEditor.multitrack, m=document.querySelector('.pk_mt_main'), s=mt.getState();
    const t=(m.scrollLeft+m.clientWidth-12)/s.px_per_sec;
    PKAudioEditor.fireEvent('RequestSeekTo',t/mt.GetDuration());
  });
  const before=(await view()).scroll;
  await frame.waitForFunction(v=>document.querySelector('.pk_mt_main').scrollLeft>v+5,before);
  assert.ok((await view()).visible);
  await follow.uncheck(); await scroll(0);
  await page.waitForTimeout(150); assert.equal((await view()).scroll,0);
  await frame.evaluate(()=>PKAudioEditor.fireEvent('RequestPause'));
  await scroll(665); const paused=(await view()).scroll;
  await follow.check(); await page.waitForTimeout(150);
  assert.equal((await view()).scroll,paused,'enabling while paused must not pan');
  await endpoint('start'); await endpoint('end');
  // Replace a still-scrolled long project directly, without relying on a page reload.
  await frame.evaluate(()=>{
    const mt=PKAudioEditor.multitrack, buffer=mt.GetAudioContext().createBuffer(1,8000,8000);
    mt.LoadState({tracks:[{id:'mt1',name:'Short'}],clips:[{id:'mc1',track:'mt1',buffer,start:0,in:0,out:1}],px_per_sec:12});
  });
  // Shrink-to-fit timeline (the editor's ruler has an 800px minimum).
  assert.equal((await view()).overflow,0);
  await endpoint('end'); await endpoint('start'); assert.equal((await view()).scroll,0);
  await Promise.all([frame.waitForNavigation(),frame.evaluate(()=>location.reload())]);
  await follow.waitFor(); assert.equal(await follow.isChecked(),true);
  await follow.uncheck();
  console.log('PASS transport buttons and Shift+arrows, Follow Playhead default/persistence, live playback boundary, manual and paused scroll, short timeline.');
};
