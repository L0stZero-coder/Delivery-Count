# Delivery Count

A shared delivery log for a local network. Import an Excel workbook, enter the arrival date and the total boxes, then search delivery history by any combination of product name, model and colour. History combines matching product names, models and colours within each delivery, listing distinct box numbers and barcodes with the summed quantity. The bottom row shows the quantity across the matching lines.

Tick the rows you want and choose Download CSV. With nothing selected, the CSV includes all deliveries, even if the table is filtered. Selection stays active while you search.

## Run on the host PC

Requires Python 3.10 or newer. From the repository folder in PowerShell:

```powershell
python -m pip install -r requirements.txt
python server.py
```

Open http://localhost:8765 on the host PC. On another device on the same Wi-Fi, open http://HOST-IP:8765 using the host PC's Wi-Fi IPv4 address from `ipconfig`. Keep the host PC and server running. If Windows Firewall prompts, allow Python on the private network. This app has no sign-in. Keep it on a trusted local network.

## Import format

Place Product Name, Model (or Product Model), QTY and Colour in the first non-empty row of the worksheet named Sheet 1 or Sheet1. Column order and capitalisation can vary. Each item needs a name, model, colour and positive whole-number quantity. The app accepts .xlsx, .xls, .xl and .ods workbooks up to 50 MB and 50,000 rows.

A .xl file must contain an Excel workbook in either .xlsx or .xls format.

Matching product name, model and colour combinations are grouped across capitalisation and spacing variants. Barcode and Box Number are stored with each delivery line. Vertically merged box numbers apply to every row in the merge. Product images and price columns are excluded. History shows the quantity next to each box number. Repeated lines are added together when their product, box number, barcode and other imported fields match. Each saved upload records a separate delivery, including when two deliveries share an arrival date. The box count belongs to the delivery as a whole.

Data is shared across devices and stored in the host's ignored `data` directory. To back it up, stop the server and copy that directory.

## Maintenance travel charges

In Record issue or Update issue, open **Contractor, cost and invoice** and enable **Include van travel charges**. Enter the driver, travel date, initial postcode, destination stops and final postcode. The first destination defaults to the unit's postcode, and the start and final postcode default to the Heston base. Add or remove stops as needed (up to 18 destination stops). The route follows the order entered; set the final postcode to the initial postcode for a return journey.

After every complete route edit, the app automatically calculates driving miles through openrouteservice, using the saved van height and loaded weight. Postcodes.io supplies postcode coordinates. An internet connection and the locally saved routing key are required. These are postcode-based driving estimates rather than exact address-to-address mileage.

The initial rate is **£0.50 per mile**. Edit **Charge per mile (GBP)** for the current trip, or use **Save rate as default** for future trips. Changing the rate updates each leg immediately without another routing request. Each leg's mileage is recorded to three decimal places and its charge rounded to the nearest penny; the travel total is the sum of the leg charges. Repair costs, parts and travel are included in the final issue total. Saved trips retain their route, driver, date and rate. Older diesel-based records retain their saved costs until explicitly recalculated. Route breakdowns are available in issue details, CSV exports and printed histories.

Keep the openrouteservice key in ignored `data/travel-settings.json`, with `base_postcode` and `vehicle` settings (`height_m`, `loaded_weight_kg`). Mileage defaults and saved trips are held in SQLite and included in database backups. Retain the private routing configuration separately when moving the app to another PC.

Choice filters use searchable checkbox dropdowns and support multiple selections without Ctrl or Shift. Select any number of Managers, GMs, assignees, priorities, issue statuses or contact roles; delivery history also supports multiple colours, delivery box counts and arrival statuses. Edit deliveries supports multiple box counts. A record can match any selected option within a filter, and must match every active filter. Clear inside a dropdown removes its selections; Clear filters resets all list filters and restores the delivery date range to the default seven days. Search text and date ranges retain their existing controls. Repair queue and unit-directory quick filters can also be combined. Maintenance refresh pauses while a filter dropdown is open.

Maintenance opens on Planned repairs, followed by Resolved plans, Units and M/GM. The Issue Schedule beside Planned repairs shows the latest eight resolved issues and the next eight pending issues across all units, independent of the list filters. Due and overdue issues offer **Resolved?**: confirm a resolved date or postpone to a new future date. Dates never automatically resolve an issue. The schedule refreshes every three seconds while forms are closed. Legacy Issue, Who can do it, When and postponded spreadsheet columns are omitted from unit information, unit forms, unit exports and printouts; maintenance issue histories retain their own descriptions, assignees, dates and status.

In Record issue and Update issue, **Who can do it** uses the **M/GM** list. Search active Managers, General Managers and Maintenance contacts by name or phone, then choose a suggestion or press Enter to add each person as a removable tag. Multiple contacts can be assigned to one issue. Contact IDs keep assignments linked when someone is renamed or combined in M/GM. Removed contacts stay on their existing issues but cannot receive new assignments until restored. Historical assignments that do not match an M/GM contact remain saved on their issues; new assignments must come from M/GM. The Assigned to filter matches any person on an issue. The separate Staff tab and API have been removed; previously saved staff data remains in database backups.

## Van trip planning

In **Planned repairs**, expand units and select one or more open or postponed issues. **Plan van trip** then appears beside the other actions. The planner opens in the dedicated **Van trips** section beside Planned repairs. Set the starting and finishing points, driver, travel date, mileage rate (default £0.50/mile), and shortest-distance or fastest-journey preference. Both endpoints have searchable dropdowns covering the full Units list, including units without selected issues. Search by unit number, name, town or postcode; choosing a unit fills its saved postcode automatically. Heston warehouse remains available, and separate warehouses can still be entered by name and postcode.

