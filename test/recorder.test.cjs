const test=require('node:test'), assert=require('node:assert/strict'), vm=require('node:vm'), fs=require('node:fs'), path=require('node:path');
const read=name=>fs.readFileSync(path.join(__dirname,'../src',name),'utf8');
test('worklet starts at the exact requested frame and flushes the final partial chunk once',()=>{
 let Processor; const messages=[];
 const context=vm.createContext({Float32Array, currentFrame:0, AudioWorkletProcessor:class {constructor(){this.port={postMessage:b=>messages.push(b)}}},registerProcessor:(name,c)=>Processor=c});
 vm.runInContext(read('recorder-worklet.js'),context);
 const p=new Processor({processorOptions:{size:128,startFrame:160}});
 p.process([[new Float32Array(128).fill(1)]]); assert.equal(messages.length,0);
 context.currentFrame=128; p.process([[new Float32Array(128).fill(2)]]); assert.equal(messages.length,0);
 context.currentFrame=256; p.process([[new Float32Array(128).fill(3)]]);
 assert.deepEqual(Array.from(messages[0]),[...Array(96).fill(2),...Array(32).fill(3)]);
 p.flush(); assert.equal(messages[1].length,96); assert.equal(messages[2],0); assert.equal(p.process([]),false);
});
test('calibrated punch captures a half-open frame interval, including the final partial quantum',()=>{
 let Processor;const out=[];
 const ctx=vm.createContext({Float32Array,currentFrame:0,AudioWorkletProcessor:class {constructor(){this.port={postMessage:m=>out.push(m)}}},registerProcessor:(_,p)=>Processor=p});
 vm.runInContext(read('recorder-worklet.js'),ctx);
 for(const [start,end] of [[91,221],[256,385],[41,41]]) {
   out.length=0;const p=new Processor({processorOptions:{size:64,startFrame:start}});
   p.port.onmessage({data:{endFrame:end}});
   for(let f=0;f<512;f+=128){ctx.currentFrame=f;const more=p.process([[Float32Array.from({length:128},(_,i)=>f+i)]]);if(!more)break;}
   assert.deepEqual(out.filter(x=>x!==0).flatMap(b=>Array.from(b)),Array.from({length:end-start},(_,i)=>start+i));
   p.port.onmessage({data:0});assert.equal(out.filter(x=>x===0).length,1);
 }
});
function fixture({resume=Promise.resolve(),worklet=Promise.resolve()}={}) {
 let Recorder,resolveMic,stopped=0,nodes=0,constraints,port;
 const ctx={sampleRate:48000,currentTime:2,resume:()=>resume,audioWorklet:{addModule:()=>worklet},createMediaStreamSource:()=>({connect(){},disconnect(){}}),createGain:()=>({gain:{},connect(){},disconnect(){}})};
 const app={_deps:{},fireEvent(){}};
 const context={window:{AudioWorkletNode:class {constructor(){nodes++;this.port=port={postMessage(){}}} connect(){} disconnect(){}},setTimeout,clearTimeout},document:{},PKAudioEditor:app,navigator:{mediaDevices:{getUserMedia:c=>{constraints=c;return new Promise(r=>resolveMic=r)}}}};
 vm.runInNewContext(read('recorder.js'),context); Recorder=app._deps.rec;
 const track=new EventTarget();track.stop=()=>stopped++;
 const rec=new Recorder(app),stream={getTracks:()=>[track]};
 return {rec,ctx,app,grant:()=>resolveMic(stream),stopped:()=>stopped,nodes:()=>nodes,constraints:()=>constraints,track,port:()=>port};
}
const settle=()=>new Promise(r=>setImmediate(r));
test('cancel during worklet load cannot resurrect a recorder node',async()=>{
 let loaded; const f=fixture({worklet:new Promise(r=>loaded=r)});
 f.rec.startCapture({ctx:f.ctx,onstart:()=>assert.fail('stale start')}); f.grant(); await settle();
 f.rec.stopCapture(); loaded(); await settle(); assert.equal(f.stopped(),1);assert.equal(f.nodes(),0);
});
test('cancel before permission releases a late microphone stream',async()=>{
 const f=fixture(); f.rec.startCapture({ctx:f.ctx}); f.rec.stopCapture();f.grant();await settle();
 assert.equal(f.stopped(),1);assert.equal(f.nodes(),0);
});
test('resume rejection releases mic and never starts capture',async()=>{
 let error; const f=fixture({resume:Promise.reject(new Error('suspended'))});
 f.rec.startCapture({ctx:f.ctx,onerror:e=>error=e});f.grant();await settle();
 assert.equal(error.message,'suspended');assert.equal(f.stopped(),1);assert.equal(f.nodes(),0);
});
test('synchronized recording fails cleanly when the worklet cannot load',async()=>{
 let error; const f=fixture({worklet:Promise.reject(new Error('blocked module'))});
 f.rec.startCapture({ctx:f.ctx,requireWorklet:true,onerror:e=>error=e});f.grant();await settle();
 assert.match(error.message,/AudioWorklet/);assert.equal(f.stopped(),1);assert.equal(f.nodes(),0);
});
test('selected microphone uses an exact constraint; default leaves deviceId unset',()=>{
 const f=fixture();f.app.audioDevices={inputId:'usb-mic',busy:false};f.rec.startCapture({ctx:f.ctx});
 assert.equal(f.constraints().audio.deviceId.exact,'usb-mic');f.rec.stopCapture();
 f.app.audioDevices.inputId='';f.rec.startCapture({ctx:f.ctx});
 assert.equal(f.constraints().audio.deviceId,undefined);f.rec.stopCapture();
});
test('recording cannot start while a device change is pending',()=>{
 const f=fixture();let error;f.app.audioDevices={busy:true};
 assert.equal(f.rec.startCapture({ctx:f.ctx,onerror:e=>error=e}),false);
 assert.match(error.message,/device request/);assert.equal(f.constraints(),undefined);
});
test('music capture prefers a low-latency unprocessed input; standalone recorder keeps its defaults',()=>{
 for(const musicInput of [true,false]){
   const f=fixture();f.rec.startCapture({ctx:f.ctx,musicInput});
   const c=f.constraints().audio;
   for(const prop of ['echoCancellation','noiseSuppression','autoGainControl']) assert.equal(c[prop],!musicInput);
   assert.equal(c.latency?.ideal,musicInput?0:undefined);
   f.rec.stopCapture();
 }
});

