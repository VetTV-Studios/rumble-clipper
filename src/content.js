/* Clipper for Rumble — content script (runs on rumble.com pages).
 *
 * Three ways to make a clip, all captured locally with audio:
 *   1. "Clip last 30s"  — continuous ping-pong instant-replay buffer (ZERO 5s seams!)
 *   2. "Replay last 30s"— VOD fallback: seek back, record, restore position
 *   3. "Record next 30s"— forward recording (great for live streams)
 *
 * How the zero-seam ping-pong buffer works:
 *   - slotA records continuously (1s WebM chunks inside ONE stream).
 *   - Once slotA reaches clipLengthSec (e.g. 30s), slotB starts alongside it.
 *   - Once slotB reaches clipLengthSec, slotA is discarded and slotB becomes slotA.
 *   - Pausing the video pauses both MediaRecorders natively (no gaps or splits).
 *   - Clicking "Clip last 30s" finalizes slotA into ONE continuous, skip-free blob!
 *
 * Captured clips are handed to an extension-origin bridge iframe
 * (structured-clone Blob transfer) which stores them in IndexedDB,
 * then Clip Studio opens. Nothing is uploaded anywhere.
 */
(function () {
  'use strict';
  if (window.__rcClipperLoaded) return;
  window.__rcClipperLoaded = true;

  var U = window.RCUtil;
  var DEFAULTS = {
    clipLengthSec: 30, bufferSec: 45, bufferEnabled: true,
    openEditorAfterClip: true, preferMp4: true
  };
  var settings = Object.assign({}, DEFAULTS);

  var state = {
    video: null, stream: null, mime: '',
    slotA: null, // primary continuous recorder slot (oldest, up to ~2*clipLengthSec)
    slotB: null, // overlapping continuous recorder slot (starts once slotA >= clipLengthSec)
    bufferFailures: 0,
    manual: null, // {recorder, startedAt, seconds, mode, discard, timer, retried}
    tabRec: null, // {startedAt, seconds} when offscreen tabCapture is active
    ui: {}, collapsed: false, posRaf: 0,
    bridgeReady: null, lastUrl: location.href
  };

  /* ---------------- settings ---------------- */
  function loadSettings() {
    try {
      chrome.storage.sync.get(DEFAULTS, function (items) {
        if (!chrome.runtime.lastError && items) settings = Object.assign({}, DEFAULTS, items);
        syncBufferWithSettings();
        refreshButtonLabels();
      });
    } catch (e) { /* extension context gone */ }
  }
  try {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'sync' && area !== 'local') return;
      Object.keys(changes).forEach(function (k) { settings[k] = changes[k].newValue; });
      syncBufferWithSettings();
      refreshButtonLabels();
    });
  } catch (e) { /* noop */ }

  /* ---------------- video discovery & metadata ---------------- */
  function findMainVideo() {
    var videos = Array.prototype.slice.call(document.querySelectorAll('video'));
    var best = null, bestArea = 0;
    videos.forEach(function (v) {
      var r = v.getBoundingClientRect();
      var area = Math.max(0, r.width) * Math.max(0, r.height);
      if (area < 16000) return; // ignore tiny preview thumbnails
      if (v.readyState > 0 || v.currentSrc || v.srcObject) area *= 2;
      if (!v.paused && !v.ended) area *= 2;
      if (area > bestArea) { bestArea = area; best = v; }
    });
    return best;
  }

  function parseJsonLdMeta() {
    var out = { title: '', channel: '', live: false };
    var scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (var i = 0; i < scripts.length; i++) {
      try {
        var data = JSON.parse(scripts[i].textContent || '');
        var items = Array.isArray(data) ? data : (data && data['@graph'] ? data['@graph'] : [data]);
        for (var j = 0; j < items.length; j++) {
          var item = items[j];
          if (!item || item['@type'] !== 'VideoObject') continue;
          if (!out.title && item.name) out.title = String(item.name).trim();
          if (!out.channel && item.author) {
            out.channel = typeof item.author === 'string'
              ? item.author.trim()
              : String((item.author.name || (Array.isArray(item.author) && item.author[0] && item.author[0].name)) || '').trim();
          }
          if (item.publication) {
            var pubs = Array.isArray(item.publication) ? item.publication : [item.publication];
            if (pubs.some(function (p) { return p && p.isLiveBroadcast; })) out.live = true;
          }
        }
      } catch (e) { /* ignore malformed JSON-LD */ }
    }
    return out;
  }

  function cleanChannelName(raw) {
    if (!raw) return '';
    // Strip Rumble's nested badge/follower lines (e.g. "Joker Effect\nVerified\n2.78K followers").
    var first = String(raw).split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean)[0] || '';
    return first
      .replace(/\bVerified\b.*$/i, '')
      .replace(/\b[\d.,]+\s*[KMB]?\s*followers?\b.*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function pageMeta() {
    var ld = parseJsonLdMeta();
    var title = '';
    var og = document.querySelector('meta[property="og:title"], meta[name="twitter:title"]');
    if (og) title = og.getAttribute('content') || '';
    if (!title) {
      var h1 = document.querySelector('h1.h1, h1[data-testid="video-title"], .media-heading-name, main h1, h1');
      title = h1 ? h1.textContent.trim() : (ld.title || document.title);
    }
    title = title.replace(/\s*[-|]\s*Rumble\s*$/i, '').trim();
    var channel = cleanChannelName(ld.channel);
    if (!channel) {
      var ch = document.querySelector(
        '.media-by--a, a.media-by--a, .channel-header--title, [rel="author"], ' +
        'a[data-testid="channel-name"], .channel-name, .media-heading a, .video-poster a, [itemprop="author"] [itemprop="name"]'
      );
      if (ch) channel = cleanChannelName(ch.textContent);
    }
    if (!channel) {
      var metaAuthor = document.querySelector('meta[name="author"]');
      if (metaAuthor) channel = cleanChannelName(metaAuthor.getAttribute('content'));
    }
    if (!channel) {
      var m = location.pathname.match(/^\/(?:c|user)\/([^/]+)/) || document.title.match(/by\s+(.+?)\s+on Rumble/i);
      if (m) channel = cleanChannelName(decodeURIComponent(m[1]));
    }
    return { title: title || 'Rumble clip', channel: channel, pageUrl: location.href };
  }

  function isLive(v) {
    if (!v) return false;
    if (v.duration === Infinity) return true;
    if (document.querySelector('.live-badge, [data-live="true"], .rumbles-vote-live, .video-player-live, .watching-now')) return true;
    return parseJsonLdMeta().live;
  }

  /* ---------------- capture stream & resilient MediaRecorder ---------------- */
  function pickCaptureMime() {
    return (U && U.pickCaptureMimeType) ? U.pickCaptureMimeType() : U.pickMimeType(false);
  }

  function getCaptureStream(video) {
    if (!video || video.readyState < 1) return null;
    if (state.stream && state.video === video &&
        state.stream.getVideoTracks().some(function (t) { return t.readyState === 'live'; })) {
      return state.stream;
    }
    var s = null;
    // Cap capture at 30fps to cut GPU->CPU readback overhead in half on 60fps live streams.
    try { s = video.captureStream ? video.captureStream(30) : (video.mozCaptureStream ? video.mozCaptureStream(30) : null); }
    catch (e) { s = null; }
    if (!s || !s.getVideoTracks().some(function (t) { return t.readyState === 'live'; })) {
      state.stream = null;
      return null;
    }
    state.stream = s;
    state.video = video;
    return s;
  }

  function captureAvailable(video) { return !!getCaptureStream(video); }

  function createRecorder(stream, videoBps, audioBps, forceDefault) {
    var candidates = forceDefault
      ? ['']
      : [state.mime, 'video/webm', ''].filter(function (v, idx, arr) { return arr.indexOf(v) === idx; });
    for (var i = 0; i < candidates.length; i++) {
      try {
        var opts = { videoBitsPerSecond: videoBps, audioBitsPerSecond: audioBps };
        if (candidates[i]) opts.mimeType = candidates[i];
        return new MediaRecorder(stream, opts);
      } catch (e) { /* try next codec */ }
    }
    return new MediaRecorder(stream);
  }

  /* ---------------- continuous ping-pong instant-replay buffer ---------------- */
  function slotActiveSeconds(slot) {
    if (!slot) return 0;
    var pausedExtra = slot.pausedAt ? (Date.now() - slot.pausedAt) : 0;
    var activeMs = Math.max(0, Date.now() - slot.startedAt - slot.pausedMs - pausedExtra);
    return activeMs / 1000;
  }

  function createBufferSlot(stream) {
    var rec;
    try {
      rec = createRecorder(stream, 4000000, 128000, false);
    } catch (e) {
      return null;
    }
    var slot = {
      recorder: rec,
      chunks: [],
      startedAt: Date.now(),
      pausedAt: 0,
      pausedMs: 0,
      mime: rec.mimeType || 'video/webm',
      discarded: false,
      failed: false,
      stoppedPromise: null,
      _resolveStop: null
    };
    slot.stoppedPromise = new Promise(function (resolve) { slot._resolveStop = resolve; });
    rec.ondataavailable = function (e) {
      if (!slot.discarded && e.data && e.data.size) slot.chunks.push(e.data);
    };
    rec.onerror = function () {
      slot.failed = true;
      state.mime = '';
      state.bufferFailures++;
      if (state.slotA === slot) state.slotA = null;
      if (state.slotB === slot) state.slotB = null;
      if (slot._resolveStop) slot._resolveStop(null);
    };
    rec.onstop = function () {
      var blob = (!slot.discarded && !slot.failed && slot.chunks.length)
        ? new Blob(slot.chunks, { type: rec.mimeType || slot.mime || 'video/webm' })
        : null;
      slot.chunks = [];
      if (slot._resolveStop) slot._resolveStop(blob);
    };
    try {
      rec.start(1000);
    } catch (e) {
      state.mime = '';
      return null;
    }
    return slot;
  }

  function discardSlot(slot) {
    if (!slot) return;
    slot.discarded = true;
    slot.chunks = [];
    if (slot.recorder && slot.recorder.state !== 'inactive') {
      try { slot.recorder.stop(); } catch (e) { /* noop */ }
    }
  }

  function finalizeSlot(slot) {
    if (!slot) return Promise.resolve(null);
    if (slot.recorder && slot.recorder.state !== 'inactive') {
      try { slot.recorder.stop(); } catch (e) { /* noop */ }
    }
    return Promise.race([
      slot.stoppedPromise,
      new Promise(function (resolve) {
        setTimeout(function () {
          resolve(slot.chunks.length ? new Blob(slot.chunks, { type: slot.mime || 'video/webm' }) : null);
        }, 1800);
      })
    ]);
  }

  function pauseSlot(slot) {
    if (!slot || !slot.recorder || slot.recorder.state !== 'recording') return;
    try {
      slot.recorder.pause();
      slot.pausedAt = Date.now();
    } catch (e) { /* noop */ }
  }

  function resumeSlot(slot) {
    if (!slot || !slot.recorder || slot.recorder.state !== 'paused') return;
    try {
      slot.recorder.resume();
      if (slot.pausedAt) { slot.pausedMs += (Date.now() - slot.pausedAt); slot.pausedAt = 0; }
    } catch (e) { /* noop */ }
  }

  function startBuffer() {
    if (!settings.bufferEnabled) return;
    var video = findMainVideo();
    if (!video || video.paused || video.ended || video.readyState < 2 || !video.videoWidth) return;
    if (state.slotA && state.slotA.recorder && state.slotA.recorder.state === 'paused' && video === state.video) {
      resumeSlot(state.slotA);
      resumeSlot(state.slotB);
      return;
    }
    if (state.slotA && state.slotA.recorder && state.slotA.recorder.state === 'recording' && video === state.video) {
      return;
    }
    var stream = getCaptureStream(video);
    if (!stream) return;
    discardSlot(state.slotA);
    discardSlot(state.slotB);
    state.slotA = createBufferSlot(stream);
    state.slotB = null;
    if (state.slotA) state.bufferFailures = 0;
  }

  function pauseBuffer() {
    pauseSlot(state.slotA);
    pauseSlot(state.slotB);
  }

  function stopBuffer() {
    discardSlot(state.slotA);
    discardSlot(state.slotB);
    state.slotA = null;
    state.slotB = null;
  }

  function maintainPingPong() {
    if (!settings.bufferEnabled || state.manual || state.tabRec) return;
    var video = findMainVideo();
    if (!video || video.paused || video.ended || video.readyState < 2 || !video.videoWidth) return;
    if (video !== state.video) {
      stopBuffer();
      state.stream = null;
      state.video = video;
    }
    var stream = getCaptureStream(video);
    if (!stream) return;

    if (!state.slotA || state.slotA.failed || (state.slotA.recorder && state.slotA.recorder.state === 'inactive')) {
      if (state.bufferFailures < 4) state.slotA = createBufferSlot(stream);
      return;
    }
    if (state.slotA.recorder.state === 'paused') {
      resumeSlot(state.slotA);
      resumeSlot(state.slotB);
    }

    var windowSec = Math.max(settings.clipLengthSec + 2, Math.min(settings.bufferSec, settings.clipLengthSec + 15));
    var aSec = slotActiveSeconds(state.slotA);
    var bSec = slotActiveSeconds(state.slotB);

    // Start overlapping slotB once slotA has captured one full clip window.
    if (!state.slotB && aSec >= windowSec) {
      state.slotB = createBufferSlot(stream);
    }
    // Once slotB ALSO holds a full clip window, promote slotB -> slotA and free slotA's RAM!
    if (state.slotB && bSec >= windowSec) {
      discardSlot(state.slotA);
      state.slotA = state.slotB;
      state.slotB = null;
    }
  }

  function syncBufferWithSettings() {
    if (settings.bufferEnabled) startBuffer(); else stopBuffer();
  }

  function bufferedSeconds() {
    return Math.max(slotActiveSeconds(state.slotA), slotActiveSeconds(state.slotB));
  }

  /* ---------------- clip actions ---------------- */
  function clipFromBuffer() {
    var video = findMainVideo();
    if (!video) return toast('No video found on this page yet. Start playing a video first.', 'error', 5000);
    if (state.manual || state.tabRec) return stopActiveRecording(true);
    if (!captureAvailable(video)) return offerTabCaptureFallback('buffer');

    var have = bufferedSeconds();
    if (have < 1.2 || !state.slotA) {
      if (!isLive(video) && isFinite(video.duration) && video.currentTime > 3) {
        return replayClip(video);
      }
      toast('Replay buffer just started — recording live now! Click “Stop & save” anytime.', null, 5000);
      if (video.paused) video.play().catch(function () { /* noop */ });
      return beginManualRecord(video, settings.clipLengthSec, 'forward', null, false);
    }

    // Grab the primary continuous slotA (one seamless blob!) and immediately promote slotB -> slotA.
    var pickedSlot = state.slotA;
    var durSec = Math.round(slotActiveSeconds(pickedSlot));
    state.slotA = state.slotB || null;
    state.slotB = null;

    toast('Saving seamless ' + durSec + 's clip…');
    return finalizeSlot(pickedSlot).then(function (blob) {
      // Restart background buffering right away if needed
      if (settings.bufferEnabled && !state.slotA && video && !video.paused && !video.ended) {
        startBuffer();
      }
      if (!blob || blob.size < 1000) {
        if (!isLive(video) && isFinite(video.duration) && video.currentTime > 3) return replayClip(video);
        toast('Buffer had no video frames yet — recording live now!', null, 4500);
        return beginManualRecord(video, settings.clipLengthSec, 'forward', null, false);
      }
      var meta = pageMeta();
      return saveClip([blob], 'buffer', meta).then(function (clipId) {
        toast(video.muted
          ? 'Clip saved (note: player was muted) — opening Clip Studio…'
          : 'Clip saved — opening Clip Studio…');
        afterClipSaved(clipId);
      });
    }).catch(reportError);
  }

  function replayClip(video) {
    var len = settings.clipLengthSec;
    var startAt = Math.max(0, video.currentTime - len);
    var restore = { time: video.currentTime, wasPlaying: !video.paused };
    toast('Capturing the last ' + len + 's — playback will resume where you left off.');
    beginManualRecord(video, Math.min(len, video.currentTime - startAt), 'replay', function () {
      try { video.currentTime = restore.time; } catch (e) { /* noop */ }
      if (restore.wasPlaying) video.play().catch(function () { /* noop */ });
    }, false);
    try { video.currentTime = startAt; } catch (e) { /* noop */ }
    video.play().catch(function () { /* noop */ });
  }

  function recordNext() {
    var video = findMainVideo();
    if (!video) return toast('No video found on this page yet. Start playing a video first.', 'error', 5000);
    if (state.manual || state.tabRec) return stopActiveRecording(true);
    if (!captureAvailable(video)) return offerTabCaptureFallback('forward');
    if (video.paused) video.play().catch(function () { /* noop */ });
    if (video.muted) toast('Heads up: Rumble player is muted — unmute it to include audio.', null, 4500);
    beginManualRecord(video, settings.clipLengthSec, 'forward', null, false);
  }

  function beginManualRecord(video, seconds, mode, onDone, isRetry) {
    // Never run background buffer encoders while actively recording — prevents CPU/MSE stutter!
    stopBuffer();
    var stream = getCaptureStream(video);
    if (!stream) return offerTabCaptureFallback(mode);
    var chunks = [];
    var hadError = false;
    var rec;
    try {
      rec = createRecorder(stream, 4500000, 160000, !!isRetry);
    } catch (e) {
      if (!isRetry) return beginManualRecord(video, seconds, mode, onDone, true);
      return offerTabCaptureFallback(mode);
    }
    rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onerror = function () {
      hadError = true;
      state.mime = '';
    };
    rec.onstop = function () {
      var m = state.manual; state.manual = null;
      hideCountdown();
      if (onDone) onDone();
      if (!m || m.discard) {
        if (settings.bufferEnabled && video && !video.paused && !video.ended) setTimeout(startBuffer, 600);
        return;
      }
      if (hadError || !chunks.length) {
        if (!isRetry && !m.retried) {
          state.mime = '';
          state.stream = null;
          return beginManualRecord(video, seconds, mode, onDone, true);
        }
        return offerTabCaptureFallback(mode);
      }
      var blob = new Blob(chunks, { type: rec.mimeType || 'video/webm' });
      toast('Saving clip…');
      saveClip([blob], mode, pageMeta()).then(function (clipId) {
        toast('Clip saved — opening Clip Studio…');
        afterClipSaved(clipId);
      }).catch(reportError);
      if (settings.bufferEnabled && video && !video.paused && !video.ended) setTimeout(startBuffer, 600);
    };
    state.manual = {
      recorder: rec, startedAt: Date.now(), seconds: seconds,
      mode: mode, discard: false, retried: !!isRetry, timer: 0
    };
    try {
      rec.start(1000);
    } catch (e) {
      state.manual = null;
      if (!isRetry) { state.mime = ''; return beginManualRecord(video, seconds, mode, onDone, true); }
      return offerTabCaptureFallback(mode);
    }
    showCountdown(seconds, mode);
    state.manual.timer = setTimeout(function () { stopManualRecord(true); }, seconds * 1000 + 150);
  }

  function stopManualRecord(keep) {
    var m = state.manual;
    if (!m) return;
    m.discard = !keep;
    clearTimeout(m.timer);
    if (m.recorder.state !== 'inactive') { try { m.recorder.stop(); } catch (e) { state.manual = null; hideCountdown(); } }
  }

  function stopActiveRecording(keep) {
    if (state.manual) return stopManualRecord(keep);
    if (state.tabRec) {
      state.tabRec = null;
      hideCountdown();
      try { chrome.runtime.sendMessage({ type: 'rc:stop-tab-capture', save: !!keep }); } catch (e) { /* noop */ }
      toast(keep ? 'Saving tab recording…' : 'Tab recording discarded.');
    }
  }

  function offerTabCaptureFallback(mode) {
    toast('Direct stream capture was blocked on this player. Click the Clipper toolbar icon → “Record tab” instead.', 'error', 7500);
    try {
      chrome.runtime.sendMessage({ type: 'rc:capture-blocked', mode: mode, rect: videoRect() });
    } catch (e) { /* noop */ }
  }

  function videoRect() {
    var v = findMainVideo();
    if (!v) return null;
    var r = v.getBoundingClientRect();
    return {
      x: r.left, y: r.top, width: r.width, height: r.height,
      dpr: window.devicePixelRatio || 1,
      innerWidth: window.innerWidth, innerHeight: window.innerHeight
    };
  }

  /* ---------------- bridge (page -> extension IndexedDB) ---------------- */
  function ensureBridge() {
    if (state.bridgeReady) {
      return state.bridgeReady.then(function (b) {
        if (b && b.iframe && document.contains(b.iframe)) return b;
        state.bridgeReady = null;
        return ensureBridge();
      }, function () {
        state.bridgeReady = null;
        return ensureBridge();
      });
    }
    state.bridgeReady = new Promise(function (resolve, reject) {
      var iframe = document.createElement('iframe');
      iframe.src = chrome.runtime.getURL('src/bridge/bridge.html');
      iframe.style.cssText = 'display:none!important';
      iframe.setAttribute('aria-hidden', 'true');
      var extOrigin = new URL(chrome.runtime.getURL('')).origin;
      var settled = false;
      var onMsg = function (e) {
        if (e.origin !== extOrigin || !e.data || e.data.type !== 'rc:bridge-ready') return;
        if (settled) return;
        settled = true;
        window.removeEventListener('message', onMsg);
        resolve({ iframe: iframe, origin: extOrigin });
      };
      window.addEventListener('message', onMsg);
      (document.documentElement || document.body).appendChild(iframe);
      setTimeout(function () {
        if (settled) return;
        settled = true;
        window.removeEventListener('message', onMsg);
        state.bridgeReady = null;
        reject(new Error('Clip storage bridge timed out.'));
      }, 8000);
    });
    return state.bridgeReady;
  }

  function saveClip(blobs, mode, meta, extra) {
    return ensureBridge().then(function (bridge) {
      return new Promise(function (resolve, reject) {
        var reqId = U.uid();
        var onMsg = function (e) {
          if (e.origin !== bridge.origin || !e.data || e.data.reqId !== reqId) return;
          window.removeEventListener('message', onMsg);
          if (e.data.type === 'rc:clip-saved') resolve(e.data.clipId);
          else reject(new Error(e.data.error || 'Could not save the clip.'));
        };
        window.addEventListener('message', onMsg);
        bridge.iframe.contentWindow.postMessage({
          type: 'rc:save-clip', reqId: reqId,
          clip: Object.assign({
            id: U.uid(), createdAt: Date.now(), mode: mode,
            title: meta.title, channel: meta.channel, pageUrl: meta.pageUrl,
            segments: blobs
          }, extra || {})
        }, bridge.origin);
        setTimeout(function () {
          window.removeEventListener('message', onMsg);
          reject(new Error('Saving the clip timed out.'));
        }, 30000);
      });
    });
  }

  function afterClipSaved(clipId) {
    if (settings.openEditorAfterClip) {
      try { chrome.runtime.sendMessage({ type: 'rc:open-editor', clipId: clipId }); } catch (e) { /* noop */ }
    }
    try { chrome.runtime.sendMessage({ type: 'rc:clip-created', clipId: clipId }); } catch (e) { /* noop */ }
  }

  function reportError(err) {
    toast('Clip failed: ' + (err && err.message ? err.message : 'unknown error'), 'error', 7000);
  }

  /* ---------------- UI: studio floating/docked control bar ---------------- */
  var SCISSORS = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="6" cy="6" r="2.6"/><circle cx="6" cy="18" r="2.6"/><path d="M8.2 7.8 20 19M8.2 16.2 20 5"/></svg>';
  var FILM_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/></svg>';

  function buildUI() {
    if (document.getElementById('rc-clipper-root')) return;
    var root = document.createElement('div');
    root.id = 'rc-clipper-root';
    root.innerHTML =
      '<div class="rc-panel" id="rc-panel" role="group" aria-label="Clipper for Rumble" hidden>' +
        '<button class="rc-btn rc-btn-main" id="rc-btn-clip" title="Save the last 30 seconds as a clip (Alt+C)">' + SCISSORS + '<span id="rc-btn-clip-label">Clip last 30s</span></button>' +
        '<button class="rc-btn rc-hide-collapsed" id="rc-btn-rec" title="Record the next 30 seconds (Alt+Shift+R)"><span class="rc-dot"></span><span id="rc-btn-rec-label">Record 30s</span></button>' +
        '<div class="rc-buffer-wrap rc-hide-collapsed" id="rc-buffer-meter" title="Instant-replay buffer">' +
          '<span class="rc-buffer"><span class="rc-buffer-fill" id="rc-buffer-fill"></span></span>' +
          '<span class="rc-buffer-sec" id="rc-buffer-sec">0s</span>' +
        '</div>' +
        '<button class="rc-btn rc-btn-icon rc-hide-collapsed" id="rc-btn-editor" title="Open clip editor & library" aria-label="Open clip editor">' + FILM_ICON + '</button>' +
        '<button class="rc-btn rc-btn-icon rc-btn-collapse" id="rc-btn-collapse" title="Minimize clipper bar" aria-label="Minimize clipper bar">–</button>' +
      '</div>' +
      '<div class="rc-toast" id="rc-toast" role="status"></div>' +
      '<div class="rc-countdown" id="rc-countdown" hidden>' +
        '<span class="rc-rec-dot"></span><span id="rc-countdown-text">Recording…</span>' +
        '<button class="rc-btn rc-btn-small" id="rc-countdown-stop">Stop &amp; save</button>' +
        '<button class="rc-btn rc-btn-small rc-btn-ghost" id="rc-countdown-cancel">Cancel</button>' +
      '</div>';
    document.documentElement.appendChild(root);
    state.ui = {
      root: root,
      panel: root.querySelector('#rc-panel'),
      clipBtn: root.querySelector('#rc-btn-clip'),
      recBtn: root.querySelector('#rc-btn-rec'),
      editorBtn: root.querySelector('#rc-btn-editor'),
      collapseBtn: root.querySelector('#rc-btn-collapse'),
      toastEl: root.querySelector('#rc-toast'),
      countdown: root.querySelector('#rc-countdown'),
      countdownText: root.querySelector('#rc-countdown-text'),
      bufferFill: root.querySelector('#rc-buffer-fill'),
      bufferSec: root.querySelector('#rc-buffer-sec'),
      bufferWrap: root.querySelector('#rc-buffer-meter')
    };
    state.ui.clipBtn.addEventListener('click', function () { clipFromBuffer(); });
    state.ui.recBtn.addEventListener('click', function () { recordNext(); });
    state.ui.editorBtn.addEventListener('click', function () {
      try { chrome.runtime.sendMessage({ type: 'rc:open-editor', clipId: null }); } catch (e) { /* noop */ }
    });
    state.ui.collapseBtn.addEventListener('click', function () {
      state.collapsed = !state.collapsed;
      state.ui.panel.classList.toggle('rc-collapsed', state.collapsed);
      state.ui.collapseBtn.textContent = state.collapsed ? '+' : '–';
      state.ui.collapseBtn.title = state.collapsed ? 'Expand clipper bar' : 'Minimize clipper bar';
    });
    root.querySelector('#rc-countdown-stop').addEventListener('click', function () { stopActiveRecording(true); });
    root.querySelector('#rc-countdown-cancel').addEventListener('click', function () { stopActiveRecording(false); if (!state.tabRec) toast('Recording discarded.'); });
    setInterval(updateBufferMeter, 1000);
    schedulePosition();
  }

  function schedulePosition() {
    if (state.posRaf) return;
    state.posRaf = requestAnimationFrame(function () {
      state.posRaf = 0;
      positionPanel();
    });
  }

  function positionPanel() {
    var panel = state.ui.panel;
    if (!panel) return;
    if (document.fullscreenElement) { panel.hidden = true; return; }
    var v = findMainVideo();
    if (!v) { panel.hidden = true; return; }
    panel.hidden = false;
    var r = v.getBoundingClientRect();
    if (r.width > 240 && r.bottom > 40 && r.top < window.innerHeight) {
      var panelW = panel.offsetWidth || 320;
      var left = Math.max(8, Math.min(window.innerWidth - panelW - 12, r.right - panelW)) + window.scrollX;
      panel.style.left = left + 'px';
      panel.style.top = (r.bottom + window.scrollY + 8) + 'px';
      panel.style.right = 'auto'; panel.style.bottom = 'auto';
      panel.style.position = 'absolute';
      return;
    }
    panel.style.position = 'fixed'; panel.style.right = '16px'; panel.style.bottom = '16px';
    panel.style.left = 'auto'; panel.style.top = 'auto';
  }

  function refreshButtonLabels() {
    if (!state.ui.clipBtn) return;
    state.ui.root.querySelector('#rc-btn-clip-label').textContent = 'Clip last ' + settings.clipLengthSec + 's';
    state.ui.root.querySelector('#rc-btn-rec-label').textContent = 'Record ' + settings.clipLengthSec + 's';
  }

  function updateBufferMeter() {
    maintainPingPong();
    if (!state.ui.bufferFill) return;
    var secs = Math.round(bufferedSeconds());
    var pct = Math.min(100, (secs / Math.max(1, settings.clipLengthSec)) * 100);
    state.ui.bufferFill.style.width = pct + '%';
    if (state.ui.bufferSec) {
      state.ui.bufferSec.textContent = settings.bufferEnabled ? (secs + 's') : 'off';
    }
    if (state.ui.bufferWrap) {
      state.ui.bufferWrap.classList.toggle('rc-buffer-ready', settings.bufferEnabled && secs >= settings.clipLengthSec);
      state.ui.bufferWrap.title = settings.bufferEnabled
        ? 'Seamless replay buffer: ~' + secs + 's / ' + settings.clipLengthSec + 's captured'
        : 'Replay buffer is off (enable it in Settings)';
    }
  }

  var toastTimer = 0;
  function toast(msg, kind, ms) {
    if (!state.ui.toastEl) buildUI();
    var el = state.ui.toastEl;
    el.textContent = msg;
    el.className = 'rc-toast rc-toast-show' + (kind === 'error' ? ' rc-toast-error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'rc-toast'; }, ms || 3800);
  }

  var countdownIv = 0;
  function showCountdown(seconds, mode) {
    if (!state.ui.countdown) buildUI();
    if (!state.ui.countdown) return;
    state.ui.countdown.hidden = false;
    var label = mode === 'replay' ? 'Capturing replay' : (mode === 'tab' ? 'Recording tab' : 'Recording clip');
    var startedAt = mode === 'tab'
      ? (state.tabRec ? state.tabRec.startedAt : Date.now())
      : (state.manual ? state.manual.startedAt : Date.now());
    var tick = function () {
      if (mode === 'tab' ? !state.tabRec : !state.manual) return hideCountdown();
      var left = Math.max(0, seconds - (Date.now() - startedAt) / 1000);
      state.ui.countdownText.textContent = label + ' — ' + U.formatTime(left) + ' left';
    };
    tick();
    clearInterval(countdownIv);
    countdownIv = setInterval(tick, 200);
  }
  function hideCountdown() {
    clearInterval(countdownIv);
    if (state.ui.countdown) state.ui.countdown.hidden = true;
  }

  /* ---------------- messaging ---------------- */
  try {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || !msg.type) return;
      if (msg.type === 'rc:clip-last') { clipFromBuffer(); sendResponse({ ok: true }); }
      else if (msg.type === 'rc:record-next') { recordNext(); sendResponse({ ok: true }); }
      else if (msg.type === 'rc:stop-record') { stopActiveRecording(true); sendResponse({ ok: true }); }
      else if (msg.type === 'rc:tab-recording-state') {
        if (msg.active) {
          state.tabRec = { startedAt: Date.now(), seconds: msg.seconds || settings.clipLengthSec };
          showCountdown(state.tabRec.seconds, 'tab');
          toast('Recording this tab — keep it playing. Clip Studio opens when done.', null, 4500);
        } else {
          state.tabRec = null;
          hideCountdown();
          if (msg.error) toast(msg.error, 'error', 7000);
          else if (msg.saved) toast('Tab clip saved — opening Clip Studio…');
        }
        sendResponse({ ok: true });
      }
      else if (msg.type === 'rc:status') {
        var v = findMainVideo();
        sendResponse({
          ok: true, hasVideo: !!v, live: isLive(v),
          captureAvailable: v ? captureAvailable(v) : false,
          bufferedSec: Math.round(bufferedSeconds()),
          recording: !!(state.manual || state.tabRec),
          tabRecording: !!state.tabRec,
          meta: pageMeta(), rect: videoRect(),
          settings: settings
        });
      }
      return true;
    });
  } catch (e) { /* noop */ }

  /* ---------------- lifecycle / SPA ---------------- */
  function onVideoChange() {
    var v = findMainVideo();
    if (v && v !== state.video) {
      stopBuffer(); state.stream = null; state.video = v;
      state.mime = pickCaptureMime();
      if (!v.paused && !v.ended && v.readyState >= 2) startBuffer();
    } else if (v && settings.bufferEnabled && !v.paused && !v.ended && v.readyState >= 2) {
      startBuffer();
    }
    schedulePosition();
  }

  var mo = new MutationObserver(function () {
    if (location.href !== state.lastUrl) {
      state.lastUrl = location.href;
      state.video = null; state.stream = null;
      stopBuffer();
      setTimeout(onVideoChange, 400);
    } else if (!state.video || !document.contains(state.video)) {
      onVideoChange();
    }
  });

  function init() {
    loadSettings();
    buildUI();
    refreshButtonLabels();
    state.mime = pickCaptureMime();
    if (document.documentElement) mo.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(onVideoChange, 600);
    window.addEventListener('resize', schedulePosition);
    window.addEventListener('scroll', schedulePosition, { passive: true });
    document.addEventListener('fullscreenchange', schedulePosition);
    ['play', 'playing', 'loadeddata', 'canplay'].forEach(function (ev) {
      document.addEventListener(ev, function (e) {
        if (e.target && e.target.tagName === 'VIDEO') onVideoChange();
      }, true);
    });
    document.addEventListener('emptied', function (e) {
      if (e.target && e.target === state.video) { stopBuffer(); state.stream = null; }
    }, true);
    document.addEventListener('pause', function (e) {
      if (e.target && e.target === state.video) pauseBuffer();
    }, true);
    document.addEventListener('ended', function (e) {
      if (e.target && e.target === state.video) pauseBuffer();
    }, true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
