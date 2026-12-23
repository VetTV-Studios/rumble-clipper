/* Offscreen tab-capture recorder (fallback path only).
 * Records the tab stream handed over by the service worker, keeps tab audio
 * audible via AudioContext passthrough, confirms start immediately so the
 * popup/tab can show a live countdown, stores the result as a clip (mode:'tab')
 * when finished, and asks the worker to open Clip Studio. */
(function () {
  'use strict';
  var current = null; // { recorder, tracks, audioCtx, timer, discard, tabId }

  function uid() {
    return window.RCUtil ? window.RCUtil.uid()
      : ('c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || msg.target !== 'rc-offscreen') return;
    if (msg.type === 'rc:offscreen-start') {
      start(msg).then(
        function (r) { sendResponse({ ok: true, started: true, mime: r.mime }); },
        function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
      );
      return true;
    }
    if (msg.type === 'rc:offscreen-stop') {
      stop(msg.save !== false);
      sendResponse({ ok: true });
    }
  });

  function createRecorder(stream) {
    var mime = window.RCUtil && window.RCUtil.pickCaptureMimeType ? window.RCUtil.pickCaptureMimeType() : '';
    var candidates = [mime, 'video/webm', ''].filter(function (v, idx, arr) { return arr.indexOf(v) === idx; });
    for (var i = 0; i < candidates.length; i++) {
      try {
        var opts = { videoBitsPerSecond: 4500000, audioBitsPerSecond: 160000 };
        if (candidates[i]) opts.mimeType = candidates[i];
        return new MediaRecorder(stream, opts);
      } catch (e) { /* try next */ }
    }
    return new MediaRecorder(stream);
  }

  function start(msg) {
    if (current) return Promise.reject(new Error('A tab recording is already running.'));
    return navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: msg.streamId } },
      video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: msg.streamId, maxFrameRate: 30 } }
    }).then(function (stream) {
      // Keep the captured tab's audio audible to the user while recording.
      var audioCtx = null;
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (AC && stream.getAudioTracks().length) {
          audioCtx = new AC();
          var srcNode = audioCtx.createMediaStreamSource(stream);
          srcNode.connect(audioCtx.destination);
        }
      } catch (e) { audioCtx = null; }

      var chunks = [];
      var rec = createRecorder(stream);
      var videoTrack = stream.getVideoTracks()[0];
      var vSettings = videoTrack && videoTrack.getSettings ? videoTrack.getSettings() : {};
      current = {
        recorder: rec, tracks: stream.getTracks(), audioCtx: audioCtx,
        discard: false, tabId: msg.tabId || null, timer: 0
      };
      rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onerror = function (e) {
        var errMsg = (e && e.error && e.error.message) || 'Tab recorder error.';
        stop(false);
        chrome.runtime.sendMessage({ type: 'rc:offscreen-ended', tabId: msg.tabId, error: errMsg }).catch(function () {});
      };
      rec.onstop = function () {
        var cur = current;
        current = null;
        if (cur) clearTimeout(cur.timer);
        stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) { /* noop */ } });
        if (audioCtx) { try { audioCtx.close(); } catch (e) { /* noop */ } }
        if (cur && cur.discard) {
          chrome.runtime.sendMessage({ type: 'rc:offscreen-ended', tabId: msg.tabId }).catch(function () {});
          return;
        }
        if (!chunks.length) {
          chrome.runtime.sendMessage({
            type: 'rc:offscreen-ended', tabId: msg.tabId,
            error: 'Tab capture produced no video data.'
          }).catch(function () {});
          return;
        }
        var blob = new Blob(chunks, { type: rec.mimeType || 'video/webm' });
        var clip = {
          id: uid(), createdAt: Date.now(), mode: 'tab',
          title: (msg.meta && msg.meta.title) || 'Rumble clip',
          channel: (msg.meta && msg.meta.channel) || '',
          pageUrl: (msg.meta && msg.meta.pageUrl) || '',
          segments: [blob],
          tabRect: msg.rect || null,
          tabSize: { width: vSettings.width || 0, height: vSettings.height || 0 }
        };
        window.RCDB.putClip(clip).then(function () {
          chrome.runtime.sendMessage({ type: 'rc:offscreen-ended', tabId: msg.tabId, clipId: clip.id }).catch(function () {});
          chrome.runtime.sendMessage({ type: 'rc:open-editor', clipId: clip.id }).catch(function () {});
          chrome.runtime.sendMessage({ type: 'rc:clip-created', clipId: clip.id }).catch(function () {});
          try {
            var area = chrome && chrome.storage && (chrome.storage.sync || chrome.storage.local);
            if (area && window.RCDB.pruneOldClips) {
              area.get({ maxSavedClips: 0 }, function (items) {
                if (!chrome.runtime.lastError && items && items.maxSavedClips > 0) {
                  window.RCDB.pruneOldClips(items.maxSavedClips).catch(function () { /* noop */ });
                }
              });
            }
          } catch (e) { /* noop */ }
        }).catch(function (err) {
          chrome.runtime.sendMessage({
            type: 'rc:offscreen-ended', tabId: msg.tabId,
            error: String((err && err.message) || err)
          }).catch(function () {});
        });
      };

      rec.start(1000);
      current.timer = setTimeout(function () { stop(true); }, (msg.seconds || 30) * 1000 + 150);
      return { mime: rec.mimeType || 'video/webm' };
    });
  }

  function stop(save) {
    if (!current) return;
    current.discard = !save;
    clearTimeout(current.timer);
    if (current.recorder.state !== 'inactive') {
      try { current.recorder.stop(); } catch (e) { current = null; }
    }
  }
})();
