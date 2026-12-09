# Run the complete application on Netlify

The cloud version runs JavaScript on **Netlify Server**, stores shared records in **Netlify Database (Postgres)** and saves photos, videos, invoices and backups in **Netlify Blobs**. It does not need a running PC, a Python host, DELIVERY_API_URL, DELIVERY_API_TOKEN or the old gateway login variables. Localhost can use the same cloud records and application accounts through the local shared-cloud interface. The original standalone Python/SQLite mode remains available explicitly for recovery.

## Application login

Login credentials are stored as a salted PBKDF2 password hash in the ignored **private-config/site-auth.json**, together with a private session-signing key. The configured username is admin; the password is not stored in plaintext. The standalone SQLite server loads this file on startup. Shared-cloud localhost delegates sign-in to Netlify and does not load a separate login configuration. The private upload folder includes a copy outside dist, bundled only into Netlify Server. Never commit private-config or publish it as static files.

For a GitHub-only Netlify deployment, set **DELIVERY_LOGIN_CONFIG** to the JSON content of this private file, marked secret for the production context with Builds and Functions scopes; GitHub does not contain the login secret. For source-folder deployment the build creates a private backend bootstrap module from the included credential file, so it works with either Netlify Server deployment format. The generated cloud/private-auth-config.mjs is ignored by Git and is never copied into dist. A hosted secret takes precedence and prevents a credential copy being generated into the module. To change credentials locally, run `.venv/Scripts/python.exe scripts/setup-auth.py --username admin`, enter the new password when prompted, restart localhost and rebuild the private upload folder. Replacing the credential file expires existing sessions.

Sessions expire after 12 hours and can be cleared with **Sign out**. HTTPS cookies are Secure and all session cookies are HttpOnly and SameSite=Lax. Login attempts are rate limited. The application login supplements the existing private-project protection; it does not make the Netlify project public.

## Deploy the source

Use a Netlify project with Netlify Server available and a credit-based plan supporting Netlify Database. Keep the project **private**, or use **Netlify team-login protection**. The API requires authenticated Netlify user context and fails closed if the project is made public. Staff accounts must also be allowed through this Netlify protection; application accounts do not grant Netlify project access.

## Team accounts and permissions

Sign in as the existing administrator and open **Admin settings** in the navigation. Add accounts, set their passwords and select **No access**, **View only** or **View & edit** independently for Delivery tracker, Unit maintenance, Dispatch Tasks and Edit deliveries. Presets provide Delivery tracker only, Dispatch team (all operational sections) and View all operational sections. Cloud settings and Admin settings are always administrator-only. No example staff accounts are created automatically.

Navigation shows only permitted sections. The backend also checks each request, including attachments, uploads and background jobs. Account changes, password resets and disabling an account immediately invalidate its existing sessions. Disabled accounts retain their settings and can be re-enabled by the administrator. The protected original administrator cannot be replaced by a team account.

Accounts belong to each installation's database and are included in its backups. Existing local accounts are included in a fresh migration export; importing them keeps any account already created on the cloud with the same username. Without shared-cloud mode, local and cloud changes after migration are independent. With `private-config/shared-database.json` configured, localhost sends all API requests to the cloud, so records, accounts and credentials are shared automatically.

For staff without Netlify access, the owner can explicitly approve changing project visibility and enabling **DELIVERY_ACCESS_MODE=app-login** in the production Functions environment. This opt-in allows the application login without a separate Netlify login; every data API still requires a valid application session and its section permissions. Without this setting the existing private-project gate remains mandatory. Changing visibility is a separate owner decision, not part of creating an application account.

Build settings are included in netlify.toml:

- Node: **24**
- Build command: `node scripts/build-netlify.mjs`
- Publish directory: `dist`
- Server entry: `netlify/server/index.mjs`
- Database migration: `netlify/database/migrations/202612080001_native_backend/migration.sql`

The @netlify/database dependency triggers database provisioning and migrations during Netlify's build. Netlify supplies database and Blobs credentials. Never copy credentials into frontend files. Normal Netlify account usage and credit limits apply.

Connect this repository and deploy the branch containing the native backend, or run `node scripts/package-netlify.mjs` and upload the **whole NETLIFY-UPLOAD source folder while signed in** using Netlify's source-upload flow. A static-only deploy of dist cannot run an API. An authenticated CLI deployment can use `netlify deploy --build --prod`. Anonymous drag-and-drop hosting of prebuilt files is insufficient.

The native build has no API-to-HTML redirect or static JSON fallback intercepting the server. Missing API routes return JSON. The client handles HTML errors without showing a JSON parser exception. Large files use 3 MB chunks; workbook imports and route calculations run as durable jobs.

The client explicitly requests JSON and retries safe GET requests up to three times for temporary HTTP 429, 502, 503 and 504 responses, including Netlify's HTML error pages. It respects short Retry-After delays and otherwise backs off between attempts. Writes are never automatically replayed. Maintenance and notification polling pause while an application request is pending; saved-trip loading cancels obsolete reads and prevents overlapping refreshes. Persistent failures show the HTTP status and Netlify request reference for diagnosis.

