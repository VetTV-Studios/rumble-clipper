/* Offscreen tab-capture recorder (fallback path only).
 * Records the tab stream handed over by the service worker, keeps tab audio
 * audible via AudioContext passthrough, stores the result as a clip
 * (mode: 'tab') together with the video's on-page rect, then asks the worker
 * to open the editor, which crops on export. */
(function () {
  'use strict';
  var current = null; // { recorder, tracks, audioCtx, timer, discard, resolve, reject }

  function uid() {
    return window.RCUtil ? window.RCUtil.uid()
      : ('c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || msg.target !== 'rc-offscreen') return;
    if (msg.type === 'rc:offscreen-start') {
      start(msg).then(
        function (r) { sendResponse({ ok: true, clipId: r }); },
        function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
      );
      return true;
    }
    if (msg.type === 'rc:offscreen-stop') {
      stop(msg.save !== false);
      sendResponse({ ok: true });
    }
  });

  function start(msg) {
    if (current) return Promise.reject(new Error('A tab recording is already running.'));
    return navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: msg.streamId } },
      video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: msg.streamId, maxFrameRate: 30 } }
    }).then(function (stream) {
      return new Promise(function (resolve, reject) {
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
        var mime = window.RCUtil ? window.RCUtil.pickMimeType(true) : '';
        var rec;
        try {
          rec = new MediaRecorder(stream, {
            mimeType: mime || undefined, videoBitsPerSecond: 9000000, audioBitsPerSecond: 192000
          });
        } catch (e) {
          rec = new MediaRecorder(stream, { videoBitsPerSecond: 9000000, audioBitsPerSecond: 192000 });
        }
        var videoTrack = stream.getVideoTracks()[0];
        var vSettings = videoTrack && videoTrack.getSettings ? videoTrack.getSettings() : {};
        current = {
          recorder: rec, tracks: stream.getTracks(), audioCtx: audioCtx,
          discard: false, resolve: resolve, reject: reject
        };
        rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
        rec.onstop = function () {
          var cur = current;
          current = null;
          stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) { /* noop */ } });
          if (audioCtx) { try { audioCtx.close(); } catch (e) { /* noop */ } }
          if (cur && cur.discard) return reject(new Error('Tab recording cancelled.'));
          if (!chunks.length) return reject(new Error('Tab capture produced no data.'));
          var blob = new Blob(chunks, { type: rec.mimeType || mime || 'video/webm' });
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
            chrome.runtime.sendMessage({ type: 'rc:open-editor', clipId: clip.id });
            chrome.runtime.sendMessage({ type: 'rc:clip-created', clipId: clip.id });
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
            resolve(clip.id);
          }).catch(reject);
        };
        rec.start(250);
        current.timer = setTimeout(function () { stop(true); }, (msg.seconds || 30) * 1000 + 150);
      });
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
