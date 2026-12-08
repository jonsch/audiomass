const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
function fixture(overrides={},localStorage) {
 const calls=[];let recording=false,stops=0;
 const ctx={setSinkId:async id=>calls.push(id)};
 const media={enumerateDevices:async()=>[{kind:'audioinput',deviceId:'mic-1',label:'USB mic'}],getUserMedia:async()=>({getTracks:()=>[{stop:()=>stops++}]}),selectAudioOutput:async()=>({deviceId:'speaker-1'}),...overrides};
 const app={rec:{isBusy:()=>recording},multitrack:{GetAudioContext:()=>ctx}};
 const scope={window:{localStorage},document:{},navigator:{mediaDevices:media}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/audio-devices.js'),'utf8'),scope);
 const devices=scope.window.PKAudioDevices.get(app);
 return {devices,app,ctx,media,calls,stops:()=>stops,recording:value=>recording=value};
}
test('enumeration does not request permission; input choice survives controller reopening',async()=>{
 let micCalls=0;const f=fixture({getUserMedia:async()=>{micCalls++;}});
 await f.devices.refresh();f.devices.setInput('mic-1');
 assert.equal(micCalls,0);assert.equal(f.devices.inputId,'mic-1');
});
test('permission discovery stops every temporary microphone track',async()=>{
 const f=fixture();await f.devices.enable();assert.equal(f.stops(),1);assert.equal(f.devices.busy,false);
});
test('permission denial clears busy and preserves choices',async()=>{
 const f=fixture({getUserMedia:async()=>{throw new Error('denied')}});f.devices.setInput('mic-1');
 await assert.rejects(f.devices.enable(),/denied/);assert.equal(f.devices.busy,false);assert.equal(f.devices.inputId,'mic-1');
});
test('output selection commits only on success, and system default uses empty sink id',async()=>{
 const f=fixture();await f.devices.setOutput('speaker-1');assert.equal(f.devices.outputId,'speaker-1');
 f.ctx.setSinkId=async()=>{throw new Error('unplugged')};
 await assert.rejects(f.devices.setOutput('speaker-2'),/unplugged/);assert.equal(f.devices.outputId,'speaker-1');
 f.ctx.setSinkId=async id=>f.calls.push(id);await f.devices.setOutput('');assert.equal(f.calls.at(-1),'');
});
test('input, output and permission changes are refused throughout recording',async()=>{
 const f=fixture();f.recording(true);
 assert.throws(()=>f.devices.setInput('mic-1'),/Stop recording/);
 await assert.rejects(f.devices.setOutput('speaker-1'),/Stop recording/);
 await assert.rejects(f.devices.enable(),/Stop recording/);
 await assert.rejects(f.devices.chooseOutput(),/Stop recording/);
 assert.deepEqual(f.calls,[]);
});
test('pending output requests serialize changes',async()=>{
 const f=fixture();let finish;f.ctx.setSinkId=()=>new Promise(r=>finish=r);
 const first=f.devices.setOutput('speaker-1');await Promise.resolve();
 assert.throws(()=>f.devices.setInput('mic-1'),/Wait/);
 await assert.rejects(f.devices.setOutput('speaker-2'),/Wait/);finish();await first;
 assert.equal(f.devices.busy,false);assert.equal(f.devices.outputId,'speaker-1');
});
test('closed picker does not apply a late choice; cancelled picker keeps old output',async()=>{
 const f=fixture();await f.devices.chooseOutput(()=>false);assert.deepEqual(f.calls,[]);
 f.media.selectAudioOutput=async()=>{throw new Error('cancelled')};
 await assert.rejects(f.devices.chooseOutput(),/cancelled/);assert.equal(f.devices.outputId,'');assert.equal(f.devices.busy,false);
});
test('unsupported output selection fails without changing the system route',async()=>{
 const f=fixture();delete f.ctx.setSinkId;
 assert.equal(f.devices.canOutput(),false);await assert.rejects(f.devices.setOutput('speaker-1'),/system sound/);
 assert.equal(f.devices.outputId,'');
});
test('device disappearance preserves explicit selections instead of choosing the wrong microphone',async()=>{
 const f=fixture();f.devices.setInput('mic-1');await f.devices.setOutput('speaker-1');
 f.media.enumerateDevices=async()=>[];await f.devices.refresh();
 assert.equal(f.devices.inputId,'mic-1');assert.equal(f.devices.outputId,'speaker-1');
});
test('alignment is route-specific and locked during recording and device changes',async()=>{
 let deviceChange;const f=fixture({addEventListener:(name,fn)=>{if(name==='devicechange')deviceChange=fn;}});
 const d=f.devices, offset=()=>d.recordingAlignmentMs();
 assert.equal(offset(),0);
 d.setRecordingAlignmentMs(60.25);
 for(const invalid of [-1,501,NaN,Infinity,'60',null]) assert.throws(()=>d.setRecordingAlignmentMs(invalid));
 assert.equal(offset(),60.25);
 f.recording(true);assert.throws(()=>d.setRecordingAlignmentMs(0),/Stop recording/);
 assert.throws(()=>d.setRecordingAlignmentEnabled(false),/Stop recording/);
 f.recording(false);d.setInput('');assert.equal(offset(),60.25);
 d.setInput('usb');assert.equal(offset(),0);
 d.setRecordingAlignmentMs(20);
 f.ctx.setSinkId=async()=>{throw Error('denied');};
 await assert.rejects(d.setOutput('usb-out'));assert.equal(offset(),20);
 f.ctx.setSinkId=async()=>{};await d.setOutput('usb-out');assert.equal(offset(),0);
 d.setRecordingAlignmentMs(35);await d.chooseOutput();assert.equal(offset(),0);
 d.setRecordingAlignmentMs(40);deviceChange();assert.equal(offset(),40,'explicit device pair is unchanged');
 d.setInput('');d.setRecordingAlignmentMs(20);deviceChange();assert.equal(offset(),0,'system default may have changed');
 assert.equal(fixture().devices.recordingAlignmentMs(),0);
});
test('default ON with zero shift; OFF preserves measured delay across a reload and re-enable',()=>{
 const data=new Map(), store={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};
 let d=fixture({},store).devices;
 assert.equal(d.recordingAlignmentEnabled(),true);assert.equal(d.recordingAlignmentMs(),0);
 d.setRecordingAlignmentMs(48.5);d.setRecordingAlignmentEnabled(false);
 d=fixture({},store).devices;
 assert.equal(d.recordingAlignmentEnabled(),false);assert.equal(d.recordingAlignmentMs(),0);
 d.setRecordingAlignmentEnabled(true);assert.equal(d.recordingAlignmentMs(),48.5);
 d=fixture({},store).devices;assert.equal(d.recordingAlignmentMs(),48.5);
 d.setInput('other');assert.equal(d.recordingAlignmentMs(),0);
 d.setInput('');assert.equal(d.recordingAlignmentMs(),48.5);
});
test('corrupt, out-of-range or unavailable storage never guesses a correction',()=>{
 for(const value of ['bad','null','{}','{"enabled":true,"calibration":{"ms":777,"input":"","output":""}}']){
   const d=fixture({},{getItem:()=>value}).devices;assert.equal(d.recordingAlignmentEnabled(),true);
   assert.equal(d.recordingAlignmentMs(),0);
 }
 const d=fixture({},{getItem(){throw Error('blocked');},setItem(){throw Error('blocked');}}).devices;
 d.setRecordingAlignmentMs(7);d.setRecordingAlignmentEnabled(false);assert.equal(d.recordingAlignmentMs(),0);
 d.setRecordingAlignmentEnabled(true);assert.equal(d.recordingAlignmentMs(),7);
});
