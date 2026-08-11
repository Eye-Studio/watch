# Mobile authentication and push production setup

## HTTP contract

All push-token routes require a valid Watch bearer session. The `deviceId` must already be registered to that same account.

- `PUT /api/devices/:deviceId/push-token`
  - iOS body: `{ "provider": "apns", "token": "<hex>", "environment": "sandbox" | "production" }`
  - Android body: `{ "provider": "fcm", "token": "<FCM token>" }`
- `DELETE /api/devices/:deviceId/push-token`

Tokens are replaced atomically on rotation and removed when a device or account is revoked. Delivery is allowed only while the same account/device has a live, non-expired server session; a stale registration is removed instead of receiving a push. Social payloads may contain the actor's display name, but never email addresses, media URLs or auth credentials. Android notifications use the existing `watch_updates` channel.
Push tokens are encrypted at rest with AES-256-GCM.

Social events currently sent: `followed`, `friend_request`, `friend_accepted`, `friend_rejected`. Room-presence events use `room_presence` and are sent to the union of the participant's followers and friends when that participant enters a room.

Every payload has a stable `notificationId` and `action: "show" | "cancel"`. Social IDs have the form `social:<type>:<actorUserId>` and room IDs have the form `room:<roomId>:<actorUserId>`. Unfollow, request withdrawal, relationship removal, room leave and room close remove the matching unread server event where applicable and send `cancel` using the same ID. Android delivery is data-only with high priority and `collapse_key=notificationId`; iOS uses `apns-collapse-id`, and cancellation is a background push without an alert. Clients must replace/cancel their local notification by this ID rather than creating another row.

## Android OAuth callback

The backend accepts both the legacy `watch://oauth` callback and exactly `${FRONTEND_URL}/mobile/oauth`. It rejects arbitrary HTTPS return URLs. Production Android should request:

`https://watch.net.ru/auth/<provider>?returnTo=https%3A%2F%2Fwatch.net.ru%2Fmobile%2Foauth`

The backend publishes `https://watch.net.ru/.well-known/assetlinks.json` from `ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS`. Include both the Play App Signing SHA-256 certificate and any separately distributed production certificate. Do not use the upload/debug certificate as the only association.

## GitHub repository configuration

Variables (not credentials):

- `APPLE_CLIENT_ID` — `eye.cine`, the actual production iOS bundle identifier and Apple audience.
- `APPLE_TEAM_ID` — `7YAKNTR4V3`; `APPLE_KEY_ID` — the generated key's identifier.
- `APNS_TEAM_ID` — `7YAKNTR4V3`; `APNS_KEY_ID`; `APNS_BUNDLE_ID` — `eye.cine`.
- `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`.
- `ANDROID_APP_PACKAGE` — `ru.net.watch.tv`; `ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS` — comma-separated production fingerprints.

Encrypted Secrets:

- `APPLE_PRIVATE_KEY_B64` — base64 of the full Sign in with Apple `.p8` file.
- `APPLE_TOKEN_ENCRYPTION_KEY` — exactly 32 random bytes encoded as base64.
- `APNS_PRIVATE_KEY_B64` — base64 of the APNs `.p8` file (may be the same physical key only if its Apple capabilities permit both uses; keep secret names separate).
- `FCM_PRIVATE_KEY_B64` — base64 of the Firebase service-account PEM private key only, not the whole JSON file.
- `PUSH_TOKEN_ENCRYPTION_KEY` — exactly 32 random bytes encoded as base64; rotate only with an explicit token re-registration migration.

Generate base64 without line wrapping, for example `base64 < AuthKey_XXXX.p8 | tr -d '\n'`, and enter it directly into GitHub Secrets. Never add the resulting value to shell history, source, logs or review notes.

## Apple Developer / App Store Connect

1. Enable Sign in with Apple and Push Notifications for the production App ID.
2. Create the Sign in with Apple key and APNs token-signing key; record their Key IDs once and store `.p8` files securely.
3. Ensure both `APPLE_CLIENT_ID` and `APNS_BUNDLE_ID` are exactly `eye.cine`, matching the signed app and APNs topic. The Apple Team ID is `7YAKNTR4V3`.
4. The iOS client sends `identityToken`, one-time `authorizationCode`, raw `nonce`, and `deviceId` to `POST /api/mobile-session/apple`; the request sent to Apple uses SHA-256 of the raw nonce.
5. Test APNs sandbox with a development entitlement and production only with a TestFlight/App Store entitlement. Register the matching environment with the server; a sandbox token does not work on production APNs.

## Firebase / Google Cloud / Play Console

1. Register application ID `ru.net.watch.tv` in the Firebase project and use the release `google-services.json` only in the Android build configuration intended for that project.
2. Enable the Firebase Cloud Messaging API (HTTP v1).
3. Create a dedicated service account with the minimum Firebase Cloud Messaging send permission. Do not use an Owner/Editor service account.
4. Put only project ID, client email and private key into the variables/secrets above.
5. Test token refresh, logout, device revoke, notification permission denial and delivery from a Play internal-testing build with R8 enabled.

## Runtime checks before submission

- Apple login first sign-in and repeat sign-in (Apple only supplies name/email initially).
- Apple account deletion revokes the stored refresh token and local Watch sessions.
- APNs development and TestFlight production delivery.
- FCM foreground/background/terminated delivery on Android 13+ after runtime notification permission.
- Tapping a social notification opens the app without automatically performing an action; the client may then refresh the unread social state.
- Revoked device tokens no longer receive pushes; APNs 410 and FCM 404 registrations are removed automatically.
