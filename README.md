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

In Record issue or Update issue, open **Contractor, cost and invoice** and enable **Include van travel charges**. Enter the driver and travel date, then calculate the return driving distance using the unit's saved postcode. The route uses the locally configured Heston base, goods vehicle height and loaded weight. Postcodes.io supplies postcode coordinates and openrouteservice supplies the route; an internet connection and the locally saved routing key are required. Postcode routes are estimates, rather than exact address-to-address mileage.

Fuel cost = return miles ÷ UK MPG × 4.54609 × diesel price per litre. The final issue total includes repairs, parts and travel. Diesel pricing is manual: change the price for one trip, or choose **Save diesel rate for future trips** to change the default. Each saved issue retains its own rate, driver, mileage and cost. Prices are never automatically refreshed.

Keep the openrouteservice key in ignored `data/travel-settings.json`, with `base_postcode` and `vehicle` settings (`mpg_uk`, `height_m`, `loaded_weight_kg`). Fuel defaults and saved trips are held in SQLite and included in database backups. The private routing configuration must be retained separately when moving the app to another PC.

Maintenance opens on Planned repairs, followed by Resolved plans and Units. The Issue Schedule beside Planned repairs shows the latest eight resolved issues and the next eight pending issues across all units, independent of the list filters. Due and overdue issues offer **Resolved?**: confirm a resolved date or postpone to a new future date. Dates never automatically resolve an issue. The schedule refreshes every three seconds while forms are closed. Legacy Issue, Who can do it, When and postponded spreadsheet columns are omitted from unit information, unit forms, unit exports and printouts; maintenance issue histories retain their own descriptions, assignees, dates and status.
