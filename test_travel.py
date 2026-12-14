import io
import json
import sqlite3
import tempfile
import unittest
import uuid
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import maintenance
import travel


class TravelTests(unittest.TestCase):
    def test_only_selected_legs_are_charged_and_selection_survives_normalisation(self):
        route=travel.mileage_route(['TW5 9PR','UB2 4BD','TW5 9PR'],[1609.344,1609.344],'.50',[True,False])
        route.update(driver='Alex',trip_date='2026-12-14',total_cost_pence=99999)
        result=travel.normalize_trip(route)
        self.assertEqual(result['total_cost_pence'],50)
        self.assertEqual([leg['charged'] for leg in result['legs']],[True,False])
        self.assertEqual(result['legs'][1]['full_cost_pence'],50)
        for invalid in ([True],[True,'false']):
            with self.assertRaises(ValueError):travel.mileage_route(route['postcodes'],[1,2],'.50',invalid)

    def test_geojson_requests_advertise_the_matching_response_format(self):
        for suffix,expected in (('/geojson','application/geo+json'),('','application/json')):
            with self.subTest(suffix=suffix),patch.object(travel,'urlopen',return_value=io.BytesIO(b'{"ok":true}')) as request:
                self.assertEqual(travel.request_json('https://example.test/route'+suffix,{'coordinates':[]},'private-test-key'),{'ok':True})
                headers=request.call_args.args[0].headers
                self.assertEqual(headers['Accept'],expected)
                self.assertEqual(headers['Content-type'],'application/json')

    def test_mileage_legs_and_editable_rate_saved_with_issue(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "mileage.sqlite3"
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES ('test','{}')")
            self.assertEqual(travel.settings(database)["rate_per_mile"],"0.50")
            self.assertNotIn("openrouteservice_api_key",travel.settings(database))
            codes = ["TW5 9PR","UB2 4BD","UB3 1EZ","TW5 9PR"]
            route = travel.mileage_route(codes,[1609.344,3218.688,4828.032],"0.50")
            self.assertEqual([leg["cost_pence"] for leg in route["legs"]],[50,100,150])
            self.assertEqual((route["total_miles"],route["total_cost_pence"]),(6,300))
            route.update(driver="Alex",trip_date="2026-12-06",total_cost_pence=999999)
            values = dict(description="Multi-stop repair",cost="10",parts=[dict(name="Part",quantity=2,unit_cost="2.50")],
                          travel=route,request_id=str(uuid.uuid4()))
            issue_id = maintenance.save_issue(database,1,None,values)
            record = maintenance.read_units(database)[0]["issues"][0]
            self.assertEqual(record["travel_cost_pence"],300)  # Server recalculates totals, not supplied totals.
            self.assertEqual(record["final_cost_pence"],1800)
            self.assertEqual(record["travel"]["postcodes"],codes)
            self.assertEqual(record["travel"]["driver"],"Alex")
            self.assertTrue(travel.save_rate(database,{"rate_per_mile":"0.75","revision":0}))
            self.assertFalse(travel.save_rate(database,{"rate_per_mile":"0.80","revision":0}))
            self.assertEqual(maintenance.read_units(database)[0]["issues"][0]["travel_cost_pence"],300)
            self.assertEqual(travel.settings(database)["rate_per_mile"],"0.75")
            route["rate_per_mile"]="0.75"
            maintenance.save_issue(database,1,issue_id,dict(values,revision=0))
            record = maintenance.read_units(database)[0]["issues"][0]
            self.assertEqual(record["travel_cost_pence"],450)
            self.assertEqual(record["final_cost_pence"],1950)
            free = travel.mileage_route(codes,[1609.344]*3,"0")
            self.assertEqual(free["total_cost_pence"],0)
            rounding = travel.mileage_route(codes,[1617.39072]*3,"0.50")  # 1.005 miles per leg.
            self.assertEqual([leg["cost_pence"] for leg in rounding["legs"]],[50,50,50])
            for rate in ("NaN","-1","101","Infinity","0.1234",""):
                with self.assertRaises(ValueError):
                    travel.mileage_route(codes,[1,2,3],rate)
            for changes in ({"driver":""},{"postcodes":["TW5 9PR","bad","TW5 9PR"]},
                            {"legs":[]},{"legs":[{"distance_metres":-1}]*3}):
                with self.assertRaises(ValueError):
                    travel.normalize_trip(dict(route,**changes))

    def test_multi_stop_api_segments_order_and_duplicate_stops(self):
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder)/"settings.json"
            config.write_text(json.dumps(dict(openrouteservice_api_key="test-key",
                vehicle=dict(height_m=3.25,loaded_weight_kg=4700))))
            codes = ["TW59PR","TW5 9PR","UB24BD","TW59PR"]
            result = {"routes":[{"segments":[{"distance":1609.344},{"distance":3218.688}]}]}
            with patch.object(travel,"CONFIG",config), patch.object(travel,"coordinates",side_effect=[[0,1],[0,1],[2,3],[0,1]]), \
                 patch.object(travel,"request_json",return_value=result) as request:
                route = travel.estimate_route(codes,"0.75")
            self.assertEqual([leg["miles"] for leg in route["legs"]],[0,1,2])
            self.assertEqual([leg["cost_pence"] for leg in route["legs"]],[0,75,150])
            self.assertEqual(route["total_cost_pence"],225)
            self.assertEqual(route["postcodes"],["TW5 9PR","TW5 9PR","UB2 4BD","TW5 9PR"])
            payload = request.call_args.args[1]
            self.assertEqual(payload["coordinates"],[[0,1],[2,3],[0,1]])
            self.assertTrue(payload["instructions"])  # Required by ORS to include per-leg segments.
            self.assertEqual(payload["options"]["profile_params"]["restrictions"],{"height":3.25,"weight":4.7})
            with patch.object(travel,"CONFIG",config), patch.object(travel,"coordinates",side_effect=[[0,1],[2,3],[4,5]]), \
                 patch.object(travel,"request_json",return_value=result) as request:
                open_route = travel.estimate_route(["TW59PR","UB24BD","UB31EZ"])
                self.assertEqual(request.call_args.args[1]["coordinates"],[[0,1],[2,3],[4,5]])
                self.assertEqual(open_route["postcodes"][-1],"UB3 1EZ")  # Final stop need not be the starting point.
                self.assertEqual(len(open_route["legs"]),2)
            with patch.object(travel,"CONFIG",config), patch.object(travel,"coordinates",return_value=[0,1]), \
                 patch.object(travel,"request_json") as request:
                route = travel.estimate_route(["TW59PR"]*3)
                self.assertEqual(route["total_cost_pence"],0)
                request.assert_not_called()
            with patch.object(travel,"CONFIG",config), patch.object(travel,"coordinates",side_effect=[[0,1],[2,3],[0,1]]), \
                 patch.object(travel,"request_json",return_value={"routes":[{"summary":{"distance":100}}]}):
                with self.assertRaises(ValueError):
                    travel.estimate_route(["TW59PR","UB24BD","TW59PR"])
            for codes in ([],["TW59PR","UB24BD"],["TW59PR"]*21):
                with self.assertRaises(ValueError):
                    travel.estimate_route(codes)

    def test_saved_trip_total_and_independent_fuel_default(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "test.sqlite3"
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES ('test','{}')")
            fuel = dict(price_per_litre="1.895", effective_date="2026-12-06", source="Local average", revision=0)
            self.assertTrue(travel.save_fuel(database, fuel))
            self.assertFalse(travel.save_fuel(database, fuel))  # Stale editors cannot overwrite a rate.
            trip = dict(driver="Alex", trip_date="2026-12-06", from_postcode="TW59PR", to_postcode="UB24BD",
                        return_miles=100, mpg_uk=25, price_per_litre="1.895",
                        price_date="2026-12-06", price_source="Local average", fuel_cost_pence=1)
            values = dict(description="Test repair", cost="10.00", travel=trip,
                          parts=[dict(name="Hinge", quantity=2, unit_cost="2.50")], request_id=str(uuid.uuid4()))
            issue_id = maintenance.save_issue(database, 1, None, values)
            record = maintenance.read_units(database)[0]["issues"][0]
            self.assertEqual(record["travel_cost_pence"], 3446)  # 100/25 * 4.54609 * 1.895
            self.assertEqual(record["final_cost_pence"], 4946)
            self.assertEqual(record["travel"]["from_postcode"], "TW5 9PR")
            self.assertEqual(record["travel"]["driver"], "Alex")
            self.assertEqual(record["travel"]["price_source"], "Local average")
            self.assertTrue(travel.save_fuel(database, dict(fuel, price_per_litre="2.000", revision=1)))
            record = maintenance.read_units(database)[0]["issues"][0]
            self.assertEqual(record["travel"]["price_per_litre"], "1.895")
            self.assertEqual(record["final_cost_pence"], 4946)
            maintenance.save_issue(database, 1, issue_id, dict(values, revision=0, travel=None))
            self.assertEqual(maintenance.read_units(database)[0]["issues"][0]["final_cost_pence"], 1500)
            for changes in ({"driver":""}, {"return_miles":-1}, {"mpg_uk":0},
                            {"price_per_litre":"NaN"}, {"price_per_litre":"1.2345"},
                            {"trip_date":"2026-02-30"}, {"price_date":"2026-02-30"}, {"to_postcode":"bad"}):
                with self.assertRaises(ValueError):
                    travel.normalize_trip(dict(trip, **changes))

    def test_hgv_round_trip_and_vehicle_restrictions(self):
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder) / "settings.json"
            config.write_text(json.dumps(dict(base_postcode="TW5 9PR", openrouteservice_api_key="test-key",
                vehicle=dict(mpg_uk=25, height_m=3.25, loaded_weight_kg=4700))))
            with patch.object(travel, "CONFIG", config), patch.object(travel, "coordinates", side_effect=[[0,1],[2,3],[0,1]]), \
                 patch.object(travel, "request_json", return_value={"routes":[{"summary":{"distance":16093.44}}]}) as request:
                result = travel.estimate("UB24BD")
            self.assertEqual(result["return_miles"], 10)
            self.assertEqual(result["mpg_uk"], 25)
            url, payload, key = request.call_args.args
            self.assertEqual(payload["coordinates"], [[0,1],[2,3],[0,1]])
            self.assertEqual(payload["options"]["profile_params"]["restrictions"], {"height":3.25,"weight":4.7})
            self.assertIn("/driving-hgv", url)
            self.assertEqual(key, "test-key")

    def test_fuel_and_estimate_http_endpoints(self):
        import threading
        from http.server import ThreadingHTTPServer
        from urllib.request import build_opener, ProxyHandler, Request
        from urllib.error import HTTPError
        from server import Handler
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "api.sqlite3"
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
            with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
                server.database = database
                worker = threading.Thread(target=server.serve_forever)
                worker.start()
                opener = build_opener(ProxyHandler({}))
                base = f"http://127.0.0.1:{server.server_port}"
                def post(path, values):
                    with opener.open(Request(base+path, data=json.dumps(values).encode(),
                                             headers={"Content-Type":"application/json"})) as response:
                        return json.load(response)
                try:
                    values = dict(price_per_litre="1.895", revision=0, effective_date="2026-12-06")
                    result = post("/api/maintenance/travel/fuel", values)
                    self.assertEqual(result["fuel_settings"]["price_per_litre"], "1.895")
                    with self.assertRaises(HTTPError) as error:
                        post("/api/maintenance/travel/fuel", values)
                    self.assertEqual(error.exception.code, 409)
                    error.exception.close()
                    with patch.object(travel, "estimate", return_value={"return_miles":10}) as estimate:
                        result = post("/api/maintenance/travel/estimate", {"postcode":"UB2 4BD"})
                    self.assertEqual(result["travel"]["return_miles"], 10)
                    estimate.assert_called_once_with("UB2 4BD")
                    rate = post("/api/maintenance/travel/rate",{"rate_per_mile":"0.65","revision":0})
                    self.assertEqual(rate["travel_settings"]["rate_per_mile"],"0.65")
                    with patch.object(travel,"estimate_route",return_value={"legs":[],"total_cost_pence":200}) as estimate:
                        points=["TW59PR","UB24BD","TW59PR"]
                        result=post("/api/maintenance/travel/estimate",{"postcodes":points,"rate_per_mile":"0.65"})
                        self.assertEqual(result["travel"]["total_cost_pence"],200)
                        estimate.assert_called_once_with(points,"0.65")
                finally:
                    server.shutdown()
                    worker.join()


if __name__ == "__main__":
    unittest.main()
