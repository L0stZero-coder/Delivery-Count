# Delivery Count

A shared delivery log for a local network. Import an Excel workbook, enter the arrival date and the total boxes, then search delivery history by any combination of product name, model and colour. History combines matching product names, models and colours within each delivery, listing distinct box numbers and barcodes with the summed quantity. The bottom row shows the quantity across the matching lines.

Tick the rows you want and choose Download CSV. With nothing selected, the CSV includes all deliveries, even if the table is filtered. Selection stays active while you search.

Delivery history has **Delivery records** and **Stock template** tabs. The template groups product names and models, then lists each colour, combined quantity and boxes containing that product. Both tabs use the same filters and selections; matching names, models and colours combine without case differences creating new groups. Template CSV exports use Product Name, Product Model, Colour, QTY and Boxes Containing Product. Product box counts can share cartons across products and retain incomplete-data indicators. Prices remain excluded. Open `/#stock-template` for the template view after signing in.

## Run on the host PC

For Netlify hosting, use [the deployment guide](NETLIFY.md). The complete cloud application runs on Netlify Server, Netlify Database and Netlify Blobs. No separate Python backend or gateway token is needed. Private PC records move through a separate, verified migration; they are never included in the public website package.

Requires Python 3.10 or newer and Node.js 24 for the shared-cloud/offline service. Install the JavaScript dependencies with `npm ci` once. From the repository folder in PowerShell:

```powershell
python -m pip install -r requirements.txt
python server.py
```

Open http://localhost:8765 on the host PC. On another device on the same Wi-Fi, open http://HOST-IP:8765 using the host PC's Wi-Fi IPv4 address from `ipconfig`. Keep the host PC and server running. If Windows Firewall prompts, allow Python on the private network. In shared mode, sign in with your Netlify application account. Keep the PC on a trusted local network.

## One database for localhost and Netlify

The host PC is configured to use **Netlify as the authoritative database**. `private-config/shared-database.json` contains the application origin:

```json
{"api_origin":"https://unitlink-operations.netlify.app"}
```

`python server.py` detects this file and forwards API requests to that application while online. Localhost serves the interface locally; deliveries, maintenance, issues, attachments, trips, routing settings, backups, accounts and permissions come from Netlify. Changes through either website use the same records. No cloud database connection string, service account or saved administrator password is required on the PC. Each person signs in with their own cloud account. Localhost keeps a private offline mirror and automatically uses it if Netlify is unavailable. Operational changes are durably saved locally and synchronised back when the cloud returns.

The existing **Delivery Count** Windows scheduled task still starts this service when the PC is on. The original SQLite file is retained for recovery, with a consistent snapshot under `data/shared-cloud-cutover/`. The one-time transfer utility `scripts/move-local-planned-issues.py` copies missing pending issues through the normal application APIs, using request IDs to avoid duplicates and retaining existing cloud records.

### Offline operation

Deploy the updated cloud service once before automatic snapshot refresh and queued synchronisation can work. A paused Netlify project must first have its service restored. Localhost can continue using an already recovered mirror while that deployment is pending; it preserves queued work without replacing it with the older standalone SQLite file.

The local interface shows its connection status and last cloud-copy time. The private mirror is `data/offline/mirror.json`, with original media under `data/offline/files`. Password hashes, account permissions and the routing key are cached privately with the records; keep this directory out of GitHub and public hosting. An authenticated background pull refreshes the mirror approximately every minute and after online changes. The PC's existing private administrator configuration authorises these transfers; no plaintext password is stored.

During a Netlify outage, sign in using the last synchronised accounts and continue delivery, maintenance, Dispatch and trip work. Changes survive a service or PC restart. Account/password administration and cloud settings require Netlify. New road distances still require the separate routing and postcode services; stored journeys, quantities, cost calculations and £10/hour charges remain available locally. If the entire internet connection is lost, an uncached new road route cannot be invented.

