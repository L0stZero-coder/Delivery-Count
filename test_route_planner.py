import itertools
import json
import sqlite3
import tempfile
import threading
import time
import unittest
import uuid
from contextlib import closing
from datetime import date
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import ProxyHandler,Request,build_opener

import maintenance
import route_planner as planner

BASE,A,B='TW5 9PR','UB2 4BD','UB3 1EZ'


class RoutePlannerTests(unittest.TestCase):
    def setUp(self):
        self.map_patch=patch.object(planner,'route_map',return_value={'geometry':{'type':'LineString','coordinates':[[-.4,51.5],[-.3,51.6]]},'stops':[]})
        self.map_mock=self.map_patch.start()
        self.addCleanup(self.map_patch.stop)
        self.folder=tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.database=Path(self.folder.name)/'routes.sqlite3'
        with closing(sqlite3.connect(self.database)) as db,db:
            maintenance.initialize(db)
            for unit,code in ((172,A),(173,B)):
                details={'Units number':str(unit),'Unit name':'Unit '+str(unit),'Post code':code}
                db.execute('INSERT INTO maintenance_units(id,unit_key,details) VALUES(?,?,?)',(unit,str(unit),json.dumps(details)))
        self.ids=[]
        for unit in (172,172,173):
            self.ids.append(maintenance.save_issue(self.database,unit,None,dict(description='Repair',cost='10',request_id=str(uuid.uuid4()))))
        self.values=dict(issue_ids=self.ids,rate_per_mile='0.50',rate_per_hour='0',start_name='Heston warehouse',start_postcode=BASE,
                         finish_name='Finishing warehouse',finish_postcode=BASE,preference='shortest')

    def matrix(self,codes,preference,progress):
        distances={(BASE,A):10,(A,BASE):11,(A,B):20,(B,A):22,(BASE,B):100,(B,BASE):30}
        matrix=[[{'distance':distances.get((start,end),0)*1609.344,'duration':distances.get((start,end),0)*60} for end in codes] for start in codes]
        return matrix,dict(height_m=3.25,loaded_weight_kg=4700)

    def quote(self,**changes):
        with patch.object(planner,'road_matrix',side_effect=self.matrix):
            return planner.quote(self.database,self.values|changes)

    def save(self,quote,**changes):
        return planner.save(self.database,dict(quote_id=quote['quote_id'],driver='Alex',trip_date=date.today().isoformat(),request_id=str(uuid.uuid4()))|changes)

    def records(self):
        return {issue['id']:issue for unit in maintenance.read_units(self.database) for issue in unit['issues']}

    def test_incoming_legs_and_equal_final_leg_shares(self):
        plan=self.quote()
        self.assertEqual([stop['unit_id'] for stop in plan['stops']],[172,173,None])
        self.assertEqual(plan['actual']['total_miles'],60)
        self.assertEqual([stop['billing']['total_miles'] for stop in plan['stops']],[10,20,30])
        self.assertEqual([stop['billing']['total_cost_pence'] for stop in plan['stops']],[500,1000,1500])
        self.assertEqual([part['cost_pence'] for part in plan['stops'][0]['allocations']],[625,625])
        self.assertEqual(plan['stops'][-1]['unallocated_pence'],0)
        self.assertEqual(plan['total_cost_pence'],3000)
        self.assertEqual(planner.split_pence(100,[8,6,7]),[{'issue_id':6,'cost_pence':34},{'issue_id':7,'cost_pence':33},{'issue_id':8,'cost_pence':33}])
        self.assertEqual(len(self.records()[self.ids[0]]['route_charges']),0)  # Preview never applies charges.

    def test_draft_units_preview_reordered_stops_without_creating_or_charging_issues(self):
        points=self.route_points(None,173,172,None)
        preview=self.quote(draft_unit_ids=[172,173,172],rate_per_hour='10.00',route_points=points,optimise_order=False)
        self.assertTrue(preview['draft'])
        self.assertEqual(len(preview['groups']),2)
        self.assertEqual([stop['unit_id'] for stop in preview['stops']],[173,172,None])
        self.assertEqual(preview['actual']['total_miles'],133)
        self.assertEqual(preview['total_cost_pence'],8867)
        self.assertTrue(all(not stop['allocations'] for stop in preview['stops']))
        with self.assertRaisesRegex(ValueError,'Save the unit issues'):
            self.save(preview)
        self.assertEqual(len(self.records()),3)
        self.assertTrue(all(not issue['route_charges'] for issue in self.records().values()))
        real=self.quote(rate_per_hour='10.00',route_points=points,optimise_order=False)
        self.assertEqual(real['total_cost_pence'],preview['total_cost_pence'])
        self.save(real)
        self.assertEqual(self.records()[self.ids[0]]['route_cost_pence'],917)
        self.assertEqual(self.records()[self.ids[1]]['route_cost_pence'],916)
        for invalid in ([],[True],[99999],list(range(19))):
            with self.subTest(invalid=invalid),self.assertRaises(ValueError):
                self.quote(draft_unit_ids=invalid)

    def test_finish_unit_is_held_last_and_its_leg_is_shared_by_middle_stops(self):
        plan=self.quote(finish_unit_id=173,finish_name='173 · Unit 173',finish_postcode=B)
        self.assertEqual([stop['unit_id'] for stop in plan['stops']],[172,173])
        self.assertEqual(plan['actual']['total_miles'],30)
        self.assertEqual(plan['stops'][-1]['billing']['total_miles'],20)
        self.assertEqual(plan['stops'][-1]['allocations'],[{'issue_id':self.ids[-1],'cost_pence':0}])
        self.assertEqual(plan['total_cost_pence'],1500)

    def test_hourly_travel_uses_actual_leg_times_and_combined_issue_shares(self):
        plan=self.quote(rate_per_hour='10.00')
        self.assertEqual([stop['billing_duration_seconds'] for stop in plan['stops']],[600,1200,1800])
        self.assertEqual([stop['time_cost_pence'] for stop in plan['stops']],[167,333,500])
        self.assertEqual(plan['billable_duration_seconds'],3600)
        self.assertEqual(plan['duration_seconds'],3600)  # Each actual leg is charged once.
        self.assertEqual(plan['total_cost_pence'],4000)
        self.assertEqual(plan['mileage_cost_pence'],3000)
        self.assertEqual(plan['time_cost_pence'],1000)
        self.assertEqual(plan['stops'][0]['allocations'],[{'issue_id':self.ids[0],'cost_pence':834},{'issue_id':self.ids[1],'cost_pence':833}])
        self.assertEqual(plan['finishing_stop_cost_pence'],2000)
        trip=self.save(plan)
        self.assertEqual(self.records()[self.ids[0]]['final_cost_pence'],1834)
        self.assertEqual(self.records()[self.ids[-1]]['route_cost_pence'],2333)
        edited=planner.edit_quote(self.database,trip,0)
        self.assertEqual(edited['rate_per_hour'],'10.00')
        self.assertEqual(edited['total_cost_pence'],4000)
        self.assertTrue(planner.reverse(self.database,trip,0))
        self.assertEqual(self.records()[self.ids[0]]['final_cost_pence'],1000)

    def test_hourly_charge_rounding_validation_and_zero_start(self):
        for invalid in ('-1','NaN','Infinity','1000.01','10.001',None,True):
            with self.subTest(invalid=invalid),self.assertRaises(ValueError):self.quote(rate_per_hour=invalid)
        plan=self.quote(rate_per_hour='10.01',route_points=self.route_points(172,173,None))
        self.assertEqual(plan['start']['time_cost_pence'],0)
        self.assertTrue(all(part['cost_pence']==0 for part in plan['start']['allocations']))
        self.assertEqual(plan['stops'][0]['time_cost_pence'],334)
        self.assertEqual(sum(stop['total_cost_pence'] for stop in plan['stops']),plan['total_cost_pence'])
        for stop in plan['stops']:
            self.assertEqual(sum(part['cost_pence'] for part in stop['allocations'])+stop['unallocated_pence'],stop['total_cost_pence'])

    def test_legacy_trip_metadata_edit_preserves_historical_charges_until_recalculated(self):
        legacy=self.quote()
        for key in ('quote_id','charging_method','finish_shared_between','rate_per_hour','time_cost_pence','mileage_cost_pence','billable_duration_seconds'):
            legacy.pop(key,None)
        for index,stop in enumerate(legacy['stops']):
            previous=stop['from_postcode'];code=stop['postcode']
            stop['billing']=planner.travel.mileage_route([previous,code] if stop['final'] else [previous,code,previous],
                [[10*1609.344,11*1609.344],[20*1609.344,22*1609.344],[30*1609.344]][index],'0.50')
            stop['allocations']=planner.split_pence(stop['billing']['total_cost_pence'],[part['issue_id'] for part in stop['allocations']])
            stop['unallocated_pence']=0 if stop['allocations'] else stop['billing']['total_cost_pence']
            for key in ('charge_basis','incoming_cost_pence','finish_shared_between','finish_share_cost_pence','finish_share_mileage_cost_pence','finish_share_time_cost_pence','time_cost_pence','total_cost_pence','billing_duration_seconds','outbound_duration_seconds','return_duration_seconds'):
                stop.pop(key,None)
        legacy['total_cost_pence']=4650
        trip_id=self.save(planner.store_quote(self.database,legacy))
        edit=planner.edit_quote(self.database,trip_id,0)
        self.assertNotIn('rate_per_hour',edit)
        self.assertNotIn('charging_method',edit)
        self.save(edit,driver='Updated legacy driver')
        self.assertEqual(self.records()[self.ids[0]]['route_cost_pence'],525)
        self.assertEqual(planner.trip(self.database,trip_id)['plan']['total_cost_pence'],4650)
        upgraded=self.quote(edit_trip_id=trip_id,edit_revision=1,rate_per_hour='10')
        self.save(upgraded)
        self.assertEqual(self.records()[self.ids[0]]['route_cost_pence'],834)
        self.assertEqual(planner.trip(self.database,trip_id)['plan']['total_cost_pence'],4000)

    def test_hourly_half_penny_rounds_up_before_issue_splitting(self):
        def short_matrix(codes,preference,progress):
            return [[{'distance':0,'duration':0 if i==j else 3} for j in range(len(codes))] for i in range(len(codes))],{'height_m':3.25,'loaded_weight_kg':4700}
        with patch.object(planner,'road_matrix',side_effect=short_matrix):
            plan=planner.quote(self.database,self.values|{'rate_per_hour':'6','issue_ids':[self.ids[0]]})
        self.assertEqual([stop['time_cost_pence'] for stop in plan['stops']],[1,1])
        self.assertEqual(plan['stops'][-1]['billing_duration_seconds'],3)

    def test_final_leg_is_split_per_stop_before_issues_and_conserves_mixed_cost_pennies(self):
        def tiny_matrix(codes,preference,progress):
            return [[{'distance':16.09344 if a==B and b==BASE else 0,'duration':3 if a==B and b==BASE else 0} for b in codes] for a in codes],{}
        with patch.object(planner,'road_matrix',side_effect=tiny_matrix):
            plan=planner.quote(self.database,self.values|dict(rate_per_hour='6',route_points=self.route_points(None,172,173,None)))
        self.assertEqual(plan['total_cost_pence'],2)
        self.assertEqual([stop['total_cost_pence'] for stop in plan['stops']],[1,1,0])
        self.assertEqual([stop['finish_share_cost_pence'] for stop in plan['stops'][:-1]],[1,1])
        self.assertEqual([stop['finish_share_time_cost_pence'] for stop in plan['stops'][:-1]],[0,1])
        self.assertEqual(sum(part['cost_pence'] for stop in plan['stops'] for part in stop['allocations']),2)
        self.assertEqual(plan['mileage_cost_pence']+plan['time_cost_pence'],plan['total_cost_pence'])

    def test_no_middle_stops_assigns_the_single_leg_to_the_finishing_destination(self):
        plan=self.quote(issue_ids=[self.ids[-1]],finish_unit_id=173,rate_per_hour='10.00')
        self.assertEqual(plan['finish_shared_between'],0)
        self.assertEqual(plan['total_cost_pence'],6667)
        self.assertEqual(plan['stops'][0]['allocations'],[{'issue_id':self.ids[-1],'cost_pence':6667}])

    def test_unchecked_route_legs_exclude_mileage_time_and_final_leg_shares(self):
        plan=self.quote(charged_legs=[True,False,False],rate_per_hour='10')
        self.assertEqual(plan['total_cost_pence'],667)
        self.assertEqual(plan['billable_miles'],10)
        self.assertEqual(plan['actual']['total_miles'],60)
        self.assertEqual(plan['duration_seconds'],3600)
        self.assertEqual(plan['billable_duration_seconds'],600)
        self.assertEqual([stop.get('finish_share_cost_pence',0) for stop in plan['stops']],[0,0,0])
        self.save(plan)
        self.assertEqual(self.records()[self.ids[-1]]['route_cost_pence'],0)
        for invalid in ([True],[True,'no',True],None):
            if invalid is None:continue
            with self.subTest(invalid=invalid),self.assertRaises(ValueError):self.quote(charged_legs=invalid)

    def test_explicit_leg_charge_units_reallocate_mileage_and_time_and_persist_in_trip_edits(self):
        plan=self.quote(rate_per_hour='10',charge_units=[173,None,None])
        self.assertEqual(plan['total_cost_pence'],4000)
        self.assertEqual([unit['total_cost_pence'] for unit in plan['unit_charges']],[1000,3000])
        self.assertEqual([part['cost_pence'] for part in plan['stops'][0]['allocations']],[500,500])
        trip=self.save(plan)
        self.assertEqual(planner.edit_quote(self.database,trip,0)['charge_units'],[173,None,None])
        revised=self.quote(rate_per_hour='10',edit_trip_id=trip,edit_revision=0,charge_units=[172,172,172])
        self.assertEqual([unit['total_cost_pence'] for unit in revised['unit_charges']],[4000,0])
        self.assertEqual(revised['finish_shared_between'],0)
        self.save(revised)
        self.assertEqual(self.records()[self.ids[0]]['route_cost_pence'],2000)
        self.assertEqual(self.records()[self.ids[-1]]['route_cost_pence'],0)
        self.assertEqual(sum(issue['route_cost_pence'] for issue in self.records().values()),4000)
        for invalid in ([999,None,None],[True,None,None],[172]):
            with self.subTest(invalid=invalid),self.assertRaises(ValueError):self.quote(charge_units=invalid)

    def test_existing_van_trip_is_not_added_to_standalone_travel_and_toggle_is_persistent(self):
        route=planner.travel.mileage_route([BASE,A,BASE],[1609.344,1609.344],'.50')
        route.update(driver='Alex',trip_date=date.today().isoformat())
        maintenance.save_issue(self.database,172,self.ids[0],dict(description='Repair',cost='10',revision=0,travel=route))
        self.save(self.quote(rate_per_hour='10'))
        self.assertEqual(self.records()[self.ids[0]]['travel_cost_pence'],834)
        self.assertEqual(self.records()[self.ids[0]]['final_cost_pence'],1834)
        for enabled,cost in ((False,1000),(True,1834)):
            record=self.records()[self.ids[0]]
            maintenance.save_issue(self.database,172,self.ids[0],dict(description='Repair',cost='10',revision=record['revision'],travel={'billing_method':'saved_route','enabled':enabled}))
            self.assertEqual(self.records()[self.ids[0]]['final_cost_pence'],cost)

    def route_points(self,*points):
        return [dict(point_id=str(index),unit_id=point if isinstance(point,int) else None,name='Depot',postcode=BASE)
                for index,point in enumerate(points)]

    def test_manual_order_and_optimise_middle_stops_keep_endpoints(self):
        points=self.route_points(None,173,172,None)
        manual=self.quote(route_points=points)
        self.assertEqual(manual['order_mode'],'manual')
        self.assertEqual([stop['unit_id'] for stop in manual['stops']],[173,172,None])
        self.assertEqual(manual['actual']['total_miles'],133)
        self.assertEqual(manual['total_cost_pence'],6650)
        optimal=self.quote(route_points=points,optimise_order=True)
        self.assertEqual([stop['unit_id'] for stop in optimal['stops']],[172,173,None])
        self.assertEqual(optimal['total_cost_pence'],3000)
        self.assertEqual(optimal['route_points'][0]['point_id'],'0')
        self.assertEqual(optimal['route_points'][-1]['point_id'],'3')

    def test_moved_starting_unit_has_no_incoming_charge_and_old_endpoint_can_be_a_middle_stop(self):
        plan=self.quote(route_points=self.route_points(172,None,173,None))
        self.assertEqual(plan['start']['unit_id'],172)
        self.assertEqual([part['cost_pence'] for part in plan['start']['allocations']],[0,0])
        self.assertEqual([stop['unit_id'] for stop in plan['stops']],[None,173,None])
        self.assertEqual(plan['stops'][0]['unallocated_pence'],1300)
        self.assertEqual(plan['actual']['total_miles'],141)
        trip=self.save(plan)
        records=self.records()
        self.assertEqual(records[self.ids[0]]['route_cost_pence'],0)
        self.assertTrue(records[self.ids[0]]['route_charges'][0]['stop']['initial'])
        self.assertEqual(records[self.ids[-1]]['route_cost_pence'],5750)
        self.assertTrue(planner.reverse(self.database,trip,0))
        self.assertEqual(self.records()[self.ids[0]]['route_charges'],[])

    def test_finishing_unit_leg_is_shared_and_invalid_route_points_are_rejected(self):
        plan=self.quote(route_points=self.route_points(None,172,None,173))
        self.assertEqual(plan['stops'][-1]['allocations'],[{'issue_id':self.ids[-1],'cost_pence':0}])
        for points in ([],self.route_points(None,172,None),self.route_points(None,172,172,173,None),[{},{}],self.route_points(None,999,172,173,None)):
            with self.subTest(points=points),self.assertRaises(ValueError):self.quote(route_points=points)
        points=self.route_points(None,172,173,None);points[1]['point_id']=points[0]['point_id']
        with self.assertRaises(ValueError):self.quote(route_points=points)
        with self.assertRaises(ValueError):self.quote(route_points=self.route_points(None,172,173,None),optimise_order='yes')

    def test_stale_middle_waypoint_unit_prevents_saving(self):
        self.add_endpoint_units()
        plan=self.quote(route_points=self.route_points(None,173,174,172,None))
        with closing(sqlite3.connect(self.database)) as db,db:
            db.execute('UPDATE maintenance_units SET revision=revision+1 WHERE id=174')
        self.assertFalse(self.save(plan))
        self.assertEqual(planner.trips(self.database),[])

    def test_map_follows_optimised_order_and_survives_save_and_provider_failure(self):
        plan=self.quote()
        points=self.map_mock.call_args.args[0]
        self.assertEqual([point['postcode'] for point in points],[BASE,A,B,BASE])
        trip=self.save(plan)
        self.assertEqual(planner.trip(self.database,trip)['plan']['map'],plan['map'])
        with patch.object(planner,'route_map',side_effect=ValueError('Provider unavailable')):
            fallback=self.quote()
        self.assertEqual(fallback['map'],{'unavailable':True})
        self.assertEqual(fallback['total_cost_pence'],plan['total_cost_pence'])

    def test_map_geometry_uses_van_restrictions_and_preserves_shared_stop_locations(self):
        self.map_patch.stop()
        points={BASE:[-.4,51.5],A:[-.3,51.6],B:[-.2,51.7]}
        config={'openrouteservice_api_key':'test-key'}
        stops=[dict(name='Depot',postcode=BASE),dict(name='First',postcode=A),dict(name='Shared',postcode=A),dict(name='Return',postcode=BASE)]
        response={'features':[{'geometry':{'type':'LineString','coordinates':[points[BASE],points[A],points[BASE]]}}]}
        with patch.dict(planner._map_cache,clear=True),patch.object(planner,'vehicle_config',return_value=(config,3.25,4700)),patch.object(planner.travel,'coordinates',side_effect=lambda code:points[code]),patch.object(planner.travel,'request_json',return_value=response) as request,patch.object(planner.time,'sleep'):
            result=planner.route_map(stops,'shortest')
            self.assertEqual(len(result['stops']),4)
            self.assertEqual(result['stops'][1]['coordinates'],result['stops'][2]['coordinates'])
            url,payload,key=request.call_args.args
            self.assertTrue(url.endswith('/driving-hgv/geojson'))
            self.assertEqual(payload['coordinates'],[points[BASE],points[A],points[BASE]])
            self.assertEqual(payload['options']['profile_params']['restrictions'],{'height':3.25,'weight':4.7})
            self.assertEqual(payload['preference'],'shortest')
            self.assertEqual(planner.route_map(stops,'shortest'),result)
            self.assertEqual(request.call_count,1)
            self.assertNotIn('test-key',json.dumps(result))
            with patch.dict(planner._map_cache,clear=True):
                request.return_value={'features':[{'geometry':{'type':'LineString','coordinates':[[float('nan'),51],[-.3,51]]}}]}
                with self.assertRaises(ValueError):planner.route_map(stops,'shortest')
            with patch.dict(planner._map_cache,clear=True):
                request.reset_mock()
                zero=planner.route_map([stops[0],stops[0]],'shortest')
                self.assertEqual(zero['geometry']['coordinates'],[points[BASE],points[BASE]])
                request.assert_not_called()

    def add_endpoint_units(self):
        with closing(sqlite3.connect(self.database)) as db,db:
            for unit,name in ((174,'Starting depot'),(175,'Finishing depot')):
                details={'Units number':str(unit),'Unit name':name,'Post code':BASE}
                db.execute('INSERT INTO maintenance_units(id,unit_key,details) VALUES(?,?,?)',(unit,str(unit),json.dumps(details)))

    def test_endpoints_can_be_any_units_and_use_their_saved_postcodes(self):
        self.add_endpoint_units()
        plan=self.quote(start_unit_id=174,finish_unit_id=175,start_name='ignored',finish_name='ignored',
                        start_postcode='invalid',finish_postcode='invalid')
        self.assertEqual(plan['start']['name'],'174 · Starting depot')
        self.assertEqual(plan['finish']['name'],'175 · Finishing depot')
        self.assertEqual(plan['start']['postcode'],BASE)
        self.assertEqual(plan['finish']['postcode'],BASE)
        self.assertEqual([stop['unit_id'] for stop in plan['stops']],[172,173,175])
        self.assertEqual(plan['stops'][-1]['allocations'],[])
        self.assertEqual(plan['stops'][-1]['unallocated_pence'],0)
        trip=self.save(plan)
        self.assertEqual(planner.trip(self.database,trip)['plan']['finish']['unit_id'],175)
        self.assertEqual(self.records()[self.ids[-1]]['route_cost_pence'],1750)

    def test_changes_to_unselected_endpoint_units_invalidate_the_preview(self):
        self.add_endpoint_units()
        for unit in (174,175):
            with self.subTest(unit=unit):
                plan=self.quote(start_unit_id=174,finish_unit_id=175)
                with closing(sqlite3.connect(self.database)) as db,db:
                    db.execute('UPDATE maintenance_units SET revision=revision+1 WHERE id=?',(unit,))
                self.assertFalse(self.save(plan))
                self.assertEqual(planner.trips(self.database),[])
                self.assertTrue(all(not issue['route_charges'] for issue in self.records().values()))

    def test_atomic_save_retries_issue_totals_edits_reversal_and_backup(self):
        plan=self.quote()
        request_id=str(uuid.uuid4())
        trip_id=self.save(plan,request_id=request_id)
        self.assertEqual(self.save(plan,request_id=request_id),trip_id)
        self.assertEqual(self.save(plan),trip_id)  # Same quote cannot create another trip either.
        records=self.records()
        self.assertEqual(records[self.ids[0]]['route_cost_pence'],625)
        self.assertEqual(records[self.ids[0]]['final_cost_pence'],1625)
        self.assertEqual(records[self.ids[-1]]['final_cost_pence'],2750)
        self.assertTrue(maintenance.save_issue(self.database,172,self.ids[0],dict(description='Updated repair',cost='20',revision=1)))
        self.assertEqual(self.records()[self.ids[0]]['final_cost_pence'],2625)
        backup=Path(self.folder.name)/'backup.sqlite3'
        with closing(sqlite3.connect(self.database)) as source,closing(sqlite3.connect(backup)) as target:
            source.backup(target)
        self.assertEqual(planner.trips(backup),planner.trips(self.database))
        self.assertEqual(maintenance.read_units(backup),maintenance.read_units(self.database))
        self.assertTrue(planner.reverse(self.database,trip_id,0))
        self.assertFalse(planner.reverse(self.database,trip_id,0))
        self.assertEqual(self.records()[self.ids[0]]['final_cost_pence'],2000)
        self.assertEqual(self.records()[self.ids[-1]]['final_cost_pence'],1000)
        self.assertEqual(self.records()[self.ids[0]]['route_charges'],[])
        self.assertEqual(planner.trips(self.database)[0]['active'],0)

    def test_saved_trip_metadata_edits_keep_id_costs_history_and_retry_receipts(self):
        original=self.quote();trip_id=self.save(original)
        before=planner.trip(self.database,trip_id)
        preview=planner.edit_quote(self.database,trip_id,0)
        self.assertEqual(preview['map'],original['map'])
        self.assertEqual(preview['actual'],original['actual'])
        self.assertEqual(preview['total_cost_pence'],original['total_cost_pence'])
        self.assertEqual(planner.trip(self.database,trip_id),before)  # Opening/cancelling an edit changes no trip.
        request_id=str(uuid.uuid4())
        self.assertEqual(self.save(preview,driver='Bea',request_id=request_id),trip_id)
        self.assertEqual(self.save(preview,driver='Bea',request_id=request_id),trip_id)
        self.assertEqual(len(planner.trips(self.database)),1)
        updated=planner.trip(self.database,trip_id)
        self.assertEqual(updated['revision'],1)
        self.assertEqual(updated['plan']['driver'],'Bea')
        self.assertEqual(self.records()[self.ids[0]]['route_cost_pence'],625)
        with closing(sqlite3.connect(self.database)) as db:
            history=db.execute('SELECT revision,payload FROM maintenance_route_trip_versions WHERE trip=?',(trip_id,)).fetchall()
        self.assertEqual(history[0][0],0)
        self.assertEqual(json.loads(history[0][1]),before['plan'])
        second=planner.edit_quote(self.database,trip_id,1)
        self.save(second,driver='Clive')
        self.assertEqual(self.save(original),trip_id)
        self.assertEqual(self.save(preview,request_id=request_id),trip_id)
        self.assertEqual(planner.trip(self.database,trip_id)['revision'],2)
        self.assertEqual(planner.trip(self.database,trip_id)['plan']['driver'],'Clive')
        backup=Path(self.folder.name)/'edited-backup.sqlite3'
        with closing(sqlite3.connect(self.database)) as source,closing(sqlite3.connect(backup)) as target:
            source.backup(target)
        with closing(sqlite3.connect(backup)) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM maintenance_route_trip_versions').fetchone()[0],2)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM maintenance_route_trip_saves').fetchone()[0],3)

    def test_saved_trip_route_edit_replaces_removed_issue_charges_and_preserves_other_trips(self):
        original=self.quote();trip_id=self.save(original)
        other=self.quote(issue_ids=[self.ids[-1]]);other_id=self.save(other)
        other_before=planner.trip(self.database,other_id)
        preview=self.quote(edit_trip_id=trip_id,edit_revision=0,issue_ids=[self.ids[0]],
                           route_points=self.route_points(172,None),rate_per_mile='1.00')
        self.assertEqual(self.save(preview),trip_id)
        records=self.records()
        self.assertEqual(records[self.ids[0]]['route_cost_pence'],0)
        self.assertEqual(records[self.ids[1]]['route_charges'],[])
        self.assertEqual(records[self.ids[-1]]['route_cost_pence'],6500)
        self.assertEqual(planner.trip(self.database,other_id),other_before)
        self.assertEqual(len(planner.trips(self.database)),2)
        self.assertTrue(planner.reverse(self.database,trip_id,1))
        self.assertEqual(self.records()[self.ids[-1]]['route_cost_pence'],6500)

    def test_saved_trip_edits_allow_its_resolved_issues_without_reopening_them(self):
        trip_id=self.save(self.quote())
        maintenance.update_issue_status(self.database,self.ids[0],dict(status='solved',solved_date=date.today().isoformat(),revision=1))
        preview=planner.edit_quote(self.database,trip_id,0)
        self.assertEqual(self.save(preview,driver='Resolved trip edit'),trip_id)
        self.assertEqual(self.records()[self.ids[0]]['status'],'solved')
        revised=self.quote(edit_trip_id=trip_id,edit_revision=1)
        self.assertEqual(self.save(revised),trip_id)
        issue=maintenance.save_issue(self.database,173,None,dict(description='Another resolved issue',request_id=str(uuid.uuid4())))
        maintenance.update_issue_status(self.database,issue,dict(status='solved',solved_date=date.today().isoformat(),revision=0))
        with self.assertRaises(ValueError):self.quote(edit_trip_id=trip_id,edit_revision=2,issue_ids=[*self.ids,issue])

    def test_saved_trip_edit_conflicts_reversal_and_cost_failures_are_atomic(self):
        trip_id=self.save(self.quote())
        first=planner.edit_quote(self.database,trip_id,0)
        second=planner.edit_quote(self.database,trip_id,0)
        self.save(first,driver='First editor')
        self.assertFalse(self.save(second,driver='Stale editor'))
        current=planner.trip(self.database,trip_id)
        with closing(sqlite3.connect(self.database)) as db,db:
            db.execute('UPDATE maintenance_issues SET cost_pence=?,revision=revision+1 WHERE id=?',(9007199254740991-1000,self.ids[0]))
        expensive=self.quote(edit_trip_id=trip_id,edit_revision=1,rate_per_mile='100')
        with self.assertRaises(ValueError):self.save(expensive)
        self.assertEqual(planner.trip(self.database,trip_id),current)
        self.assertEqual(self.records()[self.ids[0]]['route_cost_pence'],625)
        final=planner.edit_quote(self.database,trip_id,1)
        planner.reverse(self.database,trip_id,1)
        self.assertFalse(self.save(final))
        with self.assertRaises(ValueError):planner.edit_quote(self.database,trip_id,2)

    def test_existing_trip_receipts_are_backfilled_without_changing_saved_data(self):
        quote=self.quote();trip_id=self.save(quote);before=planner.trip(self.database,trip_id)
        with closing(sqlite3.connect(self.database)) as db,db:
            db.execute('DELETE FROM maintenance_route_trip_saves')
            planner.initialize(db)
        self.assertEqual(planner.trip(self.database,trip_id),before)
        self.assertEqual(self.save(quote),trip_id)

    def test_stale_issues_units_and_expired_quotes_cannot_apply_partial_charges(self):
        plan=self.quote()
        with closing(sqlite3.connect(self.database)) as db,db:
            db.execute('UPDATE maintenance_units SET revision=revision+1 WHERE id=172')
        self.assertFalse(self.save(plan))
        plan=self.quote()
        maintenance.update_issue_status(self.database,self.ids[-1],dict(status='solved',solved_date=date.today().isoformat(),revision=0))
        self.assertFalse(self.save(plan))
        self.assertEqual(planner.trips(self.database),[])
        self.assertTrue(all(not issue['route_charges'] for issue in self.records().values()))
        with self.assertRaises(ValueError):self.quote()
        with closing(sqlite3.connect(self.database)) as db,db:
            db.execute('UPDATE maintenance_route_quotes SET expires=?',('2000-01-01',))
        with self.assertRaises(ValueError):self.save(plan)

    def test_invalid_selection_postcodes_rate_and_duplicate_issue_ids(self):
        for changes in (dict(issue_ids=[]),dict(issue_ids=[True,False]),dict(issue_ids=[999,998]),dict(rate_per_mile='-1'),dict(start_postcode='bad'),dict(preference='car'),dict(finish_unit_id=999),dict(start_unit_id=999),dict(start_unit_id=True),dict(finish_unit_id='172')):
            with self.subTest(changes=changes),self.assertRaises(ValueError):self.quote(**changes)
        plan=self.quote(issue_ids=[*self.ids,self.ids[0]])
        self.assertEqual(len(plan['stops'][0]['allocations']),2)
        with closing(sqlite3.connect(self.database)) as db,db:
            db.execute("UPDATE maintenance_units SET details='{}' WHERE id=172")
        with self.assertRaises(ValueError):self.quote()

    def test_removing_work_recalculates_stops_shares_and_a_single_remaining_issue(self):
        smaller=self.quote(issue_ids=[self.ids[0],self.ids[-1]])
        self.assertEqual(smaller['stops'][0]['allocations'],[{'issue_id':self.ids[0],'cost_pence':1250}])
        single=self.quote(issue_ids=[self.ids[0]])
        self.assertEqual([stop['unit_id'] for stop in single['stops']],[172,None])
        self.assertEqual(single['actual']['total_miles'],21)
        self.assertEqual(single['total_cost_pence'],1050)
        self.assertEqual(self.quote(issue_ids=[self.ids[0],self.ids[0]])['stops'],single['stops'])
        self.save(single)
        records=self.records()
        self.assertEqual(len(records),3)
        self.assertEqual(records[self.ids[0]]['route_cost_pence'],1050)
        self.assertEqual(records[self.ids[1]]['route_cost_pence'],0)
        self.assertEqual(records[self.ids[-1]]['route_cost_pence'],0)

    def test_exact_order_handles_asymmetric_distances_and_matches_exhaustive_search(self):
        matrix=[[{'distance':0 if a==b else ((a+3)*(b+7)*13)%53+1} for b in range(7)] for a in range(7)]
        stops=[1,2,3,4,5]
        order,exact=planner.best_order(matrix,stops,0,6)
        def cost(path):return sum(matrix[a][b]['distance'] for a,b in zip([0,*path],[*path,6]))
        self.assertTrue(exact)
        self.assertEqual(cost(order),min(cost(path) for path in itertools.permutations(stops)))
        large=[[{'distance':abs(a-b)} for b in range(15)] for a in range(15)]
        order,exact=planner.best_order(large,list(range(1,14)),0,14)
        self.assertFalse(exact)
        self.assertEqual(sorted(order),list(range(1,14)))

    def test_road_matrix_applies_van_limits_and_measures_both_directions(self):
        codes=[BASE,A,B]
        points={code:[index,index+0.1] for index,code in enumerate(codes)}
        config={'vehicle':{'height_m':3.25,'loaded_weight_kg':4700},'openrouteservice_api_key':'test-key'}
        calls=[]
        def request(url,body,key):
            calls.append(body)
            return {'routes':[{'segments':[{'distance':(a[0]+1)*100+b[0],'duration':10+a[0]+b[0]} for a,b in zip(body['coordinates'],body['coordinates'][1:])]}]}
        with patch.dict(planner._matrix_cache,clear=True),patch.object(planner,'vehicle_config',return_value=(config,3.25,4700)),patch.object(planner.travel,'coordinates',side_effect=lambda code:points[code]),patch.object(planner.travel,'request_json',side_effect=request):
            matrix,vehicle=planner.road_matrix(codes,'shortest')
            count=len(calls)
            repeated,_=planner.road_matrix(codes,'shortest')
            self.assertEqual(repeated,matrix)
            self.assertEqual(len(calls),count)
        for a,b in itertools.permutations(range(3),2):self.assertEqual(matrix[a][b]['distance'],(a+1)*100+b)
        for call in calls:
            self.assertTrue(call['instructions'])  # ORS omits per-leg segments without instructions.
            self.assertEqual(call['options']['profile_params']['restrictions'],{'height':3.25,'weight':4.7})
            self.assertEqual(call['preference'],'shortest')
            self.assertLessEqual(len(call['coordinates']),50)
        self.assertEqual(vehicle['loaded_weight_kg'],4700)

    def test_http_background_quote_save_and_reversal(self):
        from server import Handler
        with ThreadingHTTPServer(('127.0.0.1',0),Handler) as server,patch.object(planner,'road_matrix',side_effect=self.matrix):
            server.database=self.database
            worker=threading.Thread(target=server.serve_forever);worker.start()
            opener=build_opener(ProxyHandler({}));base=f'http://127.0.0.1:{server.server_port}'
            def get(path):
                with opener.open(base+path) as response:return json.load(response)
            def post(path,values):
                with opener.open(Request(base+path,data=json.dumps(values).encode(),headers={'Content-Type':'application/json'})) as response:return json.load(response)
            try:
                job=post('/api/maintenance/routes/plan',self.values)
                deadline=time.monotonic()+3
                while time.monotonic()<deadline:
                    result=get('/api/maintenance/routes/jobs/'+job['job_id'])
                    if result['state']!='working':break
                    time.sleep(.02)
                self.assertEqual(result['state'],'ready')
                trip=post('/api/maintenance/routes/save',dict(quote_id=result['plan']['quote_id'],driver='Alex',trip_date=date.today().isoformat(),request_id=str(uuid.uuid4())))
                self.assertEqual(get('/api/maintenance')['units'][0]['issues'][0]['route_cost_pence'],625)
                self.assertEqual(get('/api/maintenance/routes')['trips'][0]['id'],trip['trip_id'])
                self.assertEqual(get('/api/maintenance/routes/'+str(trip['trip_id']))['trip']['id'],trip['trip_id'])
                edit=post(f"/api/maintenance/routes/{trip['trip_id']}/edit",dict(revision=0))
                edited=post('/api/maintenance/routes/save',dict(quote_id=edit['plan']['quote_id'],driver='Updated driver',trip_date=date.today().isoformat(),request_id=str(uuid.uuid4())))
                self.assertEqual(edited['trip_id'],trip['trip_id'])
                self.assertEqual(get('/api/maintenance/routes')['trips'][0]['plan']['driver'],'Updated driver')
                self.assertEqual(len(get('/api/maintenance/routes')['trips']),1)
                self.assertEqual(get('/api/maintenance')['units'][0]['issues'][0]['route_cost_pence'],625)
                post(f"/api/maintenance/routes/{trip['trip_id']}/reverse",dict(revision=1))
                self.assertEqual(get('/api/maintenance')['units'][0]['issues'][0]['route_cost_pence'],0)
            finally:
                server.shutdown();worker.join()


if __name__=='__main__':unittest.main()
