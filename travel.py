"""Postcode van routes, editable mileage rates and legacy fuel charges."""
import json
import os
import re
import sqlite3
import ssl
from contextlib import closing
from datetime import date
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
import truststore
from deployment import DATA

CONFIG = Path(os.environ.get('DELIVERY_TRAVEL_CONFIG',str(DATA/'travel-settings.json')))


def load_config():
    try:
        config = json.loads(CONFIG.read_text(encoding='utf-8'))
    except (OSError,ValueError):
        config = {}
    if not isinstance(config,dict):
        config = {}
    if os.environ.get('OPENROUTESERVICE_API_KEY'):
        config['openrouteservice_api_key'] = os.environ['OPENROUTESERVICE_API_KEY']
        config.setdefault('base_postcode','TW5 9PR')
        config.setdefault('vehicle',{'height_m':3.25,'loaded_weight_kg':4700})
    return config


def rate_value(value):
    try:
        rate = Decimal(str(value))
        if not rate.is_finite() or not 0 <= rate <= 100 or rate.as_tuple().exponent < -3:
            raise ValueError()
        return rate
    except (ValueError, InvalidOperation):
        raise ValueError("Enter a mileage rate from £0 to £100, with up to three decimal places.") from None


def settings(database):
    with closing(sqlite3.connect(database)) as db:
        db.row_factory = sqlite3.Row
        row = db.execute("SELECT * FROM maintenance_mileage WHERE id=1").fetchone()
    try:
        config = load_config()
    except (OSError, ValueError):
        config = {}
    return {"base_postcode":config.get("base_postcode", "TW5 9PR"),
            **(dict(row) if row else {"rate_per_mile":"0.50", "revision":0})}


def save_rate(database, values):
    rate = str(rate_value(values.get("rate_per_mile", "")))
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT revision FROM maintenance_mileage WHERE id=1").fetchone()
        revision = row[0] if row else 0
        if values.get("revision") != revision:
            return False
        db.execute("""INSERT INTO maintenance_mileage(id,rate_per_mile,revision) VALUES(1,?,?)
            ON CONFLICT(id) DO UPDATE SET rate_per_mile=excluded.rate_per_mile, revision=excluded.revision""", (rate,revision+1))
    return True


def route_postcodes(values):
    if not isinstance(values,list) or not 3 <= len(values) <= 20:
        raise ValueError("Enter a starting postcode, 1–18 destination stops and a final postcode.")
    result = []
    for index,value in enumerate(values):
        try:
            result.append(postcode(value))
        except ValueError:
            label = "Starting postcode" if index == 0 else "Final postcode" if index == len(values)-1 else f"Destination {index}"
            raise ValueError(label + ": enter a complete UK postcode.") from None
    return result


def mileage_route(postcodes, distances, rate, charged_legs=None):
    rate = rate_value(rate)
    if not isinstance(distances,list) or len(distances) != len(postcodes)-1:
        raise ValueError("Calculate all route legs before saving.")
    if charged_legs is not None and (not isinstance(charged_legs,list) or len(charged_legs)!=len(distances) or any(type(value) is not bool for value in charged_legs)):
        raise ValueError('Choose valid route-leg charges.')
    legs = []
    for index,distance in enumerate(distances):
        try:
            metres = Decimal(str(distance))
            if not metres.is_finite() or not 0 <= metres <= 80467200:
                raise ValueError()
        except (ValueError,InvalidOperation):
            raise ValueError("Calculate a valid driving distance for every leg.") from None
        miles = (metres / Decimal("1609.344")).quantize(Decimal("0.001"),rounding=ROUND_HALF_UP)
        cost = int((miles*rate*100).quantize(Decimal("1"),rounding=ROUND_HALF_UP))
        legs.append({"from_postcode":postcodes[index],"to_postcode":postcodes[index+1],
                     "distance_metres":float(metres),"miles":float(miles),"cost_pence":0 if charged_legs is not None and not charged_legs[index] else cost,
                     **({'charged':charged_legs[index],'full_cost_pence':cost} if charged_legs is not None else {})})
    return {"billing_method":"mileage", "version":2,"postcodes":postcodes,"legs":legs,
            "rate_per_mile":str(rate),"total_miles":float(sum(Decimal(str(leg["miles"])) for leg in legs)),
            "total_cost_pence":sum(leg["cost_pence"] for leg in legs)}


