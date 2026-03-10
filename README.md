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
