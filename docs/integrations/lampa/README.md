# Lampa → Watch named queue handoff

This is a reviewable patch against the official Lampa **v1.13.6** source, specifically [`MainActivity.kt`](https://github.com/lampa-app/LAMPA/blob/v1.13.6/app/src/main/java/top/rootu/lampa/MainActivity.kt). The patch retains the upstream file context and does not replace or reattribute Lampa's source. It has not been submitted upstream, published as a Lampa APK, or installed on user devices.

## Contract

For the generic external-player branch targeting `ru.net.watch.tv`, forward the queue already held in Lampa's native state through ordinary Android Intent extras:

| Extra | Type | Value |
| --- | --- | --- |
| `playlist` | String | JSON array of `{ "url": "…", "title": "…" }` objects |
| `playlist_index` | Int | Index whose URL matches the unchanged selected Intent data URI |

The current URI, current title, playback position and existing top-level request headers remain unchanged. No serialized data is hidden inside the title or quality labels. No card or account object is included. Media URLs necessarily retain their existing access tokens and must not be logged.

The sender accepts HTTP(S) URLs with a host and without userinfo/control characters, deduplicates URLs, and bounds the queue to 100 entries, each URL to 8192 characters, each title to 500 characters, and the encoded JSON to **196608 UTF-8 bytes**. It recomputes the selected index after filtering. If the selected item is absent, or the payload exceeds the bound, these optional extras are omitted. The upstream native `PlaylistItem` model has no per-item headers; this patch cannot supply them. The separate VLC launch branch is unchanged.

## Compatibility and delivery

The matching Watch Android consumer has been implemented and reviewed with host tests, including Russian titles, selection validation, and preservation of existing queue identity on metadata changes. The consumer accepts the ordinary extras while preserving the explicit selected Intent title. That Watch change must be included in the installed Watch release before relying on this contract; this documentation commit itself ships no APK.

**The Lampa sender still requires an upstream update or a separately built compatible Lampa application.** Existing official Lampa installations do not acquire this behavior from a Watch update. A locally built Lampa APK cannot replace an official installation in place without the original signing key; this patch does not supply that key or claim signing compatibility.

The provider must already attach a named playlist before launching playback, and Lampa must retain that playlist in native state. Provider behavior and the `playlist_next` setting affect this step. The patch does not synthesize missing episodes or editorial names. No TMDB API key, metadata service, or companion extension is needed to transport names already present in that queue.

## Validation

`git apply --check` passed against the unmodified official v1.13.6 `MainActivity.kt`; the applied result matched the prepared source byte for byte. The exact added Kotlin block also compiled against the actual Android 35 `android.jar` and AndroidX core-ktx using small typed state fixtures. This was **not** a full Lampa build. A complete sender APK build and an end-to-end run with the patched sender are not claimed here.
