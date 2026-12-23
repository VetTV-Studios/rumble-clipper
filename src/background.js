/* Clipper for Rumble — MV3 service worker.
 * Handles keyboard commands, the context menu, opening the editor,
 * downloads, badge feedback, and the offscreen tabCapture fallback.
 * No network calls are made from here. */

var EDITOR_PATH = 'src/editor/editor.html';
var activeTabCapture = null; // { tabId, startedAt, seconds }
var tabCaptureStarting = false;

function isRumbleTab(tab) {
  try {
    var u = new URL(tab.url || '');
    return u.hostname === 'rumble.com' || u.hostname.endsWith('.rumble.com');
  } catch (e) { return false; }
}

function sendToTab(tabId, message) {
  if (!tabId) return Promise.resolve(null);
  return chrome.tabs.sendMessage(tabId, message).catch(function () { return null; });
}

function safeCreateTab(props, retriesLeft) {
  var left = retriesLeft == null ? 3 : retriesLeft;
  return chrome.tabs.create(props).catch(function (err) {
    var msg = String((err && err.message) || err || '');
    if (left > 0 && /cannot be edited right now|dragging/i.test(msg)) {
      return new Promise(function (resolve) {
        setTimeout(function () { resolve(safeCreateTab(props, left - 1)); }, 250);
      });
    }
    return null;
  });
}

function sendToActiveRumbleTab(message) {
  return chrome.tabs.query({ active: true, currentWindow: true }).then(function (tabs) {
    var tab = tabs[0];
    if (!tab || !isRumbleTab(tab)) return null;
    return sendToTab(tab.id, message);
  }).catch(function () { return null; });
}

function openEditor(clipId) {
  var url = chrome.runtime.getURL(EDITOR_PATH) + (clipId ? '?clip=' + encodeURIComponent(clipId) : '');
  return safeCreateTab({ url: url, active: true });
}

function setBadge(text, color, persist) {
  try {
    chrome.action.setBadgeText({ text: text || '' });
    if (color) chrome.action.setBadgeBackgroundColor({ color: color });
    if (text && !persist) setTimeout(function () { chrome.action.setBadgeText({ text: '' }); }, 4000);
  } catch (e) { /* noop */ }
}

/* ---------------- install / menus / commands ---------------- */
chrome.runtime.onInstalled.addListener(function (details) {
  chrome.contextMenus.removeAll(function () {
    void chrome.runtime.lastError;
    chrome.contextMenus.create({
      id: 'rc-clip-last', title: 'Clip last 30 seconds',
      contexts: ['page', 'video'], documentUrlPatterns: ['*://rumble.com/*', '*://*.rumble.com/*']
    });
    chrome.contextMenus.create({
      id: 'rc-record-next', title: 'Record next 30 seconds',
      contexts: ['page', 'video'], documentUrlPatterns: ['*://rumble.com/*', '*://*.rumble.com/*']
    });
    chrome.contextMenus.create({
      id: 'rc-open-library', title: 'Open my clips',
      contexts: ['action']
    });
  });
  if (details.reason === 'install') {
    safeCreateTab({ url: chrome.runtime.getURL('src/options/options.html') + '?welcome=1' });
  }
});

chrome.contextMenus.onClicked.addListener(function (info, tab) {
  if (info.menuItemId === 'rc-open-library') return void openEditor(null);
  if (!tab || !isRumbleTab(tab)) return;
  var type = info.menuItemId === 'rc-clip-last' ? 'rc:clip-last' : 'rc:record-next';
  sendToTab(tab.id, { type: type });
});

chrome.commands.onCommand.addListener(function (command) {
  if (command === 'clip-last-30') sendToActiveRumbleTab({ type: 'rc:clip-last' });
  else if (command === 'record-next-30') sendToActiveRumbleTab({ type: 'rc:record-next' });
});

/* ---------------- resume pending tabCapture after permission grant ----------------
 * In Chrome, calling chrome.permissions.request() from the popup opens a
 * permission prompt that immediately closes the popup — killing popup.js
 * before its callback runs. Watching permissions.onAdded here resumes the
 * user's requested tab recording seamlessly as soon as they click Allow.
 */
if (chrome.permissions && chrome.permissions.onAdded) {
  chrome.permissions.onAdded.addListener(function (perms) {
    if (!perms || !perms.permissions || perms.permissions.indexOf('tabCapture') === -1) return;
    chrome.storage.local.get('rcPendingTabCapture', function (items) {
      var pending = items && items.rcPendingTabCapture;
      chrome.storage.local.remove('rcPendingTabCapture');
      if (!pending || (Date.now() - (pending.at || 0)) > 90000) return;
      startTabCapture(pending).catch(function (err) {
        if (pending.tabId) {
          sendToTab(pending.tabId, {
            type: 'rc:tab-recording-state', active: false,
            error: 'Tab capture failed: ' + String((err && err.message) || err)
          });
        }
      });
    });
  });
}