function calibrationFixture() {
 const f=fixture(),media=new EventTarget(),events=new EventTarget(),messages=[],sources=[];
 const {ctx,app,rec}=f;
 const buffer=(n,len,rate)=>{
   const data=Array.from({length:n},()=>new Float32Array(len));
   return {sampleRate:rate,numberOfChannels:n,duration:len/rate,getChannelData:i=>data[i]};
 };
 Object.assign(ctx,{
   state:'running',createBuffer:buffer,
   addEventListener:events.addEventListener.bind(events), removeEventListener:events.removeEventListener.bind(events),
   createBufferSource(){
     const src={connect(){},disconnect(){this.disconnected=true;},stop(){this.stopped=true;},start(when,offset){Object.assign(this,{when,offset});}};
     sources.push(src);return src;
   },
   createGain:()=>({gain:{setValueAtTime(){},linearRampToValueAtTime(){}},connect(){},disconnect(){}}),
 });
 const beat=buffer(2,4*44100,44100);beat.getChannelData(1)[0]=.5;
 Object.assign(app,{
   rec,listenFor:events.addEventListener.bind(events),stopListeningFor:events.removeEventListener.bind(events),
   audioDevices:{inputId:'mic',outputId:'phones',context:()=>ctx,recording:()=>rec.isBusy()},
   multitrack:{GetCursor:()=>1.137,IsPlaying:()=>false,Mixdown:range=>{
     assert.deepEqual(Array.from(range),[1.137,1.137+4]);return beat;
   }},
 });
 const scope={window:{},navigator:{mediaDevices:media}};
 vm.runInNewContext(read('recording-calibration.js'),scope);
 const tool=scope.window.PKRecordingCalibration(app,app.audioDevices,msg=>messages.push(msg));
 return {...f,media,events,tool,messages,sources,beat};
}
test('scratch calibration: only a complete raw take can loop, A/B keeps beat phase and the full tail',async()=>{
 const {tool,grant,port,sources,rec,ctx,events}=calibrationFixture();
 tool.prepare();assert.equal(rec.isBusy(),false);
 tool.record();grant();await settle();
 assert.equal(tool.position(),-1);assert.equal(sources[0].when,3);
 assert.equal(tool.hasTake(),false);
 const raw=new Float32Array(4.5*48000);raw[4176]=1;raw[raw.length-1]=.4;
 port().onmessage({data:raw});port().onmessage({data:0});
 assert.equal(tool.hasTake(),true);assert.equal(rec.isBusy(),false);
 assert.deepEqual(tool.vocal().getChannelData(0),raw);
 ctx.currentTime=8;tool.preview(0);ctx.currentTime+=4.25;tool.preview(87);tool.preview(500);
 assert.equal(sources.length,5);assert.equal(sources[1].when,sources[2].when);
 assert.equal(sources[3].loopStart,.087);assert.equal(sources[3].offset,.087+.25);
 assert.equal(sources[4].loopEnd,4.5);
 events.dispatchEvent(new Event('DidChangeAudioRoute'));
 assert.equal(tool.hasTake(),false);assert.equal(tool.vocal(),null);assert.ok(sources.every(s=>s.stopped));
 tool.clear();assert.equal(tool.beat(),null);
});
test('scratch cancellation, disconnect and interruption release a stalled recorder synchronously',async()=>{
 for(const cause of ['cancel','ended','devicechange','sinkchange','statechange','DidUpdateMultitrack']) {
   const {tool,grant,rec,track,media,events,ctx,stopped,sources,port,messages}=calibrationFixture();
   tool.record();grant();await settle();
   assert.equal(rec.isBusy(),true);
   if(cause==='cancel') tool.cancel();
   else if(cause==='ended') track.dispatchEvent(new Event('ended'));
   else if(cause==='devicechange') media.dispatchEvent(new Event('devicechange'));
   else {ctx.state='suspended';events.dispatchEvent(new Event(cause));}
   assert.equal(rec.isBusy(),false,cause);assert.equal(stopped(),1);
   assert.equal(port().onmessage,null);assert.equal(tool.vocal(),null);assert.equal(tool.hasTake(),false);
   assert.ok(sources[0].stopped && sources[0].disconnected);
   tool.clear();const count=messages.length;
   events.dispatchEvent(new Event('DidUpdateMultitrack'));track.dispatchEvent(new Event('ended'));
   assert.equal(messages.length,count,'no late dialog callbacks');
 }
});
test('scratch: no permission for silence and no retained audio for late grants, short or silent input',async()=>{
 const {tool,grant,beat,stopped,port,rec}=calibrationFixture();
 beat.getChannelData(1)[0]=0;
 assert.throws(()=>tool.record(),/audible/);assert.equal(rec.isBusy(),false);
 beat.getChannelData(1)[0]=.5;
 tool.record();tool.cancel();grant();await settle();assert.equal(stopped(),1);
 for(const data of [new Float32Array(128).fill(.4),new Float32Array(4.5*48000)]) {
   tool.record();grant();await settle();
   port().onmessage({data});port().onmessage({data:0});
   assert.equal(tool.hasTake(),false);assert.equal(tool.vocal(),null);assert.equal(rec.isBusy(),false);
 }
 tool.clear();
});
