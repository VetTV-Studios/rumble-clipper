/* Clipper for Rumble — options page. */
(function () {
  'use strict';
  var U = window.RCUtil, DB = window.RCDB, SET = window.RCSettings;
  var $ = function (id) { return document.getElementById(id); };
  var FIELDS = ['clipLengthSec', 'bufferSec', 'defaultFormat', 'defaultLayout', 'captionStyle', 'quality', 'filenameTemplate', 'hashtags', 'maxSavedClips'];
  var CHECKS = ['bufferEnabled', 'openEditorAfterClip', 'preferMp4', 'addAttribution', 'audioNormalize', 'audioFade', 'showSafeZones'];
  var NUMBERS = { clipLengthSec: 1, bufferSec: 1, maxSavedClips: 1 };

  if (new URLSearchParams(location.search).get('welcome') === '1') $('welcome').hidden = false;
  try {
    var mf = chrome.runtime && chrome.runtime.getManifest && chrome.runtime.getManifest();
    if (mf && mf.version && $('verBadge')) $('verBadge').textContent = 'v' + mf.version;
  } catch (e) { /* noop */ }

  function fill(s) {
    FIELDS.forEach(function (f) { if ($(f)) $(f).value = s[f]; });
    CHECKS.forEach(function (f) { if ($(f)) $(f).checked = !!s[f]; });
  }
  function read() {
    var out = {};
    FIELDS.forEach(function (f) { out[f] = NUMBERS[f] ? Number($(f).value) : $(f).value; });
    CHECKS.forEach(function (f) { out[f] = $(f).checked; });
    if (out.bufferSec < out.clipLengthSec + 10) out.bufferSec = out.clipLengthSec + 15;
    return out;
  }

  function refreshLib() {
    Promise.all([DB.listClips(500), DB.storageEstimate()]).then(function (r) {
      $('libInfo').textContent = r[0].length + ' clip(s) stored locally' +
        (r[1].usage ? ' · ' + U.formatBytes(r[1].usage) + ' used on this device' : '') +
        '. Clips never leave this device unless you download or share them.';
    });
  }

  function flashSaved(msg) {
    $('savedNote').textContent = msg || 'Saved ✓';
    $('savedNote').hidden = false;
    setTimeout(function () { $('savedNote').hidden = true; }, 2200);
  }

  SET.load().then(fill);
  refreshLib();

  $('form').addEventListener('submit', function (e) {
    e.preventDefault();
    var data = read();
    SET.save(data).then(function () {
      return data.maxSavedClips > 0 && DB.pruneOldClips
        ? DB.pruneOldClips(data.maxSavedClips)
        : { deleted: 0 };
    }).then(function (pruned) {
      flashSaved(pruned && pruned.deleted ? ('Saved ✓ (cleaned ' + pruned.deleted + ' old clip' + (pruned.deleted === 1 ? '' : 's') + ')') : 'Saved ✓');
      SET.load().then(fill);
      refreshLib();
    });
  });
  $('resetDefaults').addEventListener('click', function () {
    SET.save(Object.assign({}, SET.DEFAULTS)).then(function () {
      fill(SET.DEFAULTS);
      flashSaved('Reset to defaults ✓');
    });
  });
  $('openEditor').addEventListener('click', function () {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/editor/editor.html') });
  });
  $('wipe').addEventListener('click', function () {
    if (!confirm('Delete ALL stored clips and exports from this device? Downloaded files are unaffected.')) return;
    DB.listClips(1000).then(function (clips) {
      return clips.reduce(function (p, c) { return p.then(function () { return DB.deleteClip(c.id); }); }, Promise.resolve());
    }).then(refreshLib);
  });
  $('shortcuts').addEventListener('click', function () {
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });
})();
