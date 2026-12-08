# Netlify deployment

The GitHub repository supports Netlify for the website and a persistent Python service for the API/database. Connecting GitHub deploys the website code; it does not run `server.py` or copy your local database. Do not publish the repository folder directly or use a catch-all `/* /index.html 200` rule for the API.

## Website settings

To prepare a clean folder for upload, run `node scripts/package-netlify.mjs`. It creates **NETLIFY-UPLOAD**, containing the website source, prebuilt assets, Netlify configuration and gateway code. Upload the whole folder while signed in to Netlify so it can run the configured build, or use the already connected GitHub repository. Uploading the prebuilt `dist` folder alone publishes only static files and does not build the gateway. See [Netlify's upload/deploy options](https://docs.netlify.com/deploy/create-deploys/).

The upload package does not remove the one-time backend requirement. The message **Netlify backend setup is incomplete** means the Python service connection and access settings have not been configured in that Netlify project. A different folder or a new upload does not supply those values automatically.

Use the existing Netlify site connected to this GitHub repository:

- Branch: `main`
- Base directory: repository root (leave blank)
- Build command: `node scripts/build-netlify.mjs`
- Publish directory: `dist`

`netlify.toml` includes these settings, the named page routes and the Edge Function API gateway. Use a deployment that runs the configured build so Netlify also builds the gateway. The generated `dist` folder contains only website assets and a JSON fallback for unavailable API routes. SQLite databases, uploads, Python source and routing keys are excluded.

In **Project configuration → Environment variables**, set these variables with a scope that includes **Functions**, then redeploy:

| Variable | Value |
| --- | --- |
| `DELIVERY_API_URL` | Public HTTPS backend origin, for example `https://your-backend.example.com`; no `/api` suffix |
| `DELIVERY_API_TOKEN` | A random secret of at least 32 characters; the same value on the backend |
| `DELIVERY_SITE_USERNAME` | Your chosen website login name |
| `DELIVERY_SITE_PASSWORD` | Your chosen website password, at least 12 characters |

The site login protects the shared records; the backend token is sent only between Netlify and Python. Neither is included in the browser files. Generate the API token locally with `python -c "import secrets; print(secrets.token_urlsafe(48))"` and save it in the environment settings, never in GitHub.

If the site already uses **Netlify-enforced visitor authentication**, you can set `DELIVERY_SITE_AUTH=netlify` instead of adding the username/password pair. Keep the platform's visitor protection enabled for production, previews and branch deploys using this setting. This is an explicit choice to use Netlify's existing access control; do not set it on an unprotected site. `dispatch-wye.netlify.app` was returning a Netlify Login Redirect when checked, so access is needed to verify its deployed pages.

If the backend is not configured, the website can still load, but API requests return a clear JSON setup message. The app does not pretend that records have loaded or saved. Authentication pages, upstream HTML errors, redirects and connection failures cannot be treated as valid delivery JSON.

## Persistent backend

Run the included Python service on a host that supports a long-running process, an HTTPS endpoint and persistent storage. The included Dockerfile is one deployment option. Mount a persistent volume at `/var/lib/delivery-count`, writable by UID 10001. Use one backend instance, because route jobs run in that instance's memory.

Set:

| Backend variable | Value |
| --- | --- |
| `DELIVERY_CLOUD_MODE` | `1` (already set in Docker) |
| `DELIVERY_API_TOKEN` | The same random secret configured in Netlify |
| `DELIVERY_DATA_DIR` | Persistent data directory; Docker defaults to `/var/lib/delivery-count` |
| `PORT` | Listening port assigned by the host; defaults to `8765` |
| `OPENROUTESERVICE_API_KEY` | Your existing routing key, stored as a backend secret |
| `DELIVERY_BACKUP_INTERVAL_DAYS` | `4` (already set in Docker) |

Start command without Docker: `python server.py`. Health-check path: `/healthz`. All `/api` paths require the server token in cloud mode. Invalid/missing tokens prevent backend access. Routing retains the configured 3.25 m height, 4,700 kg loaded weight and Heston base when the routing key is supplied through the environment. An existing `travel-settings.json` in the persistent data directory can provide those settings instead.

Backups use SQLite's consistent snapshot API, are checked for integrity, and go to `data-directory/backups`. The cloud backup worker checks on startup and hourly, backing up when the last backup is at least four days old. `DELIVERY_BACKUP_DIR` can override the destination. The existing PC service and its Windows backup task retain their defaults.

### Use the existing PC as the backend

Netlify cannot reach `localhost`, `192.168.x.x` or another private Wi-Fi address. A secured public HTTPS tunnel or equivalent reachable server endpoint is required. Do not point `DELIVERY_API_URL` at a Wi-Fi address.

To retain the existing local website on port 8765, run a separate token-protected Python process on port 8766 against the same database, and point the HTTPS tunnel at that process. Set `DELIVERY_CLOUD_MODE=1` and `DELIVERY_API_TOKEN` for that process only. This keeps the normal local service available while protecting the internet-facing API. The PC and tunnel must stay running. A permanent tunnel URL is preferable to a temporary URL that changes on restart.

### Keep the existing records when moving to a server

Run `python backup.py` on the PC. Its printed SQLite backup path contains deliveries, unit images, issue attachments, contact records, saved trips and Dispatch tasks. Stop the destination backend, place that backup at its persistent data directory as `deliveries.sqlite3`, and restart it. Keep routing secrets in the backend environment or its private configuration. GitHub and the Netlify build deliberately do not upload your local data. Decide which database is the shared source before switching users to the hosted website.

## Verification

1. The backend `/healthz` responds with `{"status":"ok"}`.
2. The backend rejects `/api/history` without its server token.
3. Redeploy Netlify after setting the environment variables.
4. Sign in to the website and confirm delivery history, maintenance and Dispatch show the existing data.
5. Test an import and an attachment using a test delivery/issue, then check a saved trip and video playback.

The gateway streams workbook and attachment bodies instead of encoding them inside a serverless JSON request. It preserves API paths/query strings, upload methods and video range responses. The Python application keeps its 50 MB file limit; hosting/tunnel limits and network timeouts can also affect uploads. A failed upload response is not confirmation that nothing was saved: check history before retrying.

For routing and environment settings, see [Netlify Edge Functions](https://docs.netlify.com/build/edge-functions/get-started/) and [Edge environment variables](https://docs.netlify.com/build/edge-functions/environment-variables/).