When Netlify returns, queued records and media sync as a transaction. New record IDs are remapped safely, including trip allocations, so simultaneous cloud additions cannot be overwritten. If both sites changed the same record, an administrator can review both versions in the local status bar before choosing which to keep. Revoked cloud permissions are checked again before sync. A private recovery download retains pending data. After a sync, refresh an older open page before further saves; stale page IDs are rejected to prevent editing a different record after IDs are remapped.

An interrupted sync whose cloud commit is uncertain is held for confirmation before accepting further saves. The same durable sync ID is retried, preventing duplicated deliveries or trip charges. Existing offline work remains readable and preserved. The Node.js offline service is supervised by the normal Python process and stops with it; the existing Windows task still starts the application automatically.

If the Windows task cannot find Node on its PATH, set `DELIVERY_NODE_EXE` to the installed executable or place a trusted Node.js 24 runtime at `data/runtime/node.exe`. This PC has that private runtime copy configured.

For a deliberate standalone installation, run `python scripts/setup-auth.py --username admin` and start `python server.py --local-database`. This uses a separate SQLite database and separate accounts; those changes are not shared. Do not use this option for ordinary operation after cutover.

## Team account access

Open **Admin settings** as the administrator to add accounts, set passwords and give each person **No access**, **View only** or **View & edit** for Delivery tracker, Unit maintenance, Dispatch Tasks and Edit deliveries. Cloud settings and Admin settings remain administrator-only. Presets cover Delivery tracker only, Dispatch team and view-only access to all operational sections. You can reset passwords or disable accounts; access changes invalidate existing sessions immediately. Accounts are stored in the database and included in backups. When shared-cloud mode is enabled, localhost and Netlify use the same account database, including passwords, permissions and disabled status.

The public Netlify installation uses application-login access. A private Netlify project would additionally require its separate Netlify gate to be satisfied; adding an application account does not create a Netlify seat.

## Import format

Place Product Name, Model (or Product Model), QTY and Colour in the first non-empty row of the worksheet named Sheet 1 or Sheet1. Column order and capitalisation can vary. Each item needs a name, model, colour and positive whole-number quantity. The app accepts .xlsx, .xls, .xl and .ods workbooks up to 50 MB and 50,000 rows.

A .xl file must contain an Excel workbook in either .xlsx or .xls format.

Matching product name, model and colour combinations are grouped across capitalisation and spacing variants. Barcode and Box Number are stored with each delivery line. Vertically merged box numbers apply to every row in the merge. Product images and price columns are excluded. History shows the quantity next to each box number. Repeated lines are added together when their product, box number, barcode and other imported fields match. Each saved upload records a separate delivery, including when two deliveries share an arrival date. The box count belongs to the delivery as a whole.

In shared mode, current data and attachments are held in Netlify Database and Blobs. Manage cloud backups through Cloud settings from either website. The host's ignored `data` directory retains the earlier SQLite database and recovery snapshots; it is not the live shared database.

## Maintenance travel charges

In Record issue or Update issue, open **Contractor, cost and invoice** and enable **Include van travel charges**. Enter the driver, travel date, initial postcode, destination stops and final postcode. The first destination defaults to the unit's postcode, and the start and final postcode default to the Heston base. Add or remove stops as needed (up to 18 destination stops). The route follows the order entered; set the final postcode to the initial postcode for a return journey.

After every complete route edit, the app automatically calculates driving miles through openrouteservice, using the saved van height and loaded weight. Postcodes.io supplies postcode coordinates. An internet connection and the saved routing key are required. In shared mode the cloud routing key is used automatically. These are postcode-based driving estimates rather than exact address-to-address mileage.

The initial rate is **£0.50 per mile**. Edit **Charge per mile (GBP)** for the current trip, or use **Save rate as default** for future trips. Changing the rate updates each leg immediately without another routing request. Each leg's mileage is recorded to three decimal places and its charge rounded to the nearest penny; the travel total is the sum of the leg charges. Repair costs, parts and travel are included in the final issue total. Saved trips retain their route, driver, date and rate. Older diesel-based records retain their saved costs until explicitly recalculated. Route breakdowns are available in issue details, CSV exports and printed histories.

