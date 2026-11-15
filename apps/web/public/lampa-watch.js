/* Watch playlist bridge for Lampa Android. Enable only when Watch is the external player. */
(function () {
    'use strict';
    var installed = false;
    function install() {
        var L = window.Lampa;
        if (installed || !L || !L.Android || !L.SettingsApi) return;
        var original = L.Android.openPlayer;
        if (typeof original !== 'function') return;
        if (original.watchPlaylistBridge) { installed = true; return; }
        installed = true;
        L.SettingsApi.addComponent({ component: 'watch_player', name: 'Watch' });
        L.SettingsApi.addParam({
            component: 'watch_player',
            param: { name: 'watch_playlist_bridge', type: 'trigger', default: false },
            field: {
                name: 'Передавать названия и очередь в Watch',
                description: 'Включите, только если внешний плеер — Watch 1.0.44 или новее. Перед выбором VLC или другого плеера выключите.'
            }
        });
        L.Android.openPlayer = function (link, data) {
            if (!L.Storage.field('watch_playlist_bridge') || !data || typeof data !== 'object') {
                return original.apply(this, arguments);
            }
            var source = Array.isArray(data.playlist) && data.playlist.length ? data.playlist :
                (L.PlayerPlaylist && L.PlayerPlaylist.get ? L.PlayerPlaylist.get() : []);
            var items = [], seen = Object.create(null);
            function safeUrl(value) {
                return typeof value === 'string' && value.length <= 8192 &&
                    /^https?:\/\/[^\s/@]+(?::\d+)?(?:[/?#]|$)/i.test(value) && !/[\x00-\x20\x7f]/.test(value);
            }
            if (!safeUrl(link) || !Array.isArray(source) || source.length > 100) return original.apply(this, arguments);
            source.forEach(function (item) {
                // Lampa applies this same replacement to the selected item before the native handover.
                var url = item && typeof item.url === 'string' ? item.url.replace('&preload', '&play') : '';
                if (!safeUrl(url) || seen[url]) return;
                seen[url] = true;
                items.push({ url: url, title: typeof item.title === 'string' ? item.title.slice(0, 500) : '' });
            });
            if (!seen[link]) items.push({ url: link, title: typeof data.title === 'string' ? data.title.slice(0, 500) : '' });
            if (!items.length || items.length > 100) return original.apply(this, arguments);
            var payload = 'watch-playlist:v1:' + JSON.stringify({
                title: typeof data.title === 'string' ? data.title.slice(0, 500) : '', selected: link, items: items
            });
            if (payload.length > 196608) return original.apply(this, arguments);
            var copy = {};
            Object.keys(data).forEach(function (key) { copy[key] = data[key]; });
            copy.title = payload;
            // Preserve the native for-result launch, headers, resume and Lampa timeline callback.
            return original.call(this, link, copy);
        };
        L.Android.openPlayer.watchPlaylistBridge = true;
    }
    if (window.Lampa && window.Lampa.SettingsApi) install();
    else if (window.Lampa && window.Lampa.Listener) window.Lampa.Listener.follow('app', function (event) {
        if (event.type === 'ready') install();
    });
}());
