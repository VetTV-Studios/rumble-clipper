/* Clipper for Rumble — user settings (chrome.storage.sync with local fallback). */
(function (global) {
  'use strict';

  var DEFAULTS = {
    clipLengthSec: 30,          // headline feature: 30-second clips
    bufferSec: 45,              // rolling replay buffer kept in memory
    bufferEnabled: true,        // "clip that!" instant-replay buffer
    defaultFormat: '9x16',      // vertical first — Shorts/Reels/TikTok
    defaultLayout: 'fit-blur',  // blurred backdrop looks best for 16:9 -> 9:16
    camCorner: 'top-right',     // facecam corner for split-facecam layout
    camSize: 0.30,              // facecam width ratio of source (0.20..0.45)
    splitRatio: 0.36,           // facecam height ratio of 9:16 frame (0.25..0.50)
    captionStyle: 'pill',       // pill | outline | bar
    showSafeZones: false,       // preview-only vertical UI safe guides
    audioGain: 1.0,             // 0.5..2.0 export volume multiplier
    audioNormalize: false,      // gentle compressor to even out quiet streams
    audioFade: true,            // subtle 0.25s fade-in/out at clip edges
    maxSavedClips: 0,           // 0 = unlimited; >0 auto-prunes oldest unpinned clips
    preferMp4: true,            // MP4 where Chrome supports it, else WebM
    quality: 'high',            // low | medium | high
    addAttribution: true,       // burn "via <channel> on Rumble" into exports
    filenameTemplate: 'rumble-clip-{title}-{duration}s-{format}.{ext}',
    openEditorAfterClip: true,
    hashtags: 'Rumble, clips'
  };

  var QUALITY_BPS = { low: 2500000, medium: 5000000, high: 9000000 };

  function area() {
    return (global.chrome && chrome.storage && (chrome.storage.sync || chrome.storage.local)) || null;
  }

  function load() {
    var a = area();
    if (!a) return Promise.resolve(Object.assign({}, DEFAULTS));
    return new Promise(function (resolve) {
      a.get(DEFAULTS, function (items) {
        void (global.chrome && chrome.runtime && chrome.runtime.lastError);
        resolve(Object.assign({}, DEFAULTS, items || {}));
      });
    });
  }

  function save(patch) {
    var a = area();
    if (!a) return Promise.resolve(patch);
    return new Promise(function (resolve) {
      a.set(patch, function () {
        void (global.chrome && chrome.runtime && chrome.runtime.lastError);
        resolve(patch);
      });
    });
  }

  var api = { DEFAULTS: DEFAULTS, QUALITY_BPS: QUALITY_BPS, load: load, save: save };
  global.RCSettings = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