/* ---------------- messages ---------------- */
chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || !msg.type) return;
  if (msg.type === 'rc:open-editor') {
    openEditor(msg.clipId).then(
      function () { sendResponse({ ok: true }); },
      function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    );
    return true;
  }
  if (msg.type === 'rc:clip-created') {
    setBadge('✓', '#8dc63f');
    sendResponse({ ok: true });
    return;
  }
  if (msg.type === 'rc:capture-blocked') {
    setBadge('!', '#d93025');
    if (sender.tab) chrome.storage.local.set({ rcPendingRect: { tabId: sender.tab.id, rect: msg.rect, at: Date.now() } });
    sendResponse({ ok: true });
    return;
  }
  if (msg.type === 'rc:tab-capture-status') {
    sendResponse({ ok: true, recording: !!activeTabCapture, state: activeTabCapture });
    return;
  }
  if (msg.type === 'rc:start-tab-capture') {
    startTabCapture(msg).then(
      function (r) { sendResponse({ ok: true, result: r }); },
      function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    );
    return true;
  }
  if (msg.type === 'rc:stop-tab-capture') {
    stopTabCapture(msg.save !== false).then(
      function () { sendResponse({ ok: true }); },
      function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    );
    return true;
  }
  if (msg.type === 'rc:offscreen-ended') {
    var tabId = activeTabCapture ? activeTabCapture.tabId : msg.tabId;
    activeTabCapture = null;
    if (msg.error) setBadge('!', '#d93025');
    else setBadge('', null);
    if (tabId) {
      sendToTab(tabId, {
        type: 'rc:tab-recording-state', active: false,
        error: msg.error || '', saved: !!msg.clipId
      });
    }
    sendResponse({ ok: true });
    return;
  }
  if (msg.type === 'rc:download-export') {
    if (msg.url && msg.filename) {
      chrome.downloads.download({ url: msg.url, filename: msg.filename, saveAs: !!msg.saveAs })
        .then(function (id) { sendResponse({ ok: true, downloadId: id }); })
        .catch(function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); });
      return true;
    }
    sendResponse({ ok: false, error: 'Missing url/filename' });
    return;
  }
});

/* ---------------- tabCapture fallback (offscreen) ----------------
 * Used only when the player's media is not origin-clean and
 * video.captureStream() is unavailable. Records the whole tab;
 * the editor crops to the video's rectangle during export.
 */
var offscreenCreating = null;

function ensureOffscreen() {
  if (offscreenCreating) return offscreenCreating;
  offscreenCreating = chrome.offscreen.hasDocument().then(function (has) {
    if (has) return true;
    return chrome.offscreen.createDocument({
      url: 'src/offscreen.html',
      reasons: ['USER_MEDIA'],
      justification: 'Record the active Rumble tab (video + audio) when the player blocks direct media capture, so the user can save a 30-second clip locally.'
    }).then(function () { return true; });
  }).then(function (ok) {
    offscreenCreating = null;
    return ok;
  }, function (e) {
    offscreenCreating = null;
    throw e;
  });
  return offscreenCreating;
}

function resolveTargetTab(opts) {
  if (opts && opts.tabId) {
    return chrome.tabs.get(opts.tabId).catch(function () { return null; });
  }
  return chrome.tabs.query({ active: true, currentWindow: true }).then(function (tabs) {
    return tabs[0] || null;
  });
}

function startTabCapture(opts) {
  opts = opts || {};
  if (activeTabCapture || tabCaptureStarting) {
    return Promise.resolve({ ok: true, started: true, alreadyRunning: true });
  }
  tabCaptureStarting = true;
  return resolveTargetTab(opts).then(function (tab) {
    if (!tab || !isRumbleTab(tab)) throw new Error('Open a Rumble video tab first.');
    var seconds = opts.seconds || 30;
    return ensureOffscreen().then(function () {
      return chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    }).then(function (streamId) {
      return chrome.runtime.sendMessage({
        target: 'rc-offscreen', type: 'rc:offscreen-start',
        tabId: tab.id,
        streamId: streamId,
        seconds: seconds,
        rect: opts.rect || null,
        meta: opts.meta || { title: tab.title || 'Rumble clip', channel: '', pageUrl: tab.url || '' }
      });
    }).then(function (resp) {
      if (!resp || !resp.ok) throw new Error((resp && resp.error) || 'Could not start tab capture.');
      tabCaptureStarting = false;
      activeTabCapture = { tabId: tab.id, startedAt: Date.now(), seconds: seconds };
      setBadge('REC', '#d93025', true);
      sendToTab(tab.id, { type: 'rc:tab-recording-state', active: true, seconds: seconds });
      return resp;
    });
  }).catch(function (e) {
    tabCaptureStarting = false;
    throw e;
  });
}

function stopTabCapture(save) {
  return chrome.runtime.sendMessage({ target: 'rc-offscreen', type: 'rc:offscreen-stop', save: save !== false })
    .catch(function () { activeTabCapture = null; setBadge('', null); });
}
