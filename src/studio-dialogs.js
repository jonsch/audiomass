(function (w, d) {
	'use strict';
	var paths = {
		wave:'M2 10v4M7 6v12M12 2v20M17 6v12M22 10v4',
		close:'M5 5l14 14M19 5 5 19',
		mic:'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0ZM5 10v1a7 7 0 0 0 14 0v-1M12 18v4M8 22h8',
		play:'M6 4v16l13-8Z', stop:'M5 5h14v14H5z', record:'M4 12a8 8 0 1 0 16 0a8 8 0 1 0-16 0',
		left:'M15 5l-7 7 7 7', right:'M9 5l7 7-7 7',
		lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 15v2',
		keys:'M2 5h20v14H2zM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8'
	};
	function icon (name) {
		return '<svg class="sb_icon_'+name+'" viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[name]+'"/></svg>';
	}
	function shell (name, glyph, body) {
		var dialog = d.createElement ('dialog');
		dialog.className = 'sb_studio_dialog';
		dialog.setAttribute ('aria-labelledby','sb_dialog_title');
		dialog.innerHTML = '<header><h2 id="sb_dialog_title">'+icon(glyph)+name+'</h2>'+
			'<button class="sb_x" aria-label="Close">'+icon('close')+'</button></header>'+body;
		// Keep key presses (especially R, Space, Escape and arrows) out of the
		// host editor shortcuts and let native dialog focus containment work.
		dialog.onkeydown = dialog.onkeypress = function (e) { e.stopPropagation (); };
		d.body.appendChild (dialog);
		return dialog;
	}

	function calibrate (app, devices, initial, done) {
		var dialog = shell ('Calibrate recording delay','wave',
			'<p id="sb_cue" role="status" aria-atomic="true"></p>'+
			'<div class="sb_actions"><button class="sb_record"></button><button class="sb_loop"></button>'+
			'<div class="sb_compare" role="group" aria-label="Compare vocal timing"><button>Original</button><button>Adjusted</button></div></div>'+
			'<div class="sb_scope"><div class="sb_scale" aria-hidden="true"><span>0s</span><span>1s</span><span>2s</span><span>3s</span><span>4s</span></div>'+
			'<div class="sb_lane">'+icon('wave')+'Beat</div><div class="sb_plot"><canvas aria-label="Beat waveform"></canvas></div>'+
			'<div class="sb_lane">'+icon('mic')+'Vocal</div><div class="sb_plot sb_voice"><canvas aria-label="Scratch vocal waveform"></canvas><span></span></div>'+
			'<div class="sb_progress" aria-hidden="true"><i></i></div></div>'+
			'<div class="sb_adjust"><button title="Move the vocal 5 ms earlier">'+icon('left')+'Earlier</button>'+
			'<input type="range" min="0" max="500" step="1" aria-label="Recording alignment (ms)" aria-describedby="sb_keys">'+
			'<button title="Move the vocal 5 ms later">Later'+icon('right')+'</button><output></output></div>'+
			'<span class="sb_reader" id="sb_keys">Left moves the vocal earlier, right moves it later, one millisecond at a time. Hold Shift for ten.</span>'+
			'<footer><span>'+icon('lock')+'Only the timing is saved. The vocal is discarded.</span>'+
			'<button class="sb_cancel">Cancel</button><button class="sb_accept">OK</button></footer>');
		dialog.setAttribute ('aria-describedby','sb_cue');
		function get (selector) { return dialog.querySelector (selector); }
		var cue=get('#sb_cue'), record=get('.sb_record'), play=get('.sb_loop'), ok=get('.sb_accept');
		var original=get('.sb_compare button'), adjusted=get('.sb_compare button:last-child');
		var beat=get('canvas'), vocal=get('.sb_voice canvas'), hint=get('.sb_voice span'), head=get('.sb_progress i');
		var slider=get('input'), earlier=get('.sb_adjust button'), later=get('.sb_adjust button:last-of-type');
		var ms=Math.round(initial), raw=false, drag=null, closed=false, raf=0, lastDraw=0;
		var audio=w.PKRecordingCalibration (app,devices,render);
		var observer=new ResizeObserver (draw);
		function drawLane (canvas, buffer, offset) {
			var ratio=w.devicePixelRatio || 1;
			var width=Math.round(canvas.clientWidth*ratio), height=Math.round(canvas.clientHeight*ratio);
			if (!width || !height) return;
			if (canvas.width!==width) canvas.width=width;
			if (canvas.height!==height) canvas.height=height;
			var ctx=canvas.getContext('2d');
			ctx.clearRect(0,0,width,height);
			ctx.fillStyle=canvas===beat ? '#54d2eb' : '#c2a0ff';
			if (buffer) w.PKDrawWaveform(ctx,buffer,offset,4/width,width,height,audio.recording());
		}
		function draw () {
			if (closed) return;
			drawLane(beat,audio.beat(),0);
			drawLane(vocal,audio.vocal(),raw || audio.recording() ? 0 : ms/1000);
		}
		function status (text) { if (cue.textContent!==text) cue.textContent=text; }
		function tick (now) {
			raf=0;
			if (closed) return;
			var t=audio.position();
			head.hidden=t===null;
			if (t!==null) head.style.left=Math.max(0,Math.min(100,t*25))+'%';
			if (audio.recording()) {
				status(t===null ? 'Waiting for microphone access…' : t<0 ? 'Get ready. Start when the beat plays.' :
					t<4 ? 'Recording scratch vocal…' : 'Finishing the take…');
				hint.textContent=t===null ? '' : t<0 ? 'Starting in '+Math.ceil(-t*10)/10+' s' : '';
				if (now-lastDraw>45) { drawLane(vocal,audio.vocal(),0); lastDraw=now; }
			}
			if (audio.recording() || audio.playing()) raf=w.requestAnimationFrame(tick);
		}
		function controls () {
			var ready=audio.hasTake();
			earlier.disabled=!ready || ms>=500; later.disabled=!ready || ms<=0;
			slider.disabled=!ready; slider.value=String(ms);
			slider.setAttribute('aria-valuetext',ms ? ms+' milliseconds earlier' : '0 milliseconds, original timing');
			slider.style.setProperty('--position',(100-ms/5)+'%');
			get('output').textContent=ms+' ms';
			original.setAttribute('aria-pressed',String(raw)); adjusted.setAttribute('aria-pressed',String(!raw));
			get('.sb_voice').classList.toggle('sb_draggable',ready);
			drawLane(vocal,audio.vocal(),raw || audio.recording() ? 0 : ms/1000);
		}
		function render (message) {
			if (closed) return;
			var active=audio.recording(), ready=audio.hasTake(), looping=audio.playing();
			if (!ready) { raw=false; drag=null; }
			record.disabled=!audio.beat();
			record.innerHTML=icon(active?'stop':'record')+(active?'Cancel recording':ready?'Record again':'Record scratch vocal');
			record.classList.toggle('sb_live',active);
			play.innerHTML=icon(looping?'stop':'play')+(looping?'Stop loop':'Play loop');
			play.classList.toggle('sb_running',looping);
			play.disabled=original.disabled=adjusted.disabled=ok.disabled=!ready;
			cue.classList.toggle('sb_error',!!message);
			cue.classList.toggle('sb_hot',active);
			status(message || (ready ? 'Drag the vocal until it lines up with the beat, then compare both versions.' :
				'Use headphones. Sing over four seconds of your mix, starting at the playhead.'));
			hint.textContent=ready || active || message ? '' : 'Your scratch vocal will appear here';
			controls(); draw();
			if (raf) w.cancelAnimationFrame(raf);
			tick(0);
		}
		function safe (action) {
			try { action(); } catch (error) { audio.stop(); render(error.message); }
		}
		function change (next, bypass) {
			if (!audio.hasTake()) return;
			next=Math.max(0,Math.min(500,Math.round(next)));
			if (ms===next && raw===bypass) return;
			ms=next; raw=bypass; controls();
			if (audio.playing()) safe(function(){ audio.preview(raw ? 0 : ms); });
		}
		function close (saved) {
			if (closed) return;
			closed=true; drag=null;
			observer.disconnect(); w.cancelAnimationFrame(raf);
			w.removeEventListener('pagehide',cancel);
			w.removeEventListener('blur',pauseAudition);
			d.removeEventListener('visibilitychange',visibility);
			app.stopListeningFor('StateRequestClearAll',cancel);
			audio.clear();
			dialog.close(); dialog.remove(); done(saved===true);
		}
		function cancel () { close(false); }
		function pauseAudition () {
			// A storefront dialog can obscure the iframe while the tab stays
			// visible. Never keep auditioning behind it or cancel a mic prompt.
			if (audio.playing()) { audio.stop(); render(); }
			else if (audio.recording() && audio.position()!==null) {
				audio.cancel(); render('Recording stopped when Studio lost focus. Please try again.');
			}
		}
		function visibility () {
			if (!d.hidden) return;
			if (audio.recording()) { audio.cancel(); render('Recording stopped when Studio was hidden. Please try again.'); }
			else if (audio.playing()) { audio.stop(); render(); }
		}
		record.onclick=function () { safe(function(){
			if (audio.recording()) audio.cancel(); else audio.record();
			render();
		}); };
		play.onclick=function () { safe(function(){
			if (audio.playing()) audio.stop(); else audio.preview(raw ? 0 : ms);
			render();
		}); };
		original.onclick=function(){ change(ms,true); };
		adjusted.onclick=function(){ change(ms,false); };
		earlier.onclick=function(){ change(ms+5,false); };
		later.onclick=function(){ change(ms-5,false); };
		slider.oninput=function(){ change(slider.valueAsNumber,false); };
		slider.onkeydown=function (e) {
			var step=e.shiftKey?10:1;
			if (e.key==='ArrowLeft' || e.key==='ArrowRight') {
				e.preventDefault(); change(ms+(e.key==='ArrowLeft'?step:-step),false);
			}
		};
		vocal.onpointerdown=function(e){
			if (!audio.hasTake() || drag || e.button!==0) return;
			drag={id:e.pointerId,x:e.clientX,ms:raw?0:ms,width:vocal.getBoundingClientRect().width};
			vocal.setPointerCapture(e.pointerId);
		};
		vocal.onpointermove=function(e){
			if (drag && drag.id===e.pointerId) change(drag.ms+(drag.x-e.clientX)*4000/drag.width,false);
		};
		vocal.onlostpointercapture=vocal.onpointercancel=function(){drag=null;};
		ok.onclick=function () { safe(function(){
			if (!audio.hasTake()) return;
			devices.setRecordingAlignmentMs(ms); close(true);
		}); };
		dialog.oncancel=function(e){ e.preventDefault(); cancel(); };
		get('.sb_cancel').onclick=get('.sb_x').onclick=cancel;
		w.addEventListener('pagehide',cancel);
		w.addEventListener('blur',pauseAudition);
		d.addEventListener('visibilitychange',visibility);
		app.listenFor('StateRequestClearAll',cancel);
		dialog.showModal(); observer.observe(beat);
		safe(function(){ audio.prepare(); render(); });
		(record.disabled ? get('.sb_cancel') : record).focus({preventScroll:true});
		return cancel;
	}

	function shortcuts (app) {
		if (!app.ui.InteractionHandler.checkAndSet('studio-keys')) return;
		var dialog=shell('Keyboard shortcuts','keys',
			'<div class="sb_shortcuts"></div><footer><button class="sb_accept">Done</button></footer>');
		dialog.classList.add('sb_keymap');
		var panel=dialog.querySelector('.sb_shortcuts');
		function section (title, items) {
			var group=d.createElement('section');
			group.innerHTML='<h3>'+title+'</h3>'+items.map(function(pair){
				return '<div>'+pair[0]+'<kbd>'+pair[1]+'</kbd></div>';
			}).join('');
			panel.appendChild(group);
		}
		section('Playback', [['Play / stop','Space'],['Play / pause','Shift + Space'],['Record / stop','R'],['Loop selection','L']]);
		section('Timeline', [['Fit range or clip','F'],['Reset zoom','0'],['Zoom in / out','+ / −'],['Start / end','Shift + ← / →']]);
		section('Editing', [['Undo','Shift + Z'],['Redo','Shift + Y'],['Bypass snap','Alt / Option + drag'],['Insert silence','Shift + N']]);
		section('Navigate', [['Select channel','↑ / ↓'],['Add marker','M'],['Previous / next marker','[ / ]'],['Show shortcuts','?']]);
		function dismiss () {
			dialog.close(); dialog.remove();
			app.ui.InteractionHandler.forceUnset('studio-keys');
		}
		dialog.oncancel=function (e) { e.preventDefault(); dismiss(); };
		dialog.querySelector('.sb_x').onclick=dialog.querySelector('.sb_accept').onclick=dismiss;
		dialog.showModal();
		dialog.querySelector('.sb_accept').focus({preventScroll:true});
	}
	w.PKStudioDialogs={calibrate:calibrate,shortcuts:shortcuts};
})(window,document);