Keep the openrouteservice key in ignored `data/travel-settings.json`, with `base_postcode` and `vehicle` settings (`height_m`, `loaded_weight_kg`). Mileage defaults and saved trips are held in SQLite and included in database backups. Retain the private routing configuration separately when moving the app to another PC.

Choice filters use searchable checkbox dropdowns and support multiple selections without Ctrl or Shift. Select any number of Managers, GMs, assignees, priorities, issue statuses or contact roles; delivery history also supports multiple colours, delivery box counts and arrival statuses. Edit deliveries supports multiple box counts. A record can match any selected option within a filter, and must match every active filter. Clear inside a dropdown removes its selections; Clear filters resets all list filters and restores the delivery date range to the default seven days. Search text and date ranges retain their existing controls. Repair queue and unit-directory quick filters can also be combined. Maintenance refresh pauses while a filter dropdown is open.

Maintenance opens on Planned repairs, followed by Resolved plans, Units and M/GM. The Issue Schedule beside Planned repairs shows the latest eight resolved issues and the next eight pending issues across all units, independent of the list filters. Due and overdue issues offer **Resolved?**: confirm a resolved date or postpone to a new future date. Dates never automatically resolve an issue. The schedule refreshes every three seconds while forms are closed. Legacy Issue, Who can do it, When and postponded spreadsheet columns are omitted from unit information, unit forms, unit exports and printouts; maintenance issue histories retain their own descriptions, assignees, dates and status.

In Record issue and Update issue, **Who can do it** uses the **M/GM** list. Search active Managers, General Managers and Maintenance contacts by name or phone, then choose a suggestion or press Enter to add each person as a removable tag. Multiple contacts can be assigned to one issue. Contact IDs keep assignments linked when someone is renamed or combined in M/GM. Removed contacts stay on their existing issues but cannot receive new assignments until restored. Historical assignments that do not match an M/GM contact remain saved on their issues; new assignments must come from M/GM. The Assigned to filter matches any person on an issue. The separate Staff tab and API have been removed; previously saved staff data remains in database backups.

## Dispatch Tasks

**Dispatch Tasks**, beside Unit Maintenance in the main navigation, provides a separate graphite-and-blue workspace for Dispatch. It combines standalone tasks with maintenance issues assigned to **Musawer Stanikzai** or **Dispatch**, including shared assignments. Both names identify the same Dispatch queue; existing M/GM contacts and unit ownership remain intact. Contact renaming and merging retain the link.

Use **Add task** to record work for Dispatch. Leave Unit blank for a standalone task, or search and select a unit to create a maintenance issue assigned to Dispatch. Set instructions, priority, planned date and status. Pending work includes Open and Postponed tasks; Resolved tasks move to Completed and can be reopened. Linked unit issue status/date changes update the original maintenance record, and its details link opens the full issue form with existing evidence and costs.

The navigation badge shows the total pending Dispatch workload across all sources, independently of search and filters. It refreshes every three seconds on the main pages and disappears at zero. The workspace also shows pending, overdue, postponed and resolved totals, plus searchable source and priority filters. Refresh pauses while its task form or a filter dropdown is open. Save retries avoid duplicate tasks and revision checks protect concurrent updates. Dispatch tasks and the contact mapping are stored in SQLite and included in the existing whole-database backups.

## Van trip planning

In **Planned repairs**, use the checkbox beside a unit name to select or clear all of that unit’s open and postponed issues, including any hidden by active filters. Resolved issues are excluded. A partial checkbox indicates that only some pending issues are selected. Unit and individual issue checkboxes stay in sync without opening or closing the unit. You can also expand units and select issues individually. **Plan van trip** then appears beside the other actions. The planner opens in the dedicated **Van trips** section beside Planned repairs. Set the starting and finishing points, driver, travel date, mileage rate (default £0.50/mile), and shortest-distance or fastest-journey preference. Both endpoints have searchable dropdowns covering the full Units list, including units without selected issues. Search by unit number, name, town or postcode; choosing a unit fills its saved postcode automatically. Heston warehouse remains available, and separate warehouses can still be entered by name and postcode.

