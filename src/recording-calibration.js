// One dialog, one in-memory scratch take. Never register buffers with the
// project, seek the transport, or use the saved correction to record a test.
(function (w) {
	'use strict';

	w.PKRecordingCalibration = function (app, devices, changed) {
		var ctx = devices.context (), media = navigator.mediaDevices, rate = ctx.sampleRate;
		var beat = null, session = null, take = null, loop = null, nodes = [];

		function available () {
			if (devices.busy) throw new Error ('Wait for the device request to finish.');
			if (devices.recording ()) throw new Error ('Stop recording before calibrating.');
			if (app.multitrack.IsOn && !app.multitrack.IsOn ())
				throw new Error ('Switch to multitrack and place the playhead on your beat before calibrating.');
			var wave = app.engine && app.engine.wavesurfer;
			if (app.multitrack.IsPlaying () || (wave && wave.isPlaying && wave.isPlaying ()))
				throw new Error ('Stop project playback before calibrating.');
		}

		function audible (channel) {
			return channel.some (function (sample) { return Math.abs (sample) > 0.0005; });
		}

		function prepare () {
			available ();
			if (beat) return beat;
			var from = app.multitrack.GetCursor ();
			var section = app.multitrack.Mixdown ([from, from + 4]);
			if (section) {
				for (var i = 0; i < section.numberOfChannels; ++i) {
					if (audible (section.getChannelData (i))) {
						beat = section;
						return beat;
					}
				}
			}
			throw new Error ('Move the playhead to an audible part of your beat, then try again.');
		}

		function source (buffer, when, level, offset, phase, fade) {
			var src = ctx.createBufferSource (), gain = ctx.createGain ();
			var part = {src:src, gain:gain};
			src.buffer = buffer;
			if (offset !== undefined) {
				src.loop = true;
				src.loopStart = offset;
				src.loopEnd = offset + beat.duration;
			}
			gain.gain.value = level;
			if (fade) {
				gain.gain.setValueAtTime (0, when);
				gain.gain.linearRampToValueAtTime (level, when + fade);
			}
			src.connect (gain);
			gain.connect (ctx.destination);
			nodes.push (part);
			src.onended = function () {
				src.disconnect ();
				gain.disconnect ();
				var i = nodes.indexOf (part);
				if (i !== -1) nodes.splice (i, 1);
			};
			src.start (when, (offset || 0) + (phase || 0));
			return part;
		}

		function silence () {
			loop = null;
			while (nodes.length) {
				var part = nodes.pop ();
				part.src.onended = null;
				try { part.src.stop (); } catch (e) {}
				part.src.disconnect ();
				part.gain.disconnect ();
			}
		}

		function cancel () {
			silence ();
			take = null;
			if (session) {
				session.audio = null;
				session = null;
				app.rec.stopCapture ();
			}
		}

		function sameRoute (run) {
			return !!run && run.input === devices.inputId && run.output === devices.outputId;
		}

		function routeChanged () {
			if (!session && !take) return;
			cancel ();
			changed ('Audio devices changed. Check your input and output, then record again.');
		}

		function record () {
			prepare ();
			cancel ();
			// Reserve the entire 0–500 ms correction range beyond the beat. Even
			// at the largest adjustment, the final syllable stays in the loop.
			var frames = Math.round (beat.duration * rate) + Math.round (0.5 * rate);
			var run = session = {
				input:devices.inputId, output:devices.outputId, when:null,
				audio:ctx.createBuffer (1, frames, rate), written:0
			};
			function fail (error) {
				if (session !== run) return;
				session = null;
				silence ();
				changed (error && error.name === 'NotAllowedError' ?
					'Microphone permission denied. Allow microphone access and try again.' :
					(error && error.message || 'Could not record. Check your microphone and try again.'));
			}
			function finish () {
				if (session !== run) return;
				if (!sameRoute (run)) return routeChanged ();
				if (run.written !== frames) return fail (new Error ('Recording interrupted. Try again.'));
				if (!audible (run.audio.getChannelData (0)))
					return fail (new Error ('No vocal detected. Check your microphone and record again.'));
				session = null;
				take = run;
				silence ();
				changed ();
			}
			var started = app.rec.startCapture ({
				ctx:ctx, chunkSize:2048, startDelay:1, requireWorklet:true, musicInput:true,
				onstart:function (when) {
					if (session !== run) return;
					run.when = when;
					source (beat, when, 1);
					app.rec.stopCapture (finish, Math.round (when * rate) + frames);
					changed ();
				},
				ondata:function (chunk) {
					if (session !== run) return;
					run.audio.getChannelData (0).set (chunk, run.written);
					run.written += chunk.length;
				},
				onended:function () {
					if (session !== run) return;
					cancel ();
					changed ('The microphone disconnected. Reconnect it and record again.');
				},
				onerror:fail
			});
			if (!started) fail (new Error ('Could not start a test recording.'));
		}

		function preview (ms) {
			available ();
			if (!sameRoute (take)) throw new Error ('Record a new test on this audio route first.');
			if (!Number.isFinite (ms) || ms < 0 || ms > 500) throw new Error ('Choose a delay from 0 to 500 ms.');
			if (ctx.state !== 'running') throw new Error ('Audio paused. Record again to resume.');
			var at = ctx.currentTime + 0.01;
			// Match the recorder's integer frame rounding. Don’t restart the beat
			// while dragging: crossfade just the voice at the current loop phase.
			var offset = Math.round (ms * rate / 1000) / rate;
			if (!loop) {
				loop = {when:at};
				source (beat, at, 0.5, 0);
			}
			var prev = loop.voice, fade = prev ? 0.005 : 0;
			var phase = (at - loop.when) % beat.duration;
			loop.voice = source (take.audio, at, 0.5, offset, phase, fade);
			if (prev) {
				var volume = prev.gain.gain;
				if (volume.cancelAndHoldAtTime) volume.cancelAndHoldAtTime (at);
				else volume.setValueAtTime (0.5, at);
				volume.linearRampToValueAtTime (0, at + fade);
				prev.src.stop (at + fade);
			}
		}

		function position () {
			if (session && session.when !== null) return ctx.currentTime - session.when;
			return loop ? Math.max (0, ctx.currentTime - loop.when) % beat.duration : null;
		}

		function interrupted () {
			if (ctx.state === 'running' || (!session && !loop)) return;
			cancel ();
			changed ('Audio paused. Record again to resume.');
		}
		function projectChanged () {
			cancel ();
			beat = null;
			changed ('The project changed. Start a new calibration.');
		}
		if (media) media.addEventListener ('devicechange', routeChanged);
		ctx.addEventListener ('sinkchange', routeChanged);
		ctx.addEventListener ('statechange', interrupted);
		app.listenFor ('DidChangeAudioRoute', routeChanged);
		app.listenFor ('DidUpdateMultitrack', projectChanged);
		app.listenFor ('DidPlay', projectChanged);
		function clear () {
			cancel ();
			beat = null;
			if (media) media.removeEventListener ('devicechange', routeChanged);
			ctx.removeEventListener ('sinkchange', routeChanged);
			ctx.removeEventListener ('statechange', interrupted);
			app.stopListeningFor ('DidChangeAudioRoute', routeChanged);
			app.stopListeningFor ('DidUpdateMultitrack', projectChanged);
			app.stopListeningFor ('DidPlay', projectChanged);
		}

		return {prepare:prepare, record:record, preview:preview, stop:silence,
			cancel:cancel, clear:clear, position:position,
			hasTake:function () { return sameRoute (take); },
			beat:function () { return beat; },
			vocal:function () { return session ? session.audio : sameRoute (take) ? take.audio : null; },
			recording:function () { return !!session; }, playing:function () { return !!loop; }};
	};
})(window);
