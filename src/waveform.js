// Draw min/max over the exact sample interval covered by each device pixel.
// Only whole, aligned blocks are cached. The partial edges are always read
// from PCM so a transient never spreads into a neighboring column.
(function (w) {
	'use strict';
	var cache = new WeakMap (), block = 128;

	function peaks (buffer) {
		var saved = cache.get (buffer);
		if (!saved) {
			// Lazy: zoomed-in views never scan a whole song to show a few seconds.
			var n = Math.ceil (buffer.length / block);
			saved = {min:new Float32Array (n), max:new Float32Array (n), ready:new Uint8Array (n)};
			cache.set (buffer, saved);
		}
		return saved;
	}

	w.PKDrawWaveform = function (ctx, buffer, start, secondsPerPixel, width, height, live, stop) {
		var left = buffer.getChannelData (0);
		var right = buffer.numberOfChannels > 1 ? buffer.getChannelData (1) : null;
		var first = start * buffer.sampleRate, step = secondsPerPixel * buffer.sampleRate;
		var limit = stop === undefined ? left.length : Math.min (left.length, Math.ceil (stop * buffer.sampleRate));
		var table = !live && step >= block * 2 ? peaks (buffer) : null;
		var mid = height / 2, from = Math.max (0, Math.ceil (first));
		for (var x = 0; x < width; ++x) {
			var to = Math.min (limit, Math.ceil (first + (x + 1) * step));
			var high = 0, low = 0;
			while (from < to) {
				var idx = Math.floor (from / block);
				var full = table && from === idx * block && from + block <= to;
				if (full && table.ready[idx]) {
					high = Math.max (high, table.max[idx]);
					low = Math.min (low, table.min[idx]);
					from += block;
					continue;
				}
				var end = table ? Math.min (to, (idx + 1) * block) : to;
				var max = 0, min = 0;
				for (; from < end; ++from) {
					var a = left[from], b = right ? right[from] : a;
					if (a > max) max = a;
					if (b > max) max = b;
					if (a < min) min = a;
					if (b < min) min = b;
				}
				if (full) {
					table.min[idx] = min; table.max[idx] = max; table.ready[idx] = 1;
				}
				high = Math.max (high, max); low = Math.min (low, min);
			}
			var top = Math.floor (mid - high * mid);
			ctx.fillRect (x, top, 1, Math.max (1, Math.ceil (mid - low * mid) - top));
		}
	};
})(window);