**Selected route** in Plan a trip includes every point, including the start and finish. Use the up/down buttons to rearrange the whole journey. The top point becomes the start and the bottom point becomes the finish; the endpoint dropdowns, map markers, print layout and CSV follow the same order. Moving a point switches to manual order and automatically recalculates the roads and charge shares without rearranging your chosen stops. **Optimise middle stops** restores automatic stop ordering while retaining the current endpoints. Intermediate warehouses can remain in the journey and be removed with **Remove stop**. The start has no incoming travel charge; selected work there is retained with a zero-cost trip association. Middle points receive the previous-point return charge, and the finishing point receives the final one-way leg. Points without selected issues retain their charges in the trip ledger.

Each selected issue still has a **Remove** button. Removing work keeps the issue in the maintenance records and updates the remaining route and cost shares when the journey setup is complete. A single remaining issue is supported; removing every issue clears the preview and prevents saving an empty trip. Explicit route endpoints remain in place.

The planner groups issues at the same unit into one visit. Each intermediate unit is charged for its directed outward and return road legs from the previous stop. The final leg is charged one way to the finishing stop. If the finishing point is a selected unit, its selected issues receive that final-leg charge. If the finishing unit has no selected issues, or is a separate warehouse, its final-leg charge is retained against that finishing stop in the trip record and CSV. Each unit’s charge is split equally across its selected issues, with spare pennies assigned consistently so every share adds up.

Each newly calculated journey includes an interactive road map above the stop list. Start (S), numbered repair stops and finish (F) follow the optimised visiting order. Click a marker for the unit name and postcode; shared locations show combined labels. Pan, zoom or choose **Show full route** to review the whole journey. **Full screen** expands a planned or saved journey map with its route controls and stop markers; use **Exit full screen** or Escape to return. Browsers without native fullscreen use a full-window map view. The map shows the actual van journey; the return legs used for billing remain in the charge breakdown. Map geometry uses the same van height, loaded weight and route preference, and is retained with the saved trip and database backups. Older saved trips without geometry show a clear notice. A mapping-service failure leaves route calculations and saving available. Background map tiles require internet access. Leaflet 1.9.4 is served locally under its included BSD licence (`vendor/leaflet/LICENSE`); map attribution credits OpenStreetMap and openrouteservice.

**Share journey in Google Maps**, below the map, provides a visible link with **Copy link** and **Open in Google Maps**. It preserves the recorded start, stop order and finish. Longer trips are split into consecutive parts with at most three middle waypoints per link so phone browsers keep every stop; use **Copy all journey links** to share all parts together. Links contain postcodes, not API keys, and can be generated for existing saved trips too. Every saved-trip version has a distinct Google Maps URL, including existing saved trips. Saving an edit changes the URL even if only the driver or date changed; refreshing the same saved version keeps its URL stable. Links are always built from that version’s recorded start, stop order and finish. Copy the new link after saving edits; previously shared links retain their original route. Google Maps may use different roads; the planner’s van height and weight settings are not transferred to Google Maps.

**Print full trip** opens a separate print preview for planned or saved trips. It fits the complete route independently of any map zoom in the planner, waits for background map tiles where available, and includes the full stop list, remaining selected work, driver, date, vehicle and charges. Choose **Print / Save PDF** for landscape A4 output. Long stop lists continue onto additional pages. A map-provider failure or an older trip without map geometry still allows printing the stop list and costs.

Review the visiting order, actual road miles/time, chargeable miles and issue shares before choosing **Save trip & apply charges**. Previewing applies no charges. Saved trip charges are added to issue travel costs and final totals, and shown in issue histories, printouts and issue CSVs. The **Van trips** section opens on Saved trips, with searchable journeys, route details, trip CSV downloads and the reversible charge action. Select **Plan a trip** to return to Planned repairs when you need to choose issues, or use an existing selection to set up the journey. Refresh trips reloads the saved list. Reversing a trip removes its active issue charges while preserving its history. Existing manual travel records are retained.