def estimate_route(values, rate="0.50"):
    codes = route_postcodes(values)
    rate_value(rate)
    try:
        config = load_config()
        vehicle = config["vehicle"]
        key = config["openrouteservice_api_key"]
        if not key:
            raise ValueError()
    except (OSError,ValueError,KeyError):
        raise ValueError("Configure the van and routing key locally first.") from None
    points = [coordinates(code) for code in codes]
    active = [points[0]]
    segments = []
    for point in points[1:]:
        if point == active[-1]:
            segments.append(None)
        else:
            segments.append(len(active)-1)
            active.append(point)
    distances = []
    if len(active) > 1:
        result = request_json("https://api.heigit.org/openrouteservice/v2/directions/driving-hgv", {
            "coordinates":active, "instructions":True,
            "options":{"vehicle_type":"goods", "profile_params":{"restrictions":{
                "height":vehicle["height_m"],"weight":vehicle["loaded_weight_kg"]/1000}}},
        },key)
        routes = result.get("routes") or []
        details = routes[0].get("segments",[]) if routes else []
        if len(details) != len(active)-1 or any("distance" not in item for item in details):
            raise ValueError("Routing service did not return a distance for every stop. Try again.")
        distances = [item["distance"] for item in details]
    route = mileage_route(codes,[0 if segment is None else distances[segment] for segment in segments],rate)
    route.update(estimated_on=date.today().isoformat(),height_m=vehicle["height_m"],loaded_weight_kg=vehicle["loaded_weight_kg"])
    return route


def trip_cost(trip):
    return trip.get("total_cost_pence",trip.get("fuel_cost_pence",0)) if trip else 0


def price_value(value):
    try:
        price = Decimal(str(value))
        if not price.is_finite() or not Decimal("0") < price <= Decimal("10") or price.as_tuple().exponent < -3:
            raise ValueError()
        return price
    except (ValueError, InvalidOperation):
        raise ValueError("Enter a diesel price in GBP per litre, with up to three decimal places.") from None


def fuel_settings(database):
    with closing(sqlite3.connect(database)) as db:
        db.row_factory = sqlite3.Row
        row = db.execute("SELECT * FROM maintenance_fuel WHERE id=1").fetchone()
        return dict(row) if row else {"price_per_litre":"", "effective_date":"", "source":"", "revision":0}


def save_fuel(database, values):
    price = str(price_value(values.get("price_per_litre", "")))
    effective = str(values.get("effective_date", date.today().isoformat()))
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", effective):
        raise ValueError("Enter a valid fuel rate date.")
    date.fromisoformat(effective)
    source = str(values.get("source", "Manually entered")).strip()
    if len(source) > 1000:
        raise ValueError("Fuel source is too long.")
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT revision FROM maintenance_fuel WHERE id=1").fetchone()
        revision = row[0] if row else 0
        if values.get("revision") != revision:
            return False
        db.execute("""INSERT INTO maintenance_fuel(id,price_per_litre,effective_date,source,revision)
                      VALUES (1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET price_per_litre=excluded.price_per_litre,
                      effective_date=excluded.effective_date, source=excluded.source, revision=excluded.revision""",
                   (price,effective,source,revision+1))
    return True


def request_json(url, payload=None, api_key=None):
    headers = {"User-Agent":"DeliveryCount/1.0", "Accept":"application/geo+json" if url.endswith('/geojson') else "application/json"}
    if api_key:
        headers["Authorization"] = api_key
    if payload is not None:
        headers["Content-Type"] = "application/json"
    request = Request(url, data=json.dumps(payload).encode() if payload is not None else None, headers=headers)
    try:
        with urlopen(request, context=truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT), timeout=25) as response:
            return json.load(response)
    except HTTPError as error:
        code = error.code
        error.close()
        if code == 404:
            raise ValueError("Postcode or route not found. Check the journey postcodes.") from None
        if code in (401,403):
            raise ValueError("Routing provider did not accept the API key.") from None
        if code == 429:
            raise ValueError("Routing limit reached. Try again later.") from None
        raise ValueError("Could not calculate a van route. Check the postcode and try again.") from None
    except (URLError, TimeoutError, OSError):
        raise ValueError("Routing service unavailable. Check the internet connection and try again.") from None


def postcode(value):
    compact = re.sub(r"\s+", "", str(value)).upper()
    if not re.fullmatch(r"(?:[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}|GIR0AA)", compact):
        raise ValueError("Enter a complete UK postcode.")
    return compact[:-3] + " " + compact[-3:]


