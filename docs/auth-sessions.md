# Login sessions (#38): httpOnly cookie + token revocation

## What changed
- Login sets an `ar_session` cookie (`HttpOnly`, `Secure` in production). The token is never in localStorage or readable by page scripts, so an XSS bug can't steal it.
- Every token has a `jti` and the user's `tokenVersion`.
  - **Logout** (`POST /api/auth/logout`) revokes that one token (stored in `revokedtokens`, auto-deleted by MongoDB when it would have expired) and clears the cookie.
  - **Log out everywhere** (`POST /api/auth/logout-all`, shield button in the top bar) bumps `tokenVersion`, ending every older token and live-update socket.
- `GET /api/auth/me` restores the session after a reload.
- **CSRF:** a POST/PUT/PATCH/DELETE that authenticates with the cookie must come from an allowed origin (`FRONTEND_URL` / `CORS_ORIGINS`), else 403.
- **Live updates:** the socket signs in with a 2-minute ticket from `GET /api/auth/socket-ticket` (re-fetched on every reconnect), so it works even where cross-site cookies are blocked.
- **API clients** (CI smoke test, curl, Postman) send `X-Auth-Mode: bearer` on login to get the token in the body, then `Authorization: Bearer <token>` as before.
- Tokens issued before this change keep working until they expire (1 day).

## Deploying on Render: pick one

### A. Same-site proxy (recommended: works in Safari and incognito)
1. Frontend static site → Redirects/Rewrites, **above** the `/*` → `/index.html` rule:
   `/api/*` → `https://<backend>.onrender.com/api/*`, action **Rewrite**.
2. Frontend env: `VITE_API_BASE_URL=/api`, `VITE_SOCKET_URL=https://<backend>.onrender.com`. Redeploy (Vite reads these at build time).
3. Backend env: `COOKIE_SAMESITE=lax`, `NODE_ENV=production`, `FRONTEND_URL=https://<frontend>.onrender.com`.

The cookie then belongs to the frontend's own domain. Proxied calls are a little slower.

### B. Direct (no rewrite)
Keep `VITE_API_BASE_URL=https://<backend>.onrender.com/api`. Backend: `NODE_ENV=production` (defaults to `SameSite=None; Secure`).
Works in Chrome, Edge and Firefox. **Safari and Chrome incognito block this cookie, so login fails there.**

## Check after deploying
DevTools → Application → Cookies: `ar_session` with HttpOnly ✓. `localStorage` has no `token`. Log in, reload (still logged in), log out, press Back (data doesn't load).