In **Van trips → Saved trips**, choose a journey and select **Edit trip**. Its saved route, issues, driver, date, rate and preference load into Plan a trip. Driver/date edits retain the recorded mileage and charges without another routing request. Route/rate changes use the existing calculation and review workflow. **Save trip changes** updates the same trip number, replaces only that trip’s previous issue charges and records the previous version in the database. Other trips’ charges stay intact. **Cancel editing** leaves the saved trip unchanged and restores the previous issue selection. Previously linked issues that are now resolved remain editable within that trip without being reopened; new resolved issues cannot be added. Reversed trips retain their history and cannot be edited. Saving detects concurrent trip, issue or unit edits, and retrying either an old save or an edit cannot add charges twice. Version history and retry receipts are included in whole-database backups.

Routes use the configured van height and loaded weight on every directed road connection. Up to 18 units can be planned in one trip. Stop order is solved exactly for up to 12 intermediate units; larger trips use a multistart improvement search. Calculations run in the background with progress updates, shared request pacing, and 30-minute road-matrix caching. Quotes expire after four hours. Saving checks selected issue, unit and endpoint revisions in a single transaction, and repeated saves of the same quote cannot create duplicate charges. Trip records and charges are included in the existing whole-database backups.

## Saved trip stop details and hourly charges

Saved trips show each stop as an operations card with a unit information panel, full address, kiosk type, Manager and GM contacts, selected issues, raised/planned/resolved dates, assigned contacts and phone numbers, instructions and each issue's charge share. Unit and issue information comes from the current maintenance records; the selected work descriptions and journey costs come from the saved trip version. The layout adapts to the available width and is included in **Print full trip**.

New trip calculations include **£10 per hour** for driving time, alongside the mileage rate. Both rates can be edited in Plan a trip. Intermediate stops use their directed outward and return road times; the finishing stop uses the final one-way time. The start has no incoming charge. Each stop shows mileage cost, time cost and their subtotal. Time is charged from unrounded routing seconds and rounded to the nearest penny per stop, then the combined subtotal is split equally across selected issues using the existing penny allocation rule. The finishing-stop ledger, issue totals, reversal, trip edits, backups and trip CSV all include both components. Driving time excludes repair time at the unit.

Older saved trips retain their recorded mileage-only charges. Return times that were not stored show **Not recorded**. To add hourly charges to an older trip, choose **Edit trip**, set Charge per hour to £10, recalculate and review the result before saving. Opening a saved trip or printing it never changes its costs.

## Managers, General Managers and unit images

Unit CSV exports include **Manager number** immediately after **Manager**, and **General Manager number** immediately after **GM**, using the current contact phone numbers. These extra columns apply only to the unit CSV export.

The **M/GM** tab beside Units holds Manager, General Manager and Maintenance contacts with phone numbers. Managers and General Managers can be assigned to units; Maintenance contacts are assigned to issues through Who can do it. Existing names are populated once from the current units; use Edit to add their phone numbers. Add contacts and choose their role. For Managers and General Managers, tick the units they cover. Contacts can also be assigned using searchable Manager and General Manager dropdowns in Add Unit and Edit unit information. Search by name or phone number, then choose a match; arrow keys and Enter also work. Renaming a contact updates its assigned units. If an edited name matches an existing contact for the same role, the entries are combined, their unit assignments retained, and the updated phone number used across those units. The previous entry remains under Show removed. Unit edits and assignment changes detect concurrent edits before overwriting them.

Remove unassigns a contact from its units and hides it from the active directory. Use **Show removed** and **Restore** to bring it back; then assign its units again. Issue histories are retained. A person may have separate Manager and General Manager entries.

Units displays Postcode immediately after Town / City, plus a General Manager column. Expand View details and Unit information to upload or replace the unit image (JPG, PNG, GIF or WebP, up to 10 MB). Images appear in the unit profile and open full size when selected. Contact records and unit images stay in the local SQLite database and are included in database backups.
