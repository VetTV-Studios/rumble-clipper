/* Clipper for Rumble — content script (runs on rumble.com pages).
 *
 * Three ways to make a clip, all captured locally with audio:
 *   1. "Clip last 30s"  — instant-replay ring buffer (5s WebM segments, pauses when video pauses)
 *   2. "Replay last 30s"— VOD fallback: seek back, record, restore position
 *   3. "Record next 30s"— forward recording (great for live streams)
 *
 * Captured segments are handed to an extension-origin bridge iframe
 * (structured-clone Blob transfer) which stores them in IndexedDB,
 * then Clip Studio opens. Nothing is uploaded anywhere.
 */
(function () {
  'use strict';
  if (window.__rcClipperLoaded) return;
  window.__rcClipperLoaded = true;

  var U = window.RCUtil;
  var SEGMENT_MS = 5000;
  var DEFAULTS = {
    clipLengthSec: 30, bufferSec: 45, bufferEnabled: true,
    openEditorAfterClip: true, preferMp4: true
  };
  var settings = Object.assign({}, DEFAULTS);

  var state = {
    video: null, stream: null, mime: '',
    bufferRecorder: null, segments: [], // {blob, at:Date.now, durSec, vTime}
    bufferTimer: 0, bufferRunning: false, bufferFailures: 0,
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
    var channel = '';
    var ch = document.querySelector(
      '[rel="author"], .media-by--a, a.media-by--a, .media-heading a, a[data-testid="channel-name"], ' +
      '.channel-header--title, .channel-name, .video-poster a, [itemprop="author"] [itemprop="name"]'
    );
    if (ch) channel = ch.textContent.trim();
    if (!channel && ld.channel) channel = ld.channel;
    if (!channel) {
      var metaAuthor = document.querySelector('meta[name="author"]');
      if (metaAuthor) channel = (metaAuthor.getAttribute('content') || '').trim();
    }
    if (!channel) {
      var m = location.pathname.match(/^\/(?:c|user)\/([^/]+)/) || document.title.match(/by\s+(.+?)\s+on Rumble/i);
      if (m) channel = decodeURIComponent(m[1]);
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
    try { s = video.captureStream ? video.captureStream() : (video.mozCaptureStream ? video.mozCaptureStream() : null); }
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

  /* ---------------- rolling replay buffer ---------------- */
  function startBuffer() {
    if (state.bufferRunning || !settings.bufferEnabled) return;
    var video = findMainVideo();
    if (!video || video.paused || video.ended || video.readyState < 2 || !video.videoWidth) return;
    var stream = getCaptureStream(video);
    if (!stream) return;
    state.bufferRunning = true;
    state.bufferFailures = 0;
    nextSegment();
  }

  function nextSegment() {
    if (!state.bufferRunning) return;
    var video = state.video;
    if (!video || video.paused || video.ended || !document.contains(video) || video.readyState < 2) {
      state.bufferRunning = false;
      return;
    }
    var stream = getCaptureStream(video);
    if (!stream) { state.bufferRunning = false; return; }
    var chunks = [];
    var segStart = Date.now();
    var hadError = false;
    var rec;
    try {
      rec = createRecorder(stream, 8000000, 192000, false);
    } catch (e) {
      state.bufferRunning = false;
      return;
    }
    rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onerror = function () {
      hadError = true;
      state.mime = ''; // drop specific mime so next retry uses browser default
      state.bufferFailures++;
      if (state.bufferFailures >= 3) {
        state.bufferRunning = false;
        state.stream = null;
      }
    };
    rec.onstop = function () {
      var elapsed = Math.max(0.2, Math.min(SEGMENT_MS / 1000 + 1, (Date.now() - segStart) / 1000));
      if (!hadError && chunks.length) {
        var blob = new Blob(chunks, { type: rec.mimeType || 'video/webm' });
        if (blob.size > 1000) {
          state.bufferFailures = 0;
          state.segments.push({
            blob: blob, at: Date.now(), durSec: elapsed,
            vTime: video ? video.currentTime : 0
          });
          trimSegments();
        }
      }
      if (state.bufferRunning && video && !video.paused && !video.ended && state.bufferFailures < 3) {
        nextSegment();
      } else {
        state.bufferRunning = false;
      }
    };
    state.bufferRecorder = rec;
    try { rec.start(250); } catch (e) { state.mime = ''; state.bufferRunning = false; return; }
    state.bufferTimer = setTimeout(function () {
      if (rec.state !== 'inactive') { try { rec.stop(); } catch (e) { /* noop */ } }
    }, SEGMENT_MS);
  }

  function trimSegments() {
    var keepSec = Math.max(settings.bufferSec, settings.clipLengthSec + 10);
    while (state.segments.length > 1 && bufferedSeconds() - state.segments[0].durSec > keepSec) {
      state.segments.shift();
    }
    var maxSegs = Math.ceil(keepSec / (SEGMENT_MS / 1000)) + 4;
    while (state.segments.length > maxSegs) state.segments.shift();
  }

  function stopBuffer() {
    state.bufferRunning = false;
    clearTimeout(state.bufferTimer);
    if (state.bufferRecorder && state.bufferRecorder.state !== 'inactive') {
      try { state.bufferRecorder.stop(); } catch (e) { /* noop */ }
    }
    state.bufferRecorder = null;
  }

  function syncBufferWithSettings() {
    if (settings.bufferEnabled) startBuffer(); else { stopBuffer(); state.segments = []; }
  }

  /** Flush the in-progress segment so "clip now" includes up to this frame. */
  function flushBuffer() {
    return new Promise(function (resolve) {
      var rec = state.bufferRecorder;
      if (!state.bufferRunning || !rec || rec.state === 'inactive') return resolve();
      var settled = false;
      var finish = function () { if (!settled) { settled = true; resolve(); } };
      var prevStop = rec.onstop;
      rec.onstop = function () { if (prevStop) prevStop(); finish(); };
      clearTimeout(state.bufferTimer);
      try { rec.stop(); } catch (e) { finish(); }
      setTimeout(finish, 1200);
    });
  }

  function bufferedSeconds() {
    return state.segments.reduce(function (sum, s) {
      return sum + (s.durSec || (SEGMENT_MS / 1000));
    }, 0);
  }

  /* ---------------- clip actions ---------------- */
  function clipFromBuffer() {
    var video = findMainVideo();
    if (!video) return toast('No video found on this page yet. Start playing a video first.', 'error', 5000);
    if (state.manual || state.tabRec) return stopActiveRecording(true);
    if (!captureAvailable(video)) return offerTabCaptureFallback('buffer');
    var need = settings.clipLengthSec;
    return flushBuffer().then(function () {
      var have = bufferedSeconds();
      if (have < 1.2) {
        // Not enough buffer yet (just landed / ad just ended):
        if (!isLive(video) && isFinite(video.duration) && video.currentTime > 3) {
          return replayClip(video);
        }
        // On a live stream, immediately start live forward recording so the user isn't left empty-handed!
        toast('Replay buffer just started — recording live now! Click “Stop & save” anytime.', null, 5000);
        if (video.paused) video.play().catch(function () { /* noop */ });
        return beginManualRecord(video, settings.clipLengthSec, 'forward', null, false);
      }
      var picked = [], acc = 0;
      for (var i = state.segments.length - 1; i >= 0; i--) {
        picked.unshift(state.segments[i]);
        acc += state.segments[i].durSec || (SEGMENT_MS / 1000);
        if (acc >= need) break;
      }
      var meta = pageMeta();
      toast('Saving ' + Math.round(acc) + 's clip…');
      return saveClip(picked.map(function (s) { return s.blob; }), 'buffer', meta).then(function (clipId) {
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
    var stream = getCaptureStream(video);
    if (!stream) return offerTabCaptureFallback(mode);
    var chunks = [];
    var hadError = false;
    var rec;
    try {
      rec = createRecorder(stream, 9000000, 192000, !!isRetry);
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
      if (!m || m.discard) return;
      if (hadError || !chunks.length) {
        // Retry once with browser-default codec before falling back to Tab Capture!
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
    };
    state.manual = {
      recorder: rec, startedAt: Date.now(), seconds: seconds,
      mode: mode, discard: false, retried: !!isRetry, timer: 0
    };
    try {
      rec.start(250);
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
    // Auto-start or recover buffer if video is actively playing (handles slow HLS/live loads & ad switches).
    if (settings.bufferEnabled && !state.bufferRunning) {
      var v = findMainVideo();
      if (v && !v.paused && !v.ended && v.readyState >= 2 && v.videoWidth > 0) {
        if (v !== state.video) { state.segments = []; state.stream = null; state.video = v; }
        startBuffer();
      }
    }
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
        ? 'Replay buffer: ~' + secs + 's / ' + settings.clipLengthSec + 's captured'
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
      stopBuffer(); state.segments = []; state.stream = null; state.video = v;
      state.mime = pickCaptureMime();
      if (!v.paused && !v.ended && v.readyState >= 2) startBuffer();
    } else if (v && !state.bufferRunning && settings.bufferEnabled && !v.paused && !v.ended && v.readyState >= 2) {
      startBuffer();
    }
    schedulePosition();
  }

  var mo = new MutationObserver(function () {
    if (location.href !== state.lastUrl) {
      state.lastUrl = location.href;
      state.video = null; state.stream = null; state.segments = [];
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
      if (e.target && e.target === state.video) stopBuffer();
    }, true);
    document.addEventListener('ended', function (e) {
      if (e.target && e.target === state.video) stopBuffer();
    }, true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
