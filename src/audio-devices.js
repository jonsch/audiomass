/* Session-only device choices. No permission request happens on menu open. */
(function (w, d) {
	'use strict';

	function Devices (app) {
		var q = this;
		var media = navigator.mediaDevices;
		q.inputId = '';
		q.outputId = '';
		// A loopback measurement belongs to this route, not to any project.
		var prefsKey = 'sb_recording_alignment_v1', enabled = true, calibration = null;
		function validMs (ms) { return Number.isFinite(ms) && ms >= 0 && ms <= 500; }
		try {
			var prefs = JSON.parse(w.localStorage.getItem(prefsKey));
			if (prefs && typeof prefs.enabled === 'boolean') {
				enabled = prefs.enabled;
				var c = prefs.calibration;
				if (c && validMs(c.ms) && typeof c.input === 'string' && typeof c.output === 'string')
					calibration = {ms:c.ms,input:c.input,output:c.output};
			}
		} catch (e) { /* Storage may be unavailable in an embedded editor. */ }
		function remember () {
			try { w.localStorage.setItem(prefsKey,JSON.stringify({enabled:enabled,calibration:calibration})); }
			catch (e) { /* Keep working in memory. */ }
		}
		function measuredMs () {
			return calibration && calibration.input === q.inputId && calibration.output === q.outputId ? calibration.ms : 0;
		}
		q.recordingAlignmentEnabled = function () { return enabled; };
		q.setRecordingAlignmentEnabled = function (on) {
			available ();
			enabled = !!on; remember ();
		};
		q.recordingAlignmentMs = function () { return enabled ? measuredMs () : 0; };
		q.setRecordingAlignmentMs = function (ms) {
			available ();
			if (!validMs(ms))
				throw new Error ('Enter a measured delay from 0 to 500 ms.');
			calibration = {ms:ms,input:q.inputId,output:q.outputId}; remember ();
		};
		q.devices = [];
		q.busy = false;
		q.open = false;
		q.context = function () { return app.multitrack.GetAudioContext (); };
		q.recording = function () { return !!(app.rec && app.rec.isBusy ()); };
		q.canOutput = function () { return typeof q.context ().setSinkId === 'function'; };
		function available () {
			if (q.busy) throw new Error ('Wait for the current device request to finish.');
			if (q.recording ()) throw new Error ('Stop recording before changing audio devices.');
		}
		q.refresh = function () {
			if (!media || !media.enumerateDevices) return Promise.reject (new Error ('Device selection needs a secure connection and a supported browser.'));
			return media.enumerateDevices ().then (function (items) { q.devices = items; return items; });
		};
		q.setInput = function (id) {
			available ();
			if (q.inputId === id) return;
			q.inputId = id;
			if (app.fireEvent) app.fireEvent ('DidChangeAudioRoute');
		};
		function switchedOutput (id) {
			if (q.outputId === id) return;
			q.outputId = id;
			if (app.fireEvent) app.fireEvent ('DidChangeAudioRoute');
		}
		// A new device may have replaced one selected as "System default".
		if (media && media.addEventListener) media.addEventListener ('devicechange', function () {
			if (calibration && (!calibration.input || !calibration.output)) { calibration = null; remember (); }
		});
		q.setOutput = function (id) {
			try { available (); } catch (e) { return Promise.reject (e); }
			if (!q.canOutput ()) return Promise.reject (new Error ('This browser cannot select an editor output. Use your system sound settings.'));
			q.busy = true;
			return Promise.resolve ().then (function () { return q.context ().setSinkId (id); }).then (function () {
				switchedOutput (id);
			}).finally (function () { q.busy = false; });
		};
		q.enable = function () {
			try { available (); } catch (e) { return Promise.reject (e); }
			if (!media || !media.getUserMedia) return Promise.reject (new Error ('Microphone access is unavailable in this browser or connection.'));
			q.busy = true;
			return Promise.resolve ().then (function () { return media.getUserMedia ({audio: true, video: false}); }).then (function (stream) {
				// Permission discovery only: never connect this stream or keep its mic open.
				stream.getTracks ().forEach (function (track) { track.stop (); });
				return q.refresh ();
			}).finally (function () { q.busy = false; });
		};
		q.chooseOutput = function (stillOpen) {
			try { available (); } catch (e) { return Promise.reject (e); }
			if (!q.canOutput () || !media || !media.selectAudioOutput) return Promise.reject (new Error ('The browser output picker is unavailable. Choose a listed output or use system sound settings.'));
			q.busy = true;
			// Call directly from the button's user gesture, before any awaited work.
			var selection;
			try { selection = media.selectAudioOutput (); } catch (e) { q.busy = false; return Promise.reject (e); }
			return selection.then (function (device) {
				if (stillOpen && !stillOpen ()) return;
				return q.context ().setSinkId (device.deviceId).then (function () { switchedOutput (device.deviceId); });
			}).finally (function () { q.busy = false; });
		};

		q.show = function () {
			if (q.open || !app.ui.InteractionHandler.checkAndSet ('audio-devices')) return;
			q.open = true;
			var alive = true, input, output, correction, alignment, enable, picker, refresh, status, outputHelp;
			var calibrate, closeTest;
			function errorText (error) {
				if (error && error.name === 'NotAllowedError') return 'Device access was not allowed or the picker was cancelled. Your choices have not changed.';
				if (error && error.name === 'NotFoundError') return 'That device is unavailable. Reconnect it, refresh the list, or choose System default.';
				return error && error.message || 'Could not change the audio device. Your previous choice is retained.';
			}
			function options (select, kind, selected) {
				select.textContent = '';
				var def = d.createElement ('option'); def.value = ''; def.textContent = 'System default'; select.appendChild (def);
				var found = !selected, index = 0;
				q.devices.forEach (function (device) {
					if (device.kind !== kind || !device.deviceId || device.deviceId === 'default') return;
					var option = d.createElement ('option'); option.value = device.deviceId;
					option.textContent = device.label || ((kind === 'audioinput' ? 'Microphone ' : 'Output ') + (++index));
					select.appendChild (option); if (device.deviceId === selected) found = true;
				});
				if (!found) {
					var missing = d.createElement ('option'); missing.value = selected; missing.textContent = 'Selected device unavailable — choose another'; select.appendChild (missing);
				}
				select.value = selected;
				return found;
			}
			function render (message) {
				if (!alive) return;
				var ready = !q.busy && !q.recording ();
				var inputFound = options (input, 'audioinput', q.inputId);
				var outputFound = options (output, 'audiooutput', q.outputId);
				input.disabled = !ready || !media || !media.getUserMedia;
				output.disabled = !ready || !q.canOutput ();
				correction.checked = enabled;
				correction.disabled = !ready;
				alignment.disabled = !ready || !enabled;
				calibrate.disabled = !ready || !enabled || !inputFound || !outputFound || !media || !media.getUserMedia;
				if (d.activeElement !== alignment || alignment.disabled) alignment.value = String(measuredMs());
				enable.disabled = !ready || !media || !media.getUserMedia;
				picker.disabled = !ready || !q.canOutput () || !media || !media.selectAudioOutput;
				refresh.disabled = q.busy;
				outputHelp.textContent = q.canOutput () ? 'Output changes apply to editor playback. Only permitted devices appear; Enable device access can reveal more.' : 'Output switching is not supported in this browser. Playback uses the system output; change it in your system sound settings.';
				status.textContent = message || (q.busy ? 'Waiting for the browser device request…' : q.recording () ? 'Recording is active. Stop the take before changing devices.' : !inputFound || !outputFound ? 'A selected device is unavailable or permission was revoked. Reconnect it or choose System default. No replacement was selected automatically.' : 'Input and output choices reset to System default on reload. Recording alignment is saved in this browser when storage is available.');
			}
			function run (action, success) {
				var promise;
				try { promise = action (); } catch (e) { render (errorText (e)); return; }
				render ();
				Promise.resolve (promise).then (function () { render (success); }, function (e) { render (errorText (e)); });
			}
			function refreshList () { run (q.refresh); }
			function onRecording () { render (); }
			new w.PKSimpleModal ({
				title: 'Audio Preferences', cancelLabel: 'CLOSE', clss: 'sb_devices_modal', buttons: [],
				body: '<p>Choose where your voice comes from and where you hear the mix. Use headphones to avoid speaker bleed. Live mic monitoring stays off.</p>',
				setup: function (modal) {
					function select (labelText) {
						var label = d.createElement ('label'); label.textContent = labelText;
						var select = d.createElement ('select'); select.setAttribute ('aria-label', labelText); label.appendChild (select); modal.el_body.appendChild (label); return select;
					}
					function button (text, action) { var b = d.createElement ('button'); b.textContent = text; b.onclick = action; modal.el_body.appendChild (b); return b; }
					input = select ('Recording input (next take)');
					input.onchange = function () { var id = input.value; run (function () { q.setInput (id); }, 'Recording input selected for the next take.'); };
					output = select ('Playback output');
					output.onchange = function () { var id = output.value; run (function () { return q.setOutput (id); }, 'Playback output changed.'); };
					outputHelp = d.createElement ('p'); modal.el_body.appendChild (outputHelp);
					var toggleLabel = d.createElement ('label'); toggleLabel.className = 'sb_alignment_switch';
					correction = d.createElement ('input'); correction.type = 'checkbox'; correction.setAttribute('role','switch');
					toggleLabel.appendChild(correction); toggleLabel.appendChild(d.createTextNode('Correct recording delay'));
					modal.el_body.appendChild(toggleLabel);
					var help = d.createElement ('p'); help.id = 'sb-alignment-help';
					help.textContent = 'Corrects measured device delay on new Full mix and Punch takes. Snap and existing clips are unchanged. Turning it off keeps your measurement.';
					correction.setAttribute('aria-describedby',help.id); modal.el_body.appendChild(help);
					correction.onchange = function () {
						try { q.setRecordingAlignmentEnabled(correction.checked); render(enabled ? 'Recording correction on.' : 'Recording correction off. Measurement kept.'); }
						catch (err) { render(errorText(err)); }
					};
					var label = d.createElement ('label'); label.textContent = 'Recording alignment (ms)';
					alignment = d.createElement ('input'); alignment.type = 'number'; alignment.min = '0';
					alignment.max = '500'; alignment.step = 'any';
					label.appendChild(alignment); modal.el_body.appendChild(label);
					var tip = d.createElement ('p'); tip.id = 'sb-alignment-measurement';
					tip.textContent = 'Starts at 0 ms. Enter a delay or record a temporary vocal over your beat. Recheck when you change devices.';
					alignment.setAttribute ('aria-describedby',tip.id); modal.el_body.appendChild(tip);
					alignment.onchange = function () {
						try { q.setRecordingAlignmentMs (alignment.valueAsNumber); render ('Recording alignment: '+measuredMs()+' ms for new takes.'); }
						catch (err) { alignment.value = String(measuredMs()); render (errorText(err)); }
					};
					calibrate = button ('Calibrate recording delay', function () {
						if (closeTest) return;
						q.calibrating = true;
						closeTest = w.PKStudioDialogs.calibrate (app, q, measuredMs(), function (saved) {
							q.calibrating = false; closeTest = null;
							render (saved ? 'Saved '+measuredMs()+' ms for new Full mix and Punch takes.' : '');
							if (alive) calibrate.focus ();
						});
					});
					calibrate.className = 'sb_start_calibration';
					calibrate.setAttribute ('aria-haspopup','dialog');
					var timing = d.createElement ('div'); timing.className = 'sb_timing';
					modal.el_body.insertBefore (timing, label);
					timing.append (label, calibrate);
					enable = button ('Enable device access', function () { run (q.enable, 'Device list refreshed. The temporary microphone stream has been stopped.'); });
					enable.title = 'Requests microphone permission briefly to reveal device names. Does not record a take.';
					picker = button ('Choose output in browser…', function () { run (function () { return q.chooseOutput (function () { return alive; }).then (q.refresh); }); });
					refresh = button ('Refresh devices', refreshList);
					var privacy = d.createElement ('p'); privacy.textContent = 'Enable device access briefly opens the microphone to reveal permitted devices, then immediately stops it. Opening this menu does not request permission.'; modal.el_body.appendChild (privacy);
					status = d.createElement ('p'); status.setAttribute ('role', 'status'); modal.el_body.appendChild (status);
					app.ui.KeyHandler.addCallback ('audio-devices', function () { if (closeTest) closeTest (); else modal.Destroy (); }, [27]);
					app.listenFor ('DidActionRecordStart', onRecording); app.listenFor ('DidActionRecordStop', onRecording);
					if (media && media.addEventListener) media.addEventListener ('devicechange', refreshList);
					refreshList ();
				},
				ondestroy: function () {
					alive = false; q.open = false; app.ui.InteractionHandler.on = false;
					if (closeTest) closeTest ();
					app.ui.KeyHandler.removeCallback ('audio-devices');
					app.stopListeningFor ('DidActionRecordStart', onRecording); app.stopListeningFor ('DidActionRecordStop', onRecording);
					if (media && media.removeEventListener) media.removeEventListener ('devicechange', refreshList);
				}
			}).Show ();
		};
	}
	w.PKAudioDevices = { get: function (app) { return app.audioDevices || (app.audioDevices = new Devices (app)); } };
})(window, document);
