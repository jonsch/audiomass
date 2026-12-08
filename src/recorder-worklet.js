class PKRec extends AudioWorkletProcessor {
	constructor ( opts ) {
		super ();
		opts = opts || {};
		this.b = new Float32Array (opts.processorOptions && opts.processorOptions.size || 4096);
		this.i = 0;
		this.done = false;
		this.startFrame = opts.processorOptions && opts.processorOptions.startFrame || 0;
		this.endFrame = Infinity;
		this.port.onmessage = (ev) => {
			if (ev.data && Number.isSafeInteger(ev.data.endFrame)) this.endFrame = ev.data.endFrame;
			else this.flush ();
		};
	}

	flush () {
		if (this.done) return;
		this.done = true;
		if (this.i) {
			var b = this.b.subarray (0, this.i).slice (0);
			this.i = 0;
			this.port.postMessage ( b, [b.buffer] );
		}
		this.port.postMessage (0);
	}

	process ( ins ) {
		if (this.done) return false;
		var ch = ins[0] && ins[0][0];
		if (currentFrame >= this.endFrame) { this.flush (); return false; }
		if (!ch) return true;

		var b = this.b;
		var i = this.i;
		var l = b.length;
		var end = Math.min (ch.length, this.endFrame - currentFrame);
		for (var off = Math.max (0, this.startFrame - currentFrame); off < end;) {
			var n = Math.min (l - i, end - off);
			b.set (ch.subarray (off, off + n), i);
			i += n;
			off += n;
			if (i === l) {
				this.port.postMessage ( b, [b.buffer] );
				b = this.b = new Float32Array ( l );
				i = 0;
			}
		}
		this.i = i;
		if (currentFrame + ch.length >= this.endFrame) { this.flush (); return false; }
		return true;
	}
}

registerProcessor ('pk-recorder', PKRec);