## Move existing PC records

The GitHub repository contains **no private database, attachments, login secrets or API keys**. Existing records need a one-time migration:

1. On the source PC, run `.venv/Scripts/python.exe scripts/export-netlify.py`. It takes a consistent snapshot without changing the original. Private ZIP parts are saved under data/netlify-migration/<timestamp>.
2. Sign in to the cloud website, open **Cloud settings**, and select **all** numbered ZIP parts. Keep the page open. If interrupted, select the same parts again; checksums make retries safe.
3. Import is allowed only into an empty business database. Records become available in one transaction after all files have been verified. Existing cloud work cannot be overwritten.
4. Check delivery totals, units, contacts, issues, attachments and trip charges before switching staff. Use shared-cloud mode on the PC after cutover to keep both websites on the Netlify database. Standalone SQLite mode remains a separate database.

Never put migration ZIP files in GitHub or dist. Migration retains IDs, revisions, assignments, Dispatch mappings, delivery activity, saved trips, allocations and trip versions. Expired route quotes can be recalculated.

To keep the data and code together in a private local upload bundle, run `node scripts/package-netlify.mjs --include-data`. This explicitly adds a fresh, consistent complete SQLite snapshot and all migration ZIP parts under **NETLIFY-UPLOAD/PRIVATE-DATA**. Keep that folder and its ZIP private. The publish directory remains **dist** and the build never copies PRIVATE-DATA into it. After deployment, select all numbered ZIP parts from PRIVATE-DATA in **Cloud settings**; including them in the source folder does not import them automatically. Running the packaging command without --include-data creates a code-only bundle.

## Routing key

Use **Cloud settings > Van routing** to store the existing Openrouteservice key privately, or set OPENROUTESERVICE_API_KEY in the server environment. The settings API never returns the key. Routing retains the 3.25 m height / 4,700 kg loaded weight restrictions. Rates remain editable. Other features work without a routing key.

Save the key once. A green saved status confirms it is configured; the replacement field stays closed until needed. The database value survives page reloads, server restarts and redeploys and takes precedence over an environment fallback. The password input is cleared after saving to avoid displaying the secret; this does not remove the stored key. Imported records and saved journeys do not require re-entering it.

Journey-map backgrounds use OpenStreetMap separately from the routing service. Map images explicitly send only the website origin as their referrer, satisfying the tile provider's identification requirement while keeping private trip paths out of the header. Browser tile caching and visible map attribution remain enabled.

## Backups

An hourly scheduled function checks whether 96 hours have passed since the latest completed backup. A database lock prevents duplicate overlapping backups. Production deploys run the schedule; previews do not. **Cloud settings** lists the storage path, recent backups, a manual backup button and downloads.

Snapshots contain records and immutable attachment references. Referenced photos, videos and invoices remain in the same private Blobs store; they are not embedded in downloaded JSON gzip files. Retain that store with the snapshots. This is a cloud recovery snapshot, not a self-contained offline archive. Do not delete referenced blobs. Backups are retained; monitor storage usage.

## Verify

Run `node --test test_auth.mjs test_permissions.mjs test_routing_settings.mjs test_native.mjs test_netlify.cjs test_trip_links.cjs test_trip_stops.cjs` and the existing Python tests. After deployment, sign in and check /api/status reports netlify-native. Verify imports/replacement, CSV downloads, photos/videos, issue updates, Dispatch and trip save/edit/reversal. Check the scheduled backup function exists and run it from the Functions page.

References: [Server and user context](https://docs.netlify.com/build/server/api/), [database provisioning](https://docs.netlify.com/build/data-and-storage/netlify-database/getting-started/), [Blobs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/), [scheduled functions](https://docs.netlify.com/build/functions/scheduled-functions/).

## Local offline mirror

Deploy this cloud service update once before enabling automatic snapshot refresh and queued synchronisation. If Netlify has paused the site or disabled its database, restore the service first. A recovered local mirror remains usable during that interruption, but its pending changes cannot reach Netlify until both the service and these endpoints are available.

Localhost uses `cloud/offline-local.mjs` as a supervised local application when Netlify is unavailable. Administrator-authenticated `/api/cloud/offline/` endpoints provide snapshots, checked media uploads and transactional synchronisation. Other accounts cannot call these cloud endpoints. The offline API retains normal per-section permissions; each queued change records its author and required section, and current cloud permissions are checked again before acceptance. Accounts and cloud settings are never imported from an offline change package.

The cloud remains authoritative while online. Background snapshots refresh about once a minute; the local banner shows their actual time. Local records are durable, private recovery data, not static website assets. Simultaneous additions receive fresh cloud IDs with rewritten references; overlapping edits require explicit administrator choices. Sync receipts make a retry after a lost response idempotent. If the outcome of a cloud commit is uncertain, new saves pause until confirmation rather than risking duplicated charges. New driving routes require internet access to Openrouteservice even when Netlify itself is down.
