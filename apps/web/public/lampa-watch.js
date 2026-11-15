/* Deprecated, unsupported Watch/Lampa bridge. Kept as a harmless compatibility
 * endpoint for existing plugin entries. It never modifies player handover. */
(function () {
    'use strict';
    try {
        var storage = window.Lampa && window.Lampa.Storage;
        if (storage && typeof storage.set === 'function') {
            storage.set('watch_playlist_bridge', false);
        }
    } catch (_) {
        // Missing/unavailable Lampa storage must not prevent startup or playback.
    }
}());
