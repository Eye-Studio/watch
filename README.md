# cinema

This repository currently contains:

- `apps/web` - web client
- `apps/server` - NestJS signaling backend

## Local run in containers

```bash
docker compose up --build
```

Services:

- web (nginx + app): `http://localhost:3100`
- redis: internal Docker network only

## Accounts and device sign-in

The web sign-in and profile UI opens as a glass modal inside Watch. Configure
Google, Yandex and VK OAuth applications with these callback URLs:

```text
https://<PROJECT_WATCH_DOMAIN>/auth/google
https://<PROJECT_WATCH_DOMAIN>/auth/yandex
https://<PROJECT_WATCH_DOMAIN>/auth/vk
```

Native apps use the same API. Send a session token as `Authorization: Bearer
<token>` for HTTP and as Socket.IO `handshake.auth.token` for realtime calls.
To authorize a TV, PWA or another phone from an already signed-in phone:

1. New device calls `POST /api/device-pairings` with `deviceId`, `name`, `type`.
2. It renders the returned `approvalUrl` as QR and polls `GET
   /api/device-pairings/:token`.
3. The signed-in phone opens the QR URL and confirms it.
4. The poll returns a one-time `accessToken`; store it in the platform's secure
   credential storage.

Social endpoints are under `/api/profiles`, `/api/friend-requests` and
`/api/social`. The latter returns network rooms, followed users, friends, and
pending requests; `/api/me` returns the account's devices.

## Production deploy (GitHub Actions + Docker)

The workflow `.github/workflows/deploy.yml` builds and pushes:

- `ghcr.io/<GHCR_OWNER>/<GHCR_REPO>:<sha>-server`
- `ghcr.io/<GHCR_OWNER>/<GHCR_REPO>:<sha>-web`

Then deploys to your server via SSH using `deploy/docker-compose.prod.yml`.

### Why this does not break existing services

- It uses a separate compose project name: `cinema`
- It does not expose Redis publicly
- Web (nginx) binds only to localhost: `127.0.0.1:${PROJECT_WATCH_PORT}`
- Existing host edge proxy can reverse proxy by domain to that port

### Required GitHub repository variables

- `GHCR_OWNER`
- `GHCR_REPO`
- `SSH_HOST`
- `SSH_PORT`
- `SERVER_DIR`
- `PROJECT_WATCH_DOMAIN` (e.g. `watch.example.com`)
- `PROJECT_WATCH_PORT` (e.g. `3100`)
- `ROOM_STATE_TTL_SEC` (optional, default handled by app)
- `INVITE_TTL_SEC` (optional, default `86400`)
- `WAITER_TTL_SEC` (optional, default `86400`)
- `ROTATE_ROOM_INVITE_ON_JOIN` (optional, default `true`; set `false` to keep one stable room invite)

### Required GitHub repository secrets

- `SSH_USER`
- `SSH_KEY`
- `GHCR_PAT`
- `REDIS_URL` (optional; if absent, local Redis container is used)
- `TURN_AUTH_SECRET` (long random value shared only by the backend and coturn; browsers receive temporary HMAC credentials after three failed direct connection attempts)
