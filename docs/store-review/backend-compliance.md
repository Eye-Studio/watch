# Watch mobile store review: backend and web

## Public production URLs

- Privacy policy: `https://watch.net.ru/privacy`
- Terms: `https://watch.net.ru/terms`
- Support: `https://watch.net.ru/support`
- Account deletion: `https://watch.net.ru/account/delete`

Verify all four without authentication after every production deployment. Confirm that `support@watch.net.ru` is a monitored mailbox before submission.

## Reviewer access

Do not add a production bypass or embed credentials in source, store metadata, screenshots or this repository. The app remains usable anonymously. For account/social review, create a dedicated provider account controlled by the review team, without 2FA or expiring challenges, and enter it only in App Store Connect / Play Console review access fields. Apple review must also be able to use Sign in with Apple.

Seed social and room fixtures only after the dedicated account has signed in normally and its Watch user ID is known:

```sh
cd apps/server
REVIEW_SEED_CONFIRM=YES \
REVIEW_SEED_TARGET_USER_ID='<existing-review-user-id>' \
REVIEW_SEED_MEDIA_URL='<licensed-https-mp4-or-m3u8>' \
REDIS_URL='<production-or-staging-redis>' \
node scripts/seed-review-data.mjs
```

The command deliberately contains no password. The temporary profile and room expire after 48 hours; run the exact cleanup command printed by the seed script after review to remove reciprocal social references immediately. Use a media asset for which distribution rights are documented.

## Required native flows

- Account settings expose full account deletion, call `DELETE /api/account` with `{ "confirmation": "DELETE" }`, clear local credentials on success, and show a destructive confirmation.
- Profiles expose Block and Report. Room/content UI exposes Report. Blocking must be reversible from settings.
- Legal/support links are reachable without sign-in.
- Camera and microphone permission prompts occur only immediately before the feature is used; denial keeps the room usable.
- Anonymous users must be able to understand which data is temporary and must not be presented as registered accounts.

## Review metadata checklist

### App Store Connect

- Privacy Policy URL and optional User Privacy Choices URL.
- App Privacy answers include identifiers, contact info, user content, social graph, device/session and diagnostics actually collected by the app and backend.
- Review notes explain QR pairing, room creation, camera/microphone, reactions, playlist roles, account deletion, blocking and reporting.
- Provide a stable licensed MP4/HLS URL and two devices/account identities for the conference test.
- Confirm Sign in with Apple works with production `APPLE_CLIENT_ID` and the app bundle entitlement.
- Add support URL, screenshots, age rating and export-compliance answers.

### Google Play Console

- Complete Data safety for all collected/shared data and transport encryption.
- Declare both in-app and web account deletion; use the public deletion URL above.
- App access instructions use a dedicated review account only if review cannot cover the feature anonymously.
- Complete camera/microphone permission declarations if requested, content rating, target audience, ads declaration and support contact.
- Upload a signed Android App Bundle and test the exact release artifact, not only a debug APK.

## Operational moderation

User and room reports are available to Basic-authenticated admins at `GET /api/admin/reports`; resolve with `POST /api/admin/reports/:reportId/resolve`. A monitored owner must review the queue and respond promptly. Code alone does not satisfy moderation policy without this process.

## Remaining legal and operational gates

- Confirm rights for every sample video, screenshot and store preview. Watch must not advertise or bundle unauthorized movie streams.
- Publish a real legal entity/contact and jurisdiction-appropriate policy text; the repository copy is a technical baseline, not legal advice.
- Define and implement a documented retention/deletion schedule for moderation and infrastructure logs.
- Configure and runtime-test the implemented Apple token exchange/revocation using server-only production credentials before claiming provider-token revocation on account deletion.

For mobile OAuth callbacks and APNs/FCM production setup, follow `docs/mobile-push-production.md`.
