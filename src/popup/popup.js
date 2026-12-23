/* Clipper for Rumble — action popup. */
(function () {
  'use strict';
  var DB = window.RCDB, SET = window.RCSettings;
  var $ = function (id) { return document.getElementById(id); };
  var tab = null, pageStatus = null, settings = Object.assign({}, SET.DEFAULTS);
  var thumbUrls = [];

  var toastTimer = 0;
  function toast(msg, isError, ms) {
    var el = $('toast');
    el.textContent = msg;
    el.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast'; }, ms || 3200);
  }

  function isRumble(url) {
    try { var u = new URL(url || ''); return u.hostname === 'rumble.com' || u.hostname.endsWith('.rumble.com'); }
    catch (e) { return false; }
  }

  function send(type) {
    if (!tab) return Promise.resolve(null);
    return chrome.tabs.sendMessage(tab.id, { type: type }).catch(function () { return null; });
  }

  function syncTabCaptureButtons(isTabRec) {
    $('tabCaptureBtn').hidden = !!isTabRec;
    $('tabStopBtn').hidden = !isTabRec;
  }

  function refreshStatus() {
    return Promise.all([
      send('rc:status'),
      new Promise(function (resolve) {
        chrome.runtime.sendMessage({ type: 'rc:tab-capture-status' }, function (resp) {
          void chrome.runtime.lastError;
          resolve(resp || { recording: false });
        });
      })
    ]).then(function (res) {
      var st = res[0], tabCap = res[1];
      pageStatus = st;
      var isTabRec = !!(tabCap && tabCap.recording) || !!(st && st.tabRecording);
      syncTabCaptureButtons(isTabRec);

      if (st && st.ok) {
        $('reloadBox').hidden = true;
        $('modeBadge').hidden = !st.live;
        $('statusLine').textContent = isTabRec
          ? 'Recording tab…'
          : (!st.hasVideo ? 'Browse to a video to clip' : (st.live ? 'Live stream detected' : 'Ready to clip'));
        $('videoTitle').textContent = (st.meta && st.meta.title) || '';
        $('videoTitle').hidden = !st.hasVideo;
        var pct = Math.min(100, ((st.bufferedSec || 0) / Math.max(1, settings.clipLengthSec)) * 100);
        $('bufFill').style.width = st.captureAvailable ? (pct + '%') : '0%';
        $('bufferHint').textContent = isTabRec
          ? 'Tab recording in progress — see countdown on the page.'
          : (!st.hasVideo
            ? 'No active video player on this page.'
            : (st.captureAvailable
              ? ('Replay buffer: ~' + st.bufferedSec + 's / ' + settings.clipLengthSec + 's' + (st.recording ? ' · recording…' : ''))
              : 'Direct capture unavailable on this player.'));
        $('fallbackBox').hidden = !isTabRec && !st.hasVideo;
        var fbDesc = $('fallbackDesc');
        if (fbDesc) {
          fbDesc.innerHTML = st.captureAvailable
            ? '<strong>Zero-stutter live mode:</strong> Record via Chrome’s GPU compositor (never slows live playback; auto-crops to player).'
            : '<strong>Direct capture unavailable.</strong> Record the tab instead — Clip Studio crops automatically to the player.';
        }
        $('clipLast').disabled = !st.hasVideo;
        $('recordNext').disabled = !st.hasVideo;
        $('recordNextLabel').innerHTML = (st.recording || isTabRec)
          ? 'Stop &amp; save'
          : 'Record <span class="len">' + settings.clipLengthSec + '</span>s';
      } else {
        $('reloadBox').hidden = false;
        $('fallbackBox').hidden = !isTabRec;
        $('modeBadge').hidden = true;
        $('clipLast').disabled = true;
        $('recordNext').disabled = true;
        $('statusLine').textContent = 'Reload the Rumble tab to activate';
        $('bufferHint').textContent = 'Just installed or updated? Click Reload below once.';
        $('bufFill').style.width = '0%';
      }
    });
  }

  function clearThumbUrls() {
    thumbUrls.forEach(function (u) { URL.revokeObjectURL(u); });
    thumbUrls = [];
  }

  function refreshRecent() {
    DB.listClips(5).then(function (clips) {
      clearThumbUrls();
      var wrap = $('recentList'); wrap.textContent = '';
      if (!clips.length) { wrap.innerHTML = '<p class="muted empty-msg">No clips saved yet.</p>'; return; }
      clips.forEach(function (c) {
        var b = document.createElement('button');
        b.className = 'recent';
        var img = document.createElement('img'); img.alt = '';
        if (c.thumb) {
          var u = URL.createObjectURL(c.thumb);
          thumbUrls.push(u);
          img.src = u;
        }
        var mid = document.createElement('span');
        mid.innerHTML = '<span class="t"></span><span class="m"></span>';
        mid.querySelector('.t').textContent = c.title || 'Rumble clip';
        mid.querySelector('.m').textContent = new Date(c.createdAt).toLocaleString(undefined,
          { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        b.appendChild(img); b.appendChild(mid);
        b.addEventListener('click', function () {
          chrome.tabs.create({ url: chrome.runtime.getURL('src/editor/editor.html') + '?clip=' + encodeURIComponent(c.id) });
          window.close();
        });
        wrap.appendChild(b);
      });
    });
  }

  function setFormatUI(fmt) {
    document.querySelectorAll('.seg-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-format') === fmt);
    });
  }

  function launchTabCapture(payload) {
    syncTabCaptureButtons(true);
    chrome.runtime.sendMessage(Object.assign({ type: 'rc:start-tab-capture' }, payload), function (resp) {
      void chrome.runtime.lastError;
      if (resp && resp.ok) {
        toast('Recording this tab for ' + payload.seconds + 's — see countdown on page.', false, 4500);
        setTimeout(refreshStatus, 500);
      } else {
        syncTabCaptureButtons(false);
        toast('Tab capture failed: ' + ((resp && resp.error) || 'unknown error'), true, 6000);
      }
    });
  }

  function startTabCapture() {
    var payload = {
      tabId: tab ? tab.id : null,
      seconds: settings.clipLengthSec,
      rect: pageStatus ? pageStatus.rect : null,
      meta: pageStatus ? pageStatus.meta : (tab ? { title: tab.title || 'Rumble clip', channel: '', pageUrl: tab.url || '' } : null),
      at: Date.now()
    };
    // Check permission first: if not granted yet, persist pending capture so
    // background.js resumes it automatically via chrome.permissions.onAdded
    // even if Chrome's permission prompt closes this popup!
    chrome.permissions.contains({ permissions: ['tabCapture'] }, function (has) {
      if (has) {
        launchTabCapture(payload);
        return;
      }
      chrome.storage.local.set({ rcPendingTabCapture: payload }, function () {
        chrome.permissions.request({ permissions: ['tabCapture'] }, function (granted) {
          if (!granted) {
            chrome.storage.local.remove('rcPendingTabCapture');
            toast('Tab capture permission is needed for the fallback recorder.', true, 5000);
            return;
          }
          // If the popup survived the prompt, clear pending and start immediately.
          chrome.storage.local.remove('rcPendingTabCapture');
          launchTabCapture(payload);
        });
      });
    });
  }

  function wire() {
    $('reloadTabBtn').addEventListener('click', function () {
      if (!tab) return;
      chrome.tabs.reload(tab.id, {}, function () { window.close(); });
    });
    $('clipLast').addEventListener('click', function () {
      send('rc:clip-last').then(function (r) {
        if (!r) { toast('Reload the Rumble tab once to activate.', true); return; }
        toast('Clipping… watch the page for confirmation.');
        setTimeout(refreshRecent, 1500);
      });
    });
    $('recordNext').addEventListener('click', function () {
      var recording = pageStatus && pageStatus.recording;
      send(recording ? 'rc:stop-record' : 'rc:record-next').then(function (r) {
        if (!r) { toast('Reload the Rumble tab once to activate.', true); return; }
        toast(recording ? 'Saving clip…' : 'Recording the next ' + settings.clipLengthSec + 's on the page.');
        setTimeout(refreshStatus, 600);
      });
    });
    $('tabCaptureBtn').addEventListener('click', startTabCapture);
    $('tabStopBtn').addEventListener('click', function () {
      chrome.runtime.sendMessage({ type: 'rc:stop-tab-capture', save: true }, function () {
        syncTabCaptureButtons(false);
        toast('Saving tab recording…');
      });
    });
    document.querySelectorAll('.seg-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        var fmt = b.getAttribute('data-format');
        setFormatUI(fmt);
        SET.save({ defaultFormat: fmt }).then(function () { toast('Default format: ' + fmt.replace('x', ':')); });
      });
    });
    $('openLibrary').addEventListener('click', function () {
      chrome.tabs.create({ url: chrome.runtime.getURL('src/editor/editor.html') });
      window.close();
    });
    $('openOptions').addEventListener('click', function () { chrome.runtime.openOptionsPage(); });
    $('goRumble').addEventListener('click', function () {
      chrome.tabs.create({ url: 'https://rumble.com/' }); window.close();
    });
    setInterval(refreshStatus, 2000);
    window.addEventListener('unload', clearThumbUrls);
  }

  SET.load().then(function (s) {
    settings = s;
    document.querySelectorAll('.len').forEach(function (el) { el.textContent = settings.clipLengthSec; });
    setFormatUI(settings.defaultFormat);
    wire();
    refreshRecent();
    return chrome.tabs.query({ active: true, currentWindow: true });
  }).then(function (tabs) {
    tab = tabs[0] || null;
    var on = !!(tab && isRumble(tab.url));
    $('onRumble').hidden = !on;
    $('offRumble').hidden = on;
    if (on) refreshStatus(); else $('statusLine').textContent = 'Not on a Rumble page';
  });
})();
