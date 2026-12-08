# Run the complete application on Netlify

The cloud version runs JavaScript on **Netlify Server**, stores shared records in **Netlify Database (Postgres)** and saves photos, videos, invoices and backups in **Netlify Blobs**. It does not need a running PC, a Python host, DELIVERY_API_URL, DELIVERY_API_TOKEN or the old gateway login variables. The original Python/SQLite application remains available locally.

## Deploy the source

Use a Netlify project with Netlify Server available and a credit-based plan supporting Netlify Database. Keep the project **private**, or use **Netlify team-login protection**. The API requires authenticated Netlify user context and fails closed if the project is made public. Access is shared by people allowed to view that private project; this application does not add separate staff permission roles.

Build settings are included in netlify.toml:

- Node: **24**
- Build command: `node scripts/build-netlify.mjs`
- Publish directory: `dist`
- Server entry: `netlify/server/index.mjs`
- Database migration: `netlify/database/migrations/202612080001_native_backend/migration.sql`

The @netlify/database dependency triggers database provisioning and migrations during Netlify's build. Netlify supplies database and Blobs credentials. Never copy credentials into frontend files. Normal Netlify account usage and credit limits apply.

Connect this repository and deploy the branch containing the native backend, or run `node scripts/package-netlify.mjs` and upload the **whole NETLIFY-UPLOAD source folder while signed in** using Netlify's source-upload flow. A static-only deploy of dist cannot run an API. An authenticated CLI deployment can use `netlify deploy --build --prod`. Anonymous drag-and-drop hosting of prebuilt files is insufficient.

The native build has no API-to-HTML redirect or static JSON fallback intercepting the server. Missing API routes return JSON. The client handles HTML errors without showing a JSON parser exception. Large files use 3 MB chunks; workbook imports and route calculations run as durable jobs.

## Move existing PC records

The public code package contains **no private database, attachments or API keys**. Existing records need a separate one-time migration:

1. On the source PC, run `.venv/Scripts/python.exe scripts/export-netlify.py`. It takes a consistent snapshot without changing the original. Private ZIP parts are saved under data/netlify-migration/<timestamp>.
2. Sign in to the cloud website, open **Cloud settings**, and select **all** numbered ZIP parts. Keep the page open. If interrupted, select the same parts again; checksums make retries safe.
3. Import is allowed only into an empty business database. Records become available in one transaction after all files have been verified. Existing cloud work cannot be overwritten.
4. Check delivery totals, units, contacts, issues, attachments and trip charges before switching staff. Avoid concurrent PC/cloud edits during the switch; these become separate databases after migration.

Never put migration ZIP files in GitHub, dist or NETLIFY-UPLOAD. Migration retains IDs, revisions, assignments, Dispatch mappings, delivery activity, saved trips, allocations and trip versions. Expired route quotes can be recalculated.

## Routing key

Use **Cloud settings > Van routing** to store the existing Openrouteservice key privately, or set OPENROUTESERVICE_API_KEY in the server environment. The settings API never returns the key. Routing retains the 3.25 m height / 4,700 kg loaded weight restrictions. Rates remain editable. Other features work without a routing key.

## Backups

An hourly scheduled function checks whether 96 hours have passed since the latest completed backup. A database lock prevents duplicate overlapping backups. Production deploys run the schedule; previews do not. **Cloud settings** lists the storage path, recent backups, a manual backup button and downloads.

Snapshots contain records and immutable attachment references. Referenced photos, videos and invoices remain in the same private Blobs store; they are not embedded in downloaded JSON gzip files. Retain that store with the snapshots. This is a cloud recovery snapshot, not a self-contained offline archive. Do not delete referenced blobs. Backups are retained; monitor storage usage.

## Verify

Run `node --test test_native.mjs test_netlify.cjs test_trip_links.cjs test_trip_stops.cjs` and the existing Python tests. After deployment, sign in and check /api/status reports netlify-native. Verify imports/replacement, CSV downloads, photos/videos, issue updates, Dispatch and trip save/edit/reversal. Check the scheduled backup function exists and run it from the Functions page.

References: [Server and user context](https://docs.netlify.com/build/server/api/), [database provisioning](https://docs.netlify.com/build/data-and-storage/netlify-database/getting-started/), [Blobs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/), [scheduled functions](https://docs.netlify.com/build/functions/scheduled-functions/).