**Selected route** in Plan a trip includes every point, including the start and finish. Use the up/down buttons to rearrange the whole journey. The top point becomes the start and the bottom point becomes the finish; the endpoint dropdowns, map markers, print layout and CSV follow the same order. Moving a point switches to manual order and automatically recalculates the roads and charge shares without rearranging your chosen stops. **Optimise middle stops** restores automatic stop ordering while retaining the current endpoints. Intermediate warehouses can remain in the journey and be removed with **Remove stop**. The start has no incoming travel charge; selected work there is retained with a zero-cost trip association. Middle points receive the previous-point return charge, and the finishing point receives the final one-way leg. Points without selected issues retain their charges in the trip ledger.

Each selected issue still has a **Remove** button. Removing work keeps the issue in the maintenance records and updates the remaining route and cost shares when the journey setup is complete. A single remaining issue is supported; removing every issue clears the preview and prevents saving an empty trip. Explicit route endpoints remain in place.

The planner groups issues at the same unit into one visit. Each intermediate unit is charged for its directed outward and return road legs from the previous stop. The final leg is charged one way to the finishing stop. If the finishing point is a selected unit, its selected issues receive that final-leg charge. If the finishing unit has no selected issues, or is a separate warehouse, its final-leg charge is retained against that finishing stop in the trip record and CSV. Each unit’s charge is split equally across its selected issues, with spare pennies assigned consistently so every share adds up.

Each newly calculated journey includes an interactive road map above the stop list. Start (S), numbered repair stops and finish (F) follow the optimised visiting order. Click a marker for the unit name and postcode; shared locations show combined labels. Pan, zoom or choose **Show full route** to review the whole journey. **Full screen** expands a planned or saved journey map with its route controls and stop markers; use **Exit full screen** or Escape to return. Browsers without native fullscreen use a full-window map view. The map shows the actual van journey; the return legs used for billing remain in the charge breakdown. Map geometry uses the same van height, loaded weight and route preference, and is retained with the saved trip and database backups. Older saved trips without geometry show a clear notice. A mapping-service failure leaves route calculations and saving available. Background map tiles require internet access. Leaflet 1.9.4 is served locally under its included BSD licence (`vendor/leaflet/LICENSE`); map attribution credits OpenStreetMap and openrouteservice.

**Share journey in Google Maps**, below the map, provides a visible link with **Copy link** and **Open in Google Maps**. It preserves the recorded start, stop order and finish. Longer trips are split into consecutive parts with at most three middle waypoints per link so phone browsers keep every stop; use **Copy all journey links** to share all parts together. Links contain postcodes, not API keys, and can be generated for existing saved trips too. Google Maps may use different roads; the planner’s van height and weight settings are not transferred to Google Maps.

**Print full trip** opens a separate print preview for planned or saved trips. It fits the complete route independently of any map zoom in the planner, waits for background map tiles where available, and includes the full stop list, remaining selected work, driver, date, vehicle and charges. Choose **Print / Save PDF** for landscape A4 output. Long stop lists continue onto additional pages. A map-provider failure or an older trip without map geometry still allows printing the stop list and costs.

Review the visiting order, actual road miles/time, chargeable miles and issue shares before choosing **Save trip & apply charges**. Previewing applies no charges. Saved trip charges are added to issue travel costs and final totals, and shown in issue histories, printouts and issue CSVs. The **Van trips** section opens on Saved trips, with searchable journeys, route details, trip CSV downloads and the reversible charge action. Select **Plan a trip** to return to Planned repairs when you need to choose issues, or use an existing selection to set up the journey. Refresh trips reloads the saved list. Reversing a trip removes its active issue charges while preserving its history. Existing manual travel records are retained.

Routes use the configured van height and loaded weight on every directed road connection. Up to 18 units can be planned in one trip. Stop order is solved exactly for up to 12 intermediate units; larger trips use a multistart improvement search. Calculations run in the background with progress updates, shared request pacing, and 30-minute road-matrix caching. Quotes expire after four hours. Saving checks selected issue, unit and endpoint revisions in a single transaction, and repeated saves of the same quote cannot create duplicate charges. Trip records and charges are included in the existing whole-database backups.

## Managers, General Managers and unit images

Unit CSV exports include **Manager number** immediately after **Manager**, and **General Manager number** immediately after **GM**, using the current contact phone numbers. These extra columns apply only to the unit CSV export.

The **M/GM** tab beside Units holds Manager, General Manager and Maintenance contacts with phone numbers. Managers and General Managers can be assigned to units; Maintenance contacts are assigned to issues through Who can do it. Existing names are populated once from the current units; use Edit to add their phone numbers. Add contacts and choose their role. For Managers and General Managers, tick the units they cover. Contacts can also be assigned using searchable Manager and General Manager dropdowns in Add Unit and Edit unit information. Search by name or phone number, then choose a match; arrow keys and Enter also work. Renaming a contact updates its assigned units. If an edited name matches an existing contact for the same role, the entries are combined, their unit assignments retained, and the updated phone number used across those units. The previous entry remains under Show removed. Unit edits and assignment changes detect concurrent edits before overwriting them.

Remove unassigns a contact from its units and hides it from the active directory. Use **Show removed** and **Restore** to bring it back; then assign its units again. Issue histories are retained. A person may have separate Manager and General Manager entries.

Units displays Postcode immediately after Town / City, plus a General Manager column. Expand View details and Unit information to upload or replace the unit image (JPG, PNG, GIF or WebP, up to 10 MB). Images appear in the unit profile and open full size when selected. Contact records and unit images stay in the local SQLite database and are included in database backups.
