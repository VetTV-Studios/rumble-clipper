/* Clipper for Rumble — clip export engine.
 *
 * Renders captured segment(s) through a <canvas> at the target aspect
 * (16:9 horizontal, 9:16 vertical, 1:1, 4:5), mixing the source audio
 * track in, and records with MediaRecorder. Everything happens locally.
 *
 * Pure geometry helpers are unit-tested in test/logic.test.js.
 */
(function (global) {
  'use strict';
  var U = global.RCUtil || (typeof require !== 'undefined' ? require('./util.js') : null);
  var clamp = U ? U.clamp : function (v, a, b) { return Math.min(b, Math.max(a, v)); };

  var FORMATS = {
    '16x9': { label: '16:9 Horizontal', w: 1920, h: 1080, fileLabel: '16x9' },
    '9x16': { label: '9:16 Vertical', w: 1080, h: 1920, fileLabel: '9x16' },
    '1x1': { label: '1:1 Square', w: 1080, h: 1080, fileLabel: '1x1' },
    '4x5': { label: '4:5 Portrait', w: 1080, h: 1350, fileLabel: '4x5' }
  };

  /**
   * Output size: never upscale beyond the source's capable resolution.
   * Keeps the format aspect; width is capped by format w and by what the
   * source can supply for a "fill" crop (source height drives vertical).
   */
  function outputSize(srcW, srcH, formatKey) {
    var f = FORMATS[formatKey] || FORMATS['16x9'];
    var aspect = f.w / f.h;
    var w = f.w, h = f.h;
    if (srcW > 0 && srcH > 0) {
      // For fill, the limiting source dimension is the one that maps to
      // the smaller side of the target. Cap so we upscale at most 1x.
      var maxWFromSrc = aspect >= 1 ? srcW : Math.round(srcH * aspect);
      var maxHFromSrc = aspect >= 1 ? Math.round(srcW / aspect) : srcH;
      w = Math.min(w, Math.max(320, maxWFromSrc));
      h = Math.round(w / aspect);
      if (h > maxHFromSrc && aspect < 1) { h = Math.max(320, maxHFromSrc); w = Math.round(h * aspect); }
    }
    // Encoders like even dimensions.
    return { w: w - (w % 2), h: h - (h % 2) };
  }

  /**
   * Compute draw rectangles for one frame.
   * layout: 'fill' (crop to fill) | 'fit-blur' | 'fit-bars'
   * focusX/focusY: 0..1 crop focus for fill (0.5 = centre)
   * zoom: >=1 extra magnification for fill (1 = none)
   * Returns { main:{sx,sy,sw,sh,dx,dy,dw,dh}, bg?:{...same} }
   * bg is the full-frame blurred backdrop for fit-blur.
   */
  function computeDrawRects(srcW, srcH, dstW, dstH, layout, focusX, focusY, zoom) {
    focusX = clamp(focusX == null ? 0.5 : focusX, 0, 1);
    focusY = clamp(focusY == null ? 0.5 : focusY, 0, 1);
    zoom = clamp(zoom || 1, 1, 4);
    var srcAspect = srcW / srcH, dstAspect = dstW / dstH;

    if (layout === 'fill') {
      var sw, sh;
      if (srcAspect > dstAspect) { sh = srcH; sw = sh * dstAspect; }
      else { sw = srcW; sh = sw / dstAspect; }
      sw /= zoom; sh /= zoom;
      var sx = (srcW - sw) * focusX, sy = (srcH - sh) * focusY;
      return { main: { sx: sx, sy: sy, sw: sw, sh: sh, dx: 0, dy: 0, dw: dstW, dh: dstH } };
    }

    // fit: whole source visible at zoom=1; zoom>1 magnifies proportionally
    // and crops overflow cleanly so the source aspect ratio is never distorted.
    var scale = Math.min(dstW / srcW, dstH / srcH) * zoom;
    var scaledW = srcW * scale, scaledH = srcH * scale;
    var dw = Math.min(dstW, scaledW), dh = Math.min(dstH, scaledH);
    var fitSw = Math.min(srcW, dw / scale), fitSh = Math.min(srcH, dh / scale);
    var fitSx = (srcW - fitSw) * focusX, fitSy = (srcH - fitSh) * focusY;
    var res = {
      main: {
        sx: fitSx, sy: fitSy, sw: fitSw, sh: fitSh,
        dx: (dstW - dw) * focusX, dy: (dstH - dh) * focusY, dw: dw, dh: dh
      }
    };
    if (layout === 'fit-blur') {
      // backdrop = fill-cropped copy, drawn blurred + darkened by caller
      var bsw, bsh;
      if (srcAspect > dstAspect) { bsh = srcH; bsw = bsh * dstAspect; }
      else { bsw = srcW; bsh = bsw / dstAspect; }
      res.bg = {
        sx: (srcW - bsw) / 2, sy: (srcH - bsh) / 2, sw: bsw, sh: bsh,
        dx: 0, dy: 0, dw: dstW, dh: dstH
      };
    }
    return res;
  }

  /** Map a global time (across segments) to {index, offset}. */
  function locateTime(durations, t) {
    var total = durations.reduce(function (a, b) { return a + b; }, 0);
    t = clamp(t, 0, Math.max(0, total - 0.001));
    var acc = 0;
    for (var i = 0; i < durations.length; i++) {
      if (t < acc + durations[i] || i === durations.length - 1) {
        return { index: i, offset: t - acc, total: total };
      }
      acc += durations[i];
    }
    return { index: 0, offset: 0, total: total };
  }

  function totalDuration(durations) {
    return durations.reduce(function (a, b) { return a + (b || 0); }, 0);
  }

  /**
   * Compute split-screen dual-crop rectangles (facecam top + main content bottom).
   * Designed for 9:16 / 4:5 streamer clips where a facecam sits in one corner.
   */
  function computeSplitRects(srcW, srcH, dstW, dstH, opts) {
    opts = opts || {};
    var corner = opts.camCorner || 'top-right';
    var camSize = clamp(opts.camSize == null ? 0.30 : Number(opts.camSize), 0.18, 0.50);
    var splitRatio = clamp(opts.splitRatio == null ? 0.36 : Number(opts.splitRatio), 0.25, 0.50);
    var topH = Math.max(2, Math.round(dstH * splitRatio / 2) * 2);
    var botH = Math.max(2, dstH - topH);

    // Aspect-matched facecam crop from the chosen source corner.
    var topAspect = dstW / topH;
    var cw = srcW * camSize;
    var ch = cw / topAspect;
    if (ch > srcH * 0.55) { ch = srcH * 0.55; cw = ch * topAspect; }
    if (cw > srcW) { cw = srcW; ch = cw / topAspect; }
    var cx = /right$/i.test(corner) ? (srcW - cw) : 0;
    var cy = /^bottom/i.test(corner) ? (srcH - ch) : 0;

    var botMain = computeDrawRects(srcW, srcH, dstW, botH, 'fill', opts.focusX, opts.focusY, opts.zoom).main;
    botMain.dy = topH;

    return {
      top: { sx: cx, sy: cy, sw: cw, sh: ch, dx: 0, dy: 0, dw: dstW, dh: topH },
      bottom: botMain,
      dividerY: topH
    };
  }

  var pure = {
    FORMATS: FORMATS, outputSize: outputSize,
    computeDrawRects: computeDrawRects, computeSplitRects: computeSplitRects,
    locateTime: locateTime, totalDuration: totalDuration
  };
  global.RCExportMath = pure;
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;

  /* ------------- browser-only rendering below ------------- */
  if (typeof document === 'undefined') return;

  /**
   * MediaRecorder WebMs often report duration = Infinity until seeked.
   * Force the browser to compute it, then restore position.
   */
  function probeDuration(video) {
    return new Promise(function (resolve) {
      if (isFinite(video.duration) && video.duration > 0) return resolve(video.duration);
      var onChange = function () {
        if (isFinite(video.duration) && video.duration > 0) {
          video.removeEventListener('durationchange', onChange);
          try { video.currentTime = 0; } catch (e) { /* noop */ }
          resolve(video.duration);
        }
      };
      video.addEventListener('durationchange', onChange);
      try { video.currentTime = 1e7; } catch (e) { resolve(0); }
      setTimeout(function () {
        video.removeEventListener('durationchange', onChange);
        resolve(isFinite(video.duration) ? video.duration : 0);
      }, 4000);
    });
  }

  function loadSegment(video, blob, skipProbe) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var cleanup = function () {
        video.removeEventListener('loadedmetadata', onMeta);
        video.removeEventListener('error', onErr);
      };
      var onMeta = function () {
        cleanup();
        if (skipProbe) return resolve({ url: url, duration: isFinite(video.duration) ? video.duration : 0 });
        probeDuration(video).then(function (d) { resolve({ url: url, duration: d }); });
      };
      var onErr = function () { cleanup(); URL.revokeObjectURL(url); reject(new Error('Could not load captured segment.')); };
      video.addEventListener('loadedmetadata', onMeta);
      video.addEventListener('error', onErr);
      video.src = url;
    });
  }

  /** Probe every segment's real duration + dimensions (revokes temp URLs). */
  function probeSegments(blobs) {
    var video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.preload = 'auto';
    var results = [];
    var chain = Promise.resolve();
    blobs.forEach(function (blob, i) {
      chain = chain.then(function () {
        return loadSegment(video, blob).then(function (r) {
          results[i] = {
            duration: r.duration,
            width: video.videoWidth, height: video.videoHeight
          };
          URL.revokeObjectURL(r.url);
        });
      });
    });
    return chain.then(function () {
      video.removeAttribute('src'); video.load();
      return results;
    });
  }

  // Tiny reusable offscreen canvas for 50x faster Gaussian blur backdrops.
  var blurCanvas = null, blurCtx = null;
  function drawFastBlurBackdrop(ctx, video, sx, sy, sw, sh, dstW, dstH) {
    var bw = 128;
    var bh = Math.max(72, Math.round(bw * (dstH / Math.max(1, dstW))));
    if (!blurCanvas) {
      blurCanvas = document.createElement('canvas');
      blurCtx = blurCanvas.getContext('2d');
    }
    if (blurCanvas.width !== bw || blurCanvas.height !== bh) {
      blurCanvas.width = bw;
      blurCanvas.height = bh;
    }
    blurCtx.save();
    blurCtx.filter = 'blur(6px) brightness(0.55) saturate(1.2)';
    blurCtx.drawImage(video, sx, sy, sw, sh, -bw * 0.08, -bh * 0.08, bw * 1.16, bh * 1.16);
    blurCtx.restore();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(blurCanvas, 0, 0, bw, bh, 0, 0, dstW, dstH);
  }

  function drawFrame(ctx, video, opts, size) {
    var c = opts.sourceCrop;
    var effW = c && c.sw > 0 ? c.sw : video.videoWidth;
    var effH = c && c.sh > 0 ? c.sh : video.videoHeight;
    var ox = c && c.sw > 0 ? c.sx : 0;
    var oy = c && c.sh > 0 ? c.sy : 0;
    ctx.save();
    if (opts.layout === 'split-facecam') {
      var sp = computeSplitRects(effW, effH, size.w, size.h, opts);
      ctx.drawImage(video, ox + sp.top.sx, oy + sp.top.sy, sp.top.sw, sp.top.sh,
        sp.top.dx, sp.top.dy, sp.top.dw, sp.top.dh);
      ctx.drawImage(video, ox + sp.bottom.sx, oy + sp.bottom.sy, sp.bottom.sw, sp.bottom.sh,
        sp.bottom.dx, sp.bottom.dy, sp.bottom.dw, sp.bottom.dh);
      var divH = Math.max(2, Math.round(size.h * 0.0025));
      ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
      ctx.fillRect(0, sp.dividerY - divH, size.w, divH * 2);
      ctx.fillStyle = 'rgba(141, 198, 63, 0.85)';
      ctx.fillRect(0, sp.dividerY - Math.floor(divH / 2), size.w, divH);
      drawOverlays(ctx, size, opts);
      ctx.restore();
      return;
    }
    var rects = computeDrawRects(effW, effH,
      size.w, size.h, opts.layout, opts.focusX, opts.focusY, opts.zoom);
    if (opts.layout === 'fit-blur' && rects.bg) {
      var b = rects.bg;
      drawFastBlurBackdrop(ctx, video, ox + b.sx, oy + b.sy, b.sw, b.sh, size.w, size.h);
    } else if (opts.layout === 'fit-bars') {
      ctx.fillStyle = opts.barColor || '#000000';
      ctx.fillRect(0, 0, size.w, size.h);
    }
    var m = rects.main;
    ctx.drawImage(video, ox + m.sx, oy + m.sy, m.sw, m.sh, m.dx, m.dy, m.dw, m.dh);
    drawOverlays(ctx, size, opts);
    ctx.restore();
  }

  function wrapText(ctx, text, maxWidth) {
    var words = String(text).split(/\s+/), lines = [], line = '';
    words.forEach(function (w) {
      var test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; }
      else line = test;
    });
    if (line) lines.push(line);
    return lines.slice(0, 3);
  }

  function drawOverlays(ctx, size, opts) {
    var pad = Math.round(size.w * 0.045);
    if (opts.captionText) {
      var style = opts.captionStyle || 'pill';
      var fontPx = Math.max(20, Math.round(size.w * (style === 'outline' ? 0.048 : 0.042)));
      ctx.font = (style === 'outline' ? '800 ' : '700 ') + fontPx + 'px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      var lines = wrapText(ctx, opts.captionText, size.w - pad * 2);
      var lh = fontPx * 1.25, boxH = lines.length * lh + pad * 0.8;
      var y = opts.captionPosition === 'top' ? pad : size.h - boxH - pad - (opts.attribution ? fontPx * 1.15 : 0);
      if (style === 'bar') {
        ctx.fillStyle = 'rgba(10,14,10,0.82)';
        ctx.fillRect(0, y - pad * 0.35, size.w, boxH);
        ctx.fillStyle = '#8dc63f';
        ctx.fillRect(0, y - pad * 0.35, size.w, Math.max(2, Math.round(fontPx * 0.09)));
        ctx.fillStyle = '#ffffff';
        lines.forEach(function (line, i) { ctx.fillText(line, size.w / 2, y + i * lh); });
      } else if (style === 'outline') {
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(4, Math.round(fontPx * 0.16));
        ctx.strokeStyle = 'rgba(0,0,0,0.9)';
        ctx.shadowColor = 'rgba(0,0,0,0.65)'; ctx.shadowBlur = Math.round(fontPx * 0.25);
        ctx.fillStyle = '#ffffff';
        lines.forEach(function (line, i) {
          ctx.strokeText(line, size.w / 2, y + i * lh);
          ctx.fillText(line, size.w / 2, y + i * lh);
        });
        ctx.shadowBlur = 0;
      } else {
        ctx.fillStyle = 'rgba(0,0,0,0.62)';
        roundRect(ctx, pad * 0.5, y - pad * 0.35, size.w - pad, boxH, Math.round(fontPx * 0.35));
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        lines.forEach(function (line, i) { ctx.fillText(line, size.w / 2, y + i * lh); });
      }
    }
    if (opts.attribution) {
      var apx = Math.max(14, Math.round(size.w * 0.026));
      ctx.font = '500 ' + apx + 'px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      ctx.shadowColor = 'rgba(0,0,0,0.8)'; ctx.shadowBlur = 6;
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.fillText(opts.attribution, size.w / 2, size.h - Math.round(size.h * 0.018));
      ctx.shadowBlur = 0;
    }
  }

  /**
   * Preview-only safe-zone overlay (TikTok / Shorts / Reels UI chrome).
   * Drawn ONLY on the editor preview canvas — never burned into exports.
   */
  function drawSafeZones(ctx, size, format) {
    ctx.save();
    ctx.fillStyle = 'rgba(255, 82, 82, 0.16)';
    ctx.strokeStyle = 'rgba(141, 198, 63, 0.72)';
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = Math.max(1.5, size.w * 0.003);
    if (format === '9x16') {
      var topH = Math.round(size.h * 0.12);
      var botH = Math.round(size.h * 0.22);
      var rightW = Math.round(size.w * 0.15);
      ctx.fillRect(0, 0, size.w, topH);
      ctx.fillRect(0, size.h - botH, size.w, botH);
      ctx.fillRect(size.w - rightW, topH, rightW, size.h - topH - botH);
      ctx.strokeRect(Math.round(size.w * 0.04), topH, size.w - rightW - Math.round(size.w * 0.04), size.h - topH - botH);
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.font = '600 ' + Math.max(11, Math.round(size.w * 0.024)) + 'px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('SHORTS / REELS / TIKTOK SAFE ZONE', (size.w - rightW) / 2, topH + 14);
    } else {
      var mX = Math.round(size.w * 0.05), mY = Math.round(size.h * 0.08);
      ctx.strokeRect(mX, mY, size.w - mX * 2, size.h - mY * 2);
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(255,255,255,0.82)';
      ctx.font = '600 ' + Math.max(11, Math.round(size.w * 0.02)) + 'px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText('TITLE SAFE AREA', size.w / 2, mY + 6);
    }
    ctx.restore();
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /** Wait (briefly) for a capture stream to expose an audio track. */
  function waitForAudioTracks(stream, ms) {
    if (!stream) return Promise.resolve([]);
    if (stream.getAudioTracks().length) return Promise.resolve(stream.getAudioTracks());
    return new Promise(function (resolve) {
      var done = false;
      var iv = setInterval(function () { if (stream.getAudioTracks().length) finish(); }, 50);
      function finish() {
        if (done) return; done = true; clearInterval(iv);
        if (stream.removeEventListener) stream.removeEventListener('addtrack', finish);
        resolve(stream.getAudioTracks());
      }
      if (stream.addEventListener) stream.addEventListener('addtrack', finish);
      setTimeout(finish, ms);
    });
  }

  function buildWebAudioFromElement(video, targetGain, initialGain, normalize, prebuiltAc) {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC && !prebuiltAc) return Promise.resolve(null);
    var ac = prebuiltAc || null;
    if (!ac) {
      try { ac = new AC(); } catch (e) { return Promise.resolve(null); }
    }
    var resumed = ac.state === 'running'
      ? Promise.resolve()
      : Promise.race([
          ac.resume ? ac.resume().catch(function () { /* noop */ }) : Promise.resolve(),
          new Promise(function (res) { setTimeout(res, 400); })
        ]);
    return resumed.then(function () {
      if (ac.state !== 'running') {
        try { ac.close(); } catch (e) { /* noop */ }
        return null;
      }
      try {
        var sourceNode = ac.createMediaElementSource(video);
        var tail = sourceNode;
        if (normalize) {
          var comp = ac.createDynamicsCompressor();
          comp.threshold.value = -20;
          comp.knee.value = 24;
          comp.ratio.value = 6;
          comp.attack.value = 0.005;
          comp.release.value = 0.15;
          tail.connect(comp);
          tail = comp;
        }
        var gainNode = ac.createGain();
        gainNode.gain.value = initialGain;
        tail.connect(gainNode);
        var dest = ac.createMediaStreamDestination();
        gainNode.connect(dest);
        var outTracks = dest.stream.getAudioTracks();
        if (!outTracks.length) {
          try { ac.close(); } catch (e) { /* noop */ }
          return null;
        }
        return { tracks: outTracks, rawTracks: [], audioCtx: ac, gainNode: gainNode, targetGain: targetGain };
      } catch (e) {
        try { ac.close(); } catch (e2) { /* noop */ }
        return null;
      }
    });
  }

  /**
   * Acquire audio track(s) for the export recording. MUST be called only
   * after media has loaded — captureStream() on an empty element has no
   * audio tracks yet (that ordering shipped silent exports in v1.0.0).
   * When gain boost, normalization, or edge fades are enabled, routes the
   * attached <video> through WebAudio (with safe fallback to captureStream).
   */
  function acquireAudioTracks(video, opts) {
    opts = opts || {};
    var gainVal = clamp(opts.audioGain == null ? 1 : Number(opts.audioGain), 0.25, 2.5);
    var wantNorm = !!opts.audioNormalize;
    var wantFade = !!opts.audioFade;
    var needsWebAudio = wantNorm || wantFade || Math.abs(gainVal - 1) > 0.01;
    var initGain = wantFade ? 0.001 : gainVal;
    var prebuiltAc = opts.audioCtx || null;

    function closePrebuilt() {
      if (prebuiltAc) { try { prebuiltAc.close(); } catch (e) { /* noop */ } prebuiltAc = null; }
    }

    function captureStreamFallback() {
      var stream = null;
      try { stream = video.captureStream ? video.captureStream() : (video.mozCaptureStream ? video.mozCaptureStream() : null); }
      catch (e) { stream = null; }
      var primed = Promise.resolve();
      try { var p = video.play(); if (p && p.catch) primed = p.catch(function () { /* retried in loop */ }); } catch (e) { /* noop */ }
      return primed.then(function () { return waitForAudioTracks(stream, 1500); }).then(function (tracks) {
        try { video.pause(); } catch (e) { /* noop */ }
        if (tracks.length) {
          closePrebuilt();
          return { tracks: tracks, rawTracks: [], audioCtx: null, gainNode: null, targetGain: gainVal };
        }
        var acToUse = prebuiltAc; prebuiltAc = null;
        return buildWebAudioFromElement(video, gainVal, initGain, wantNorm, acToUse).then(function (wa) {
          return wa || { tracks: [], rawTracks: [], audioCtx: null, gainNode: null, targetGain: gainVal };
        });
      });
    }

    if (needsWebAudio) {
      var acToUse = prebuiltAc; prebuiltAc = null;
      return buildWebAudioFromElement(video, gainVal, initGain, wantNorm, acToUse).then(function (wa) {
        if (wa) return wa;
        return captureStreamFallback();
      });
    }
    return captureStreamFallback();
  }

  /**
   * Render an export.
   * opts: { format, layout, focusX, focusY, zoom, barColor,
   *         captionText, captionPosition, attribution,
   *         startSec, endSec, preferMp4, videoBitsPerSecond,
   *         sourceCrop?, onProgress(0..1) }
   * Returns { promise<Blob>, cancel() }
   */
  function exportClip(blobs, probed, opts) {
    var cancelled = false;
    var durations = probed.map(function (p) { return p.duration; });
    var total = totalDuration(durations);
    var startSec = clamp(opts.startSec || 0, 0, total);
    var endSec = clamp(opts.endSec == null ? total : opts.endSec, startSec + 0.1, total);
    var src = probed[0] || { width: 1280, height: 720 };
    var size = outputSize(src.width, src.height, opts.format);

    var promise = (async function () {
      var video = document.createElement('video');
      video.playsInline = true; video.preload = 'auto';
      video.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:2px;height:2px;opacity:0;pointer-events:none';
      if (document.body) document.body.appendChild(video);
      var canvas = document.createElement('canvas');
      canvas.width = size.w; canvas.height = size.h;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, size.w, size.h);

      var loc = locateTime(durations, startSec);
      var segIndex = loc.index;
      var segStartOffset = loc.offset;
      var elapsedBeforeSeg = startSec - segStartOffset;

      // Load media BEFORE acquiring capture audio: captureStream() on an
      // empty element exposes no audio tracks, which silently produced
      // video-only exports (v1.0.0 bug — user clips had no sound).
      // Run probeDuration on preloaded segment when seeking into an Infinity-duration WebM
      // (before recorder.start() so it never affects the recorded output!).
      var reportStatus = function (msg) { if (opts.onStatus) opts.onStatus(msg); };
      reportStatus('Loading clip…');
      video.muted = false; video.volume = 1;
      var needInitialProbe = segStartOffset > 0.15;
      var preloaded = await loadSegment(video, blobs[segIndex], !needInitialProbe);
      var preloadedFor = segIndex;
      var effectiveStartOffset = segStartOffset <= 0.15 ? 0 : segStartOffset;
      if (effectiveStartOffset > 0) {
        reportStatus('Seeking…');
        await seek(video, effectiveStartOffset);
      }
      reportStatus('Preparing audio…');
      var audio = await acquireAudioTracks(video, opts);
      var fadeSec = opts.audioFade ? Math.min(0.25, (endSec - startSec) * 0.2) : 0;
      var fadedIn = false, fadedOut = false;

      var canvasStream = canvas.captureStream(30);
      var tracks = canvasStream.getVideoTracks().slice().concat(audio.tracks);
      var combined = new MediaStream(tracks);
      var mime = U.pickMimeType(opts.preferMp4);
      var recorder;
      try {
        recorder = new MediaRecorder(combined, {
          mimeType: mime || undefined,
          videoBitsPerSecond: opts.videoBitsPerSecond || 8000000,
          audioBitsPerSecond: 128000
        });
      } catch (recErr) {
        mime = U.pickMimeType(false);
        recorder = new MediaRecorder(combined, mime ? { mimeType: mime } : undefined);
      }
      var chunks = [];
      var recorderError = null;
      recorder.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      recorder.onerror = function (e) {
        recorderError = (e && e.error && e.error.message) || 'MediaRecorder encoding error';
      };
      var stopped = new Promise(function (res) { recorder.onstop = res; });

      recorder.start(500);
      reportStatus('Rendering…');

      var rafId = 0, lastDrawAt = 0;
      var draw = function (ts) {
        if (cancelled) return;
        if (!lastDrawAt || (ts - lastDrawAt) >= 30) {
          if (video.readyState >= 2 && video.videoWidth) {
            drawFrame(ctx, video, opts, size);
            lastDrawAt = ts || performance.now();
          }
        }
        rafId = requestAnimationFrame(draw);
      };

      var stallError = null;
      try {
        while (segIndex < blobs.length && !cancelled && !recorderError && !stallError) {
          var loaded;
          var usedPreloaded = false;
          if (preloaded && segIndex === preloadedFor) {
            loaded = preloaded; preloaded = null; usedPreloaded = true;
          } else {
            if (recorder.state === 'recording') { try { recorder.pause(); } catch (e) { /* noop */ } }
            loaded = await loadSegment(video, blobs[segIndex], true);
          }
          var segDur = durations[segIndex] || loaded.duration || 0;
          var segGlobalStart = durations.slice(0, segIndex).reduce(function (a, b) { return a + b; }, 0);
          var playFrom = segIndex === loc.index ? effectiveStartOffset : 0;
          var playTo = Math.min(segDur, endSec - segGlobalStart);
          if (playTo <= playFrom) { URL.revokeObjectURL(loaded.url); segIndex++; continue; }
          if (!usedPreloaded || Math.abs((video.currentTime || 0) - playFrom) > 0.15) {
            await seek(video, playFrom);
          }
          video.muted = false; video.volume = 1;
          var playErr = null;
          try {
            await video.play();
          } catch (pe) {
            playErr = pe;
            // Retry once after brief tick in case media element was still finishing seek
            await new Promise(function (r) { setTimeout(r, 120); });
            try { await video.play(); playErr = null; } catch (pe2) { playErr = pe2; }
          }
          if (playErr) {
            stallError = 'Could not start clip playback for export (' + ((playErr && playErr.message) || 'autoplay blocked') + '). Click Play on the preview once, then try Export again.';
            URL.revokeObjectURL(loaded.url);
            break;
          }
          if (recorder.state === 'paused') { try { recorder.resume(); } catch (e) { /* noop */ } }
          if (audio.gainNode && audio.audioCtx && fadeSec > 0 && !fadedIn) {
            fadedIn = true;
            var nowIn = audio.audioCtx.currentTime;
            audio.gainNode.gain.cancelScheduledValues(nowIn);
            audio.gainNode.gain.setValueAtTime(0.001, nowIn);
            audio.gainNode.gain.linearRampToValueAtTime(audio.targetGain, nowIn + fadeSec);
          }
          cancelAnimationFrame(rafId);
          lastDrawAt = 0;
          rafId = requestAnimationFrame(draw);

          var lastCt = video.currentTime || 0;
          var lastAdvanceAt = Date.now();
          var playKickDone = false;
          await waitUntil(video, playTo, function () {
            if (recorderError) return true;
            var ct = video.currentTime || 0;
            if (Math.abs(ct - lastCt) > 0.01) {
              lastCt = ct;
              lastAdvanceAt = Date.now();
            } else {
              var stuckMs = Date.now() - lastAdvanceAt;
              if (stuckMs > 1500 && !playKickDone && !video.ended) {
                playKickDone = true;
                try { video.play().catch(function () {}); } catch (e) { /* noop */ }
              }
              if (stuckMs > 5000) {
                stallError = 'Playback stalled during export at ' + ct.toFixed(1) + 's. Keep this tab active and try again (or switch File type to WebM).';
                return true;
              }
            }
            var g = segGlobalStart + ct;
            if (audio.gainNode && audio.audioCtx && fadeSec > 0 && !fadedOut && (endSec - g) <= fadeSec + 0.04) {
              fadedOut = true;
              var nowOut = audio.audioCtx.currentTime;
              audio.gainNode.gain.cancelScheduledValues(nowOut);
              audio.gainNode.gain.setValueAtTime(audio.gainNode.gain.value, nowOut);
              audio.gainNode.gain.linearRampToValueAtTime(0.001, nowOut + Math.max(0.04, endSec - g));
            }
            if (opts.onProgress) {
              opts.onProgress(clamp((g - startSec) / (endSec - startSec), 0, 1));
            }
            return cancelled;
          });
          cancelAnimationFrame(rafId);
          video.pause();
          URL.revokeObjectURL(loaded.url);
          segIndex++;
          void elapsedBeforeSeg;
        }
      } finally {
        cancelAnimationFrame(rafId);
        reportStatus('Finalizing…');
        if (recorder.state !== 'inactive') recorder.stop();
      }
      // Stop source tracks only after the recorder has finalized, so the
      // tail of the audio is not dropped before muxing completes.
      await stopped;
      tracks.forEach(function (t) { try { t.stop(); } catch (e) { /* noop */ } });
      (audio.rawTracks || []).forEach(function (t) { try { t.stop(); } catch (e) { /* noop */ } });
      if (audio.audioCtx) { try { await audio.audioCtx.close(); } catch (e) { /* noop */ } }
      try { video.pause(); video.removeAttribute('src'); video.load(); if (video.parentNode) video.parentNode.removeChild(video); } catch (e) { /* noop */ }
      if (preloaded) URL.revokeObjectURL(preloaded.url);
      if (cancelled) throw new Error('Export cancelled');
      if (stallError) throw new Error(stallError);
      var outBlob = new Blob(chunks, { type: recorder.mimeType || mime || 'video/webm' });
      if (recorderError && outBlob.size < 2000) {
        throw new Error('Encoder error (' + recorderError + '). Try switching File type to WebM.');
      }
      if (outBlob.size < 1000) {
        throw new Error('Export produced an empty file (0 B). Try switching File type to WebM.');
      }
      return outBlob;
    })();

    return { promise: promise, cancel: function () { cancelled = true; }, size: size };
  }

  function seek(video, t) {
    return new Promise(function (resolve) {
      if (Math.abs(video.currentTime - t) < 0.05 && video.readyState >= 2) return resolve();
      var onSeeked = function () { video.removeEventListener('seeked', onSeeked); resolve(); };
      video.addEventListener('seeked', onSeeked);
      try { video.currentTime = t; } catch (e) { video.removeEventListener('seeked', onSeeked); resolve(); }
      setTimeout(resolve, 2500);
    });
  }

  function waitUntil(video, targetTime, tick) {
    return new Promise(function (resolve) {
      var iv = setInterval(function () {
        var abort = tick && tick();
        if (abort || video.ended || video.currentTime >= targetTime - 0.02) {
          clearInterval(iv); resolve();
        }
      }, 50);
    });
  }

  /** Grab a poster frame (JPEG blob) at global time t — used for thumbnails. */
  function captureThumbnail(blobs, probed, tSec) {
    var durations = probed.map(function (p) { return p.duration; });
    var loc = locateTime(durations, tSec || 0);
    var video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.preload = 'auto';
    return loadSegment(video, blobs[loc.index], true).then(function (loaded) {
      var waitFrame = function () {
        if (video.readyState >= 2) return Promise.resolve();
        return new Promise(function (res) {
          var onData = function () { video.removeEventListener('loadeddata', onData); res(); };
          video.addEventListener('loadeddata', onData);
          setTimeout(res, 1500);
        });
      };
      return seek(video, Math.min(loc.offset, Math.max(0, (durations[loc.index] || 1) - 0.1)))
        .then(waitFrame)
        .then(function () {
          var c = document.createElement('canvas');
          var scale = Math.min(1, 320 / (video.videoWidth || 320));
          c.width = Math.round((video.videoWidth || 320) * scale);
          c.height = Math.round((video.videoHeight || 180) * scale);
          c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
          return new Promise(function (res) { c.toBlob(res, 'image/jpeg', 0.72); });
        }).then(function (blob) {
          URL.revokeObjectURL(loaded.url);
          return blob;
        }, function (err) {
          URL.revokeObjectURL(loaded.url);
          throw err;
        });
    });
  }

  global.RCExporter = {
    FORMATS: FORMATS, outputSize: outputSize, computeDrawRects: computeDrawRects,
    computeSplitRects: computeSplitRects, locateTime: locateTime, totalDuration: totalDuration,
    probeSegments: probeSegments, exportClip: exportClip,
    captureThumbnail: captureThumbnail, drawFrame: drawFrame, drawSafeZones: drawSafeZones
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