@lru_cache(maxsize=256)
def coordinates(code):
    result = request_json("https://api.postcodes.io/postcodes/" + quote(code))
    point = result.get("result") or {}
    if point.get("longitude") is None or point.get("latitude") is None:
        raise ValueError("No coordinates found for this postcode.")
    return [point["longitude"],point["latitude"]]


def estimate(destination):
    try:
        config = load_config()
    except (OSError,ValueError):
        raise ValueError("Configure the van and routing key locally first.") from None
    key = config.get("openrouteservice_api_key")
    if not key:
        raise ValueError("Configure the routing key locally first.")
    base = postcode(config["base_postcode"])
    destination = postcode(destination)
    vehicle = config["vehicle"]
    points = [coordinates(base), coordinates(destination), coordinates(base)]
    result = request_json("https://api.heigit.org/openrouteservice/v2/directions/driving-hgv", {
        "coordinates":points, "instructions":False,
        "options":{"vehicle_type":"goods", "profile_params":{"restrictions":{
            "height":vehicle["height_m"], "weight":vehicle["loaded_weight_kg"]/1000}}},
    }, key)
    route = (result.get("routes") or [None])[0]
    if not route or "summary" not in route:
        raise ValueError("Routing provider returned no route.")
    metres = route["summary"]["distance"]
    return {"from_postcode":base, "to_postcode":destination,
            "return_miles":round(metres/1609.344,3), "mpg_uk":vehicle["mpg_uk"],
            "height_m":vehicle["height_m"], "loaded_weight_kg":vehicle["loaded_weight_kg"],
            "estimated_on":date.today().isoformat()}


def normalize_trip(value):
    if value is None:
        return None
    if not isinstance(value,dict):
        raise ValueError("Invalid travel details.")
    if value.get('billing_method')=='saved_route':
        if type(value.get('enabled')) is not bool:raise ValueError('Choose whether to include saved van-trip charges.')
        return {'billing_method':'saved_route','enabled':value['enabled']}
    driver = str(value.get("driver","")).strip()
    if not driver or len(driver)>200:
        raise ValueError("Enter the driver name.")
    trip_date = str(value.get("trip_date",""))
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}",trip_date):
        raise ValueError("Enter a valid travel date.")
    date.fromisoformat(trip_date)
    if value.get("billing_method") == "mileage":
        codes = route_postcodes(value.get("postcodes"))
        legs = value.get("legs")
        if not isinstance(legs,list) or any(not isinstance(leg,dict) for leg in legs):
            raise ValueError("Calculate all route legs before saving.")
        route = mileage_route(codes,[leg.get("distance_metres") for leg in legs],value.get("rate_per_mile"),[leg.get('charged',True) for leg in legs])
        for index,leg in enumerate(legs):
            if leg.get('charge_unit_id') is not None:
                if type(leg['charge_unit_id']) is not int:raise ValueError('Choose a valid charge unit.')
                route['legs'][index]['charge_unit_id']=leg['charge_unit_id']
        route.update(driver=driver,trip_date=trip_date,estimated_on=valid_route_date(value.get("estimated_on")))
        return route
    try:
        miles = Decimal(str(value.get("return_miles","")))
        mpg = Decimal(str(value.get("mpg_uk","")))
        if not miles.is_finite() or not mpg.is_finite() or not 0 <= miles <= 50000 or not 1 <= mpg <= 200:
            raise ValueError()
    except (InvalidOperation, ValueError):
        raise ValueError("Calculate a valid return distance first.") from None
    price = price_value(value.get("price_per_litre",""))
    price_date = str(value.get("price_date") or date.today().isoformat())
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", price_date):
        raise ValueError("Enter a valid diesel rate date.")
    date.fromisoformat(price_date)
    price_source = str(value.get("price_source", "Manually entered")).strip()
    if len(price_source) > 1000:
        raise ValueError("Fuel source is too long.")
    cost = miles / mpg * Decimal("4.54609") * price
    return {"driver":driver,"trip_date":trip_date,"from_postcode":postcode(value.get("from_postcode","")),
            "to_postcode":postcode(value.get("to_postcode","")),"return_miles":float(miles),
            "mpg_uk":float(mpg),"price_per_litre":str(price),
            "price_date":price_date,"price_source":price_source,
            "fuel_cost_pence":int((cost*100).quantize(Decimal("1"),rounding=ROUND_HALF_UP))}


def valid_route_date(value):
    value = str(value or date.today().isoformat())
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise ValueError("Enter a valid route calculation date.")
    date.fromisoformat(value)
    return value
