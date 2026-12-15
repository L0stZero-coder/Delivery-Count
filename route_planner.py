"""Van trip optimisation, reviewed quotes and additive issue charge allocations."""
import json
import math
import sqlite3
import uuid
import threading
import time
from contextlib import closing
from datetime import datetime, timezone, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from functools import lru_cache

import travel

MAX_STOPS = 18
_jobs = {}
_lock = threading.Lock()
_slots = threading.BoundedSemaphore(2)
_matrix_cache = {}
_map_cache = {}
_routing_lock = threading.Lock()
_last_routing_request = 0.0


def initialize(db):
    db.executescript('''
        CREATE TABLE IF NOT EXISTS maintenance_route_quotes (
            id TEXT PRIMARY KEY, payload TEXT NOT NULL, expires TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS maintenance_route_trips (
            id INTEGER PRIMARY KEY, quote_id TEXT NOT NULL UNIQUE,
            request_id TEXT NOT NULL UNIQUE, payload TEXT NOT NULL,
            active INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
        CREATE TABLE IF NOT EXISTS maintenance_route_charges (
            trip INTEGER NOT NULL REFERENCES maintenance_route_trips(id),
            issue INTEGER NOT NULL REFERENCES maintenance_issues(id),
            unit INTEGER NOT NULL REFERENCES maintenance_units(id),
            cost_pence INTEGER NOT NULL, stop_index INTEGER NOT NULL,
            PRIMARY KEY(trip,issue));
        CREATE INDEX IF NOT EXISTS maintenance_route_issue ON maintenance_route_charges(issue);
        CREATE TABLE IF NOT EXISTS maintenance_route_trip_versions (
            trip INTEGER NOT NULL REFERENCES maintenance_route_trips(id), revision INTEGER NOT NULL,
            payload TEXT NOT NULL, replaced_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
            PRIMARY KEY(trip,revision));
        CREATE TABLE IF NOT EXISTS maintenance_route_trip_saves (
            request_id TEXT PRIMARY KEY, quote_id TEXT NOT NULL UNIQUE,
            trip INTEGER NOT NULL REFERENCES maintenance_route_trips(id), revision INTEGER NOT NULL);
        INSERT OR IGNORE INTO maintenance_route_trip_saves
            SELECT request_id,quote_id,id,revision FROM maintenance_route_trips;
    ''')


def now():
    return datetime.now(timezone.utc)


def vehicle_config():
    try:
        config = travel.load_config()
        vehicle = config['vehicle']
        height, weight = float(vehicle['height_m']), float(vehicle['loaded_weight_kg'])
        if not config['openrouteservice_api_key'] or not 0 < height < 10 or not 0 < weight < 100000:
            raise ValueError()
        return config, height, weight
    except (OSError, ValueError, KeyError, TypeError):
        raise ValueError('Configure the van and routing key locally first.') from None


def road_matrix(codes, preference, progress=lambda message: None):
    """Measure directed legs with the van restrictions applied to every option.

    An Euler walk batches all directed pairs into ordinary waypoint requests.
    This uses Directions because ORS Matrix cannot apply vehicle dimensions.
    """
    config, height, weight = vehicle_config()
    cache_key = (tuple(codes),preference,height,weight)
    with _lock:
        cached = _matrix_cache.get(cache_key)
    if cached and time.monotonic()-cached[0] < 1800:
        progress('Comparing the saved van road connections…')
        return cached[1],dict(height_m=height,loaded_weight_kg=weight)
    points = []
    for code in codes:
        try:
            points.append(travel.coordinates(code))
        except ValueError as error:
            raise ValueError(code+': '+str(error)) from None
    size = len(codes)
    matrix = [[{'distance':0.0,'duration':0.0} if i == j else None for j in range(size)] for i in range(size)]
    edges = {i:list(reversed([j for j in range(size) if j != i])) for i in range(size)}
    stack, walk = [0], []
    while stack:
        if edges[stack[-1]]:
            stack.append(edges[stack[-1]].pop())
        else:
            walk.append(stack.pop())
    walk.reverse()
    total = size * (size-1)
    completed = 0
    def metres(a, b):
        lon1, lat1, lon2, lat2 = map(math.radians,(*points[a],*points[b]))
        h = math.sin((lat2-lat1)/2)**2 + math.cos(lat1)*math.cos(lat2)*math.sin((lon2-lon1)/2)**2
        return 12742000 * math.asin(min(1,math.sqrt(h)))
    batches, batch, estimate = [], [walk[0]], 0
    for start, end in zip(walk,walk[1:]):
        distance = metres(start,end)
        if len(batch) >= 40 or (estimate + distance > 1800000 and len(batch) > 1):
            batches.append(batch)
            batch, estimate = [start], 0
        batch.append(end)
        estimate += distance
    if len(batch) > 1:
        batches.append(batch)
    for batch in batches:
        # Identical postcode coordinates need no network calculation.
        active, segments = [batch[0]], []
        for index in batch[1:]:
            if points[index] == points[active[-1]]:
                segments.append(None)
            else:
                segments.append(len(active)-1)
                active.append(index)
        details = []
        if len(active) > 1:
            progress(f'Calculating van roads: {completed} of {total} connections…')
            payload = {
                'coordinates':[points[index] for index in active], 'instructions':True,
                'geometry':False, 'preference':preference,
                'options':{'vehicle_type':'goods','profile_params':{'restrictions':{'height':height,'weight':weight/1000}}},
            }
            # Share a conservative request pace between simultaneous planners.
            global _last_routing_request
            with _routing_lock:
                time.sleep(max(0,2.0-(time.monotonic()-_last_routing_request)))
                _last_routing_request = time.monotonic()
                result = travel.request_json('https://api.heigit.org/openrouteservice/v2/directions/driving-hgv',payload,config['openrouteservice_api_key'])
            routes = result.get('routes') or []
            details = routes[0].get('segments',[]) if routes else []
            if len(details) != len(active)-1:
                raise ValueError('The routing service did not return every connection. Try a smaller trip.')
        for start, end, segment in zip(batch,batch[1:],segments):
            item = {'distance':0.0,'duration':0.0} if segment is None else details[segment]
            try:
                distance, duration = float(item['distance']), float(item['duration'])
                if not all(math.isfinite(value) and value >= 0 for value in (distance,duration)):
                    raise ValueError()
            except (ValueError,TypeError,KeyError):
                raise ValueError('No usable van route was returned for one of the stops.') from None
            matrix[start][end] = {'distance':distance,'duration':duration}
            completed += 1
    progress('Finding the best visiting order…')
    with _lock:
        if len(_matrix_cache) >= 24:
            _matrix_cache.pop(min(_matrix_cache,key=lambda key:_matrix_cache[key][0]))
        _matrix_cache[cache_key] = (time.monotonic(),matrix)
    return matrix, {'height_m':height,'loaded_weight_kg':weight}


def route_map(stops, preference, progress=lambda message: None):
    """Fetch the road geometry in the reviewed visiting order, without billing detours."""
    config, height, weight = vehicle_config()
    codes = tuple(stop['postcode'] for stop in stops)
    key = (codes,preference,height,weight)
    with _lock:
        cached = _map_cache.get(key)
    if cached and time.monotonic()-cached[0] < 1800:
        geometry, points = cached[1:]
    else:
        progress('Drawing the planned van route on the map…')
        points = [travel.coordinates(code) for code in codes]
        active = [points[0]]
        for point in points[1:]:
            if point != active[-1]:
                active.append(point)
        if len(active) == 1:
            geometry = {'type':'LineString','coordinates':[active[0],active[0]]}
        else:
            payload = {'coordinates':active,'instructions':False,'preference':preference,
                       'options':{'vehicle_type':'goods','profile_params':{'restrictions':{'height':height,'weight':weight/1000}}}}
            global _last_routing_request
            with _routing_lock:
                time.sleep(max(0,2.0-(time.monotonic()-_last_routing_request)))
                _last_routing_request = time.monotonic()
                result = travel.request_json('https://api.heigit.org/openrouteservice/v2/directions/driving-hgv/geojson',payload,config['openrouteservice_api_key'])
            try:
                geometry = result['features'][0]['geometry']
                coordinates = geometry['coordinates']
                if geometry['type'] != 'LineString' or len(coordinates) < 2 or any(
                    not isinstance(point,list) or len(point) != 2
                    or not all(isinstance(value,(int,float)) and math.isfinite(value) for value in point)
                    or not -180 <= point[0] <= 180 or not -90 <= point[1] <= 90 for point in coordinates):
                    raise ValueError()
                geometry = {'type':'LineString','coordinates':coordinates}
            except (KeyError,IndexError,TypeError,ValueError):
                raise ValueError('The route map is temporarily unavailable.') from None
        with _lock:
            if len(_map_cache) >= 24:
                _map_cache.pop(min(_map_cache,key=lambda item:_map_cache[item][0]))
            _map_cache[key] = (time.monotonic(),geometry,points)
    return {'geometry':geometry,'stops':[{'name':stop['name'],'postcode':stop['postcode'],'coordinates':point}
                                      for stop,point in zip(stops,points)]}


def best_order(matrix, stops, start, finish, metric='distance'):
    """Exact asymmetric fixed-endpoint path for <=12 stops; multistart search above."""
    if not stops:
        return [], True
    def cost(order):
        route = [start,*order,finish]
        return sum(matrix[a][b][metric] for a,b in zip(route,route[1:]))
    if len(stops) <= 12:
        @lru_cache(maxsize=None)
        def solve(mask,last):
            if not mask:
                return matrix[last][finish][metric], ()
            options = []
            for index, stop in enumerate(stops):
                if mask & (1 << index):
                    remaining, order = solve(mask ^ (1 << index),stop)
                    options.append((matrix[last][stop][metric]+remaining,(stop,*order)))
            return min(options)
        return list(solve((1 << len(stops))-1,start)[1]), True
    candidates = []
    for first in stops:
        order, remaining = [first], set(stops)-{first}
        while remaining:
            next_stop = min(remaining,key=lambda stop:(matrix[order[-1]][stop][metric],stop))
            order.append(next_stop)
            remaining.remove(next_stop)
        improved = True
        while improved:
            improved = False
            baseline = cost(order)
            for a in range(len(order)-1):
                for b in range(a+1,len(order)):
                    trial = order[:a]+list(reversed(order[a:b+1]))+order[b+1:]
                    if cost(trial)+0.001 < baseline:
                        order, improved = trial, True
                        break
                if improved:
                    break
        candidates.append(order)
    return min(candidates,key=lambda order:(cost(order),order)), False


def split_pence(total, issue_ids):
    ids = sorted(set(issue_ids))
    if not ids:
        return []
    base, remainder = divmod(total,len(ids))
    return [{'issue_id':issue_id,'cost_pence':base+(index < remainder)} for index,issue_id in enumerate(ids)]


def hourly_rate(value):
    try:
        rate = Decimal(str(value))
        if not rate.is_finite() or not 0 <= rate <= 1000 or rate.as_tuple().exponent < -2:
            raise ValueError()
        return str(rate)
    except (ValueError, InvalidOperation):
        raise ValueError('Enter an hourly travel rate from £0 to £1,000, with up to two decimal places.') from None


def selection(database, issue_ids, allowed_resolved=(), require_postcodes=True):
    if not isinstance(issue_ids,list) or not 1 <= len(issue_ids) <= 200 or any(type(value) is not int or value <= 0 for value in issue_ids):
        raise ValueError('Select at least one open or postponed issue to plan a trip.')
    ids = sorted(set(issue_ids))
    with closing(sqlite3.connect(database)) as db:
        db.row_factory = sqlite3.Row
        rows = [dict(row) for row in db.execute('''SELECT i.id,i.unit,i.revision,i.status,i.description,
            u.details,u.revision AS unit_revision FROM maintenance_issues i
            JOIN maintenance_units u ON u.id=i.unit WHERE u.deleted_at IS NULL AND i.deleted_at IS NULL AND i.id IN ('''+','.join('?'*len(ids))+')',ids)]
    if len(rows) != len(ids) or any(row['status'] not in ('open','postponed') and not (row['status']=='solved' and row['id'] in allowed_resolved) for row in rows):
        raise ValueError('Only existing open or postponed issues can be included. Refresh your selection.')
    groups = {}
    for row in rows:
        details = json.loads(row['details'])
        label = ' · '.join(filter(None,(details.get('Units number'),details.get('Unit name')))) or 'Unit '+str(row['unit'])
        try:
            code = travel.postcode(details.get('Post code','')) if require_postcodes else details.get('Post code','')
        except ValueError:
            raise ValueError(label+': add a complete postcode in Units before planning this trip.') from None
        group = groups.setdefault(row['unit'],{'unit_id':row['unit'],'name':label,'postcode':code,'issues':[],'unit_revision':row['unit_revision']})
        group['issues'].append({'id':row['id'],'revision':row['revision'],'description':row['description'],'status':row['status']})
    if len(groups) > MAX_STOPS:
        raise ValueError(f'Plan up to {MAX_STOPS} different units in one trip.')
    return list(groups.values())


def endpoint(database, values, prefix):
    unit_id = values.get(prefix+'_unit_id')
    if unit_id is not None:
        if type(unit_id) is not int:
            raise ValueError('Choose an existing unit for the '+prefix+' point.')
        with closing(sqlite3.connect(database)) as db:
            row = db.execute('SELECT details,revision FROM maintenance_units WHERE id=? AND deleted_at IS NULL',(unit_id,)).fetchone()
        if not row:
            raise ValueError('The '+prefix+' unit no longer exists. Choose it again from Units.')
        details = json.loads(row[0])
        name = ' · '.join(filter(None,(details.get('Units number'),details.get('Unit name')))) or 'Unit '+str(unit_id)
        try:
            code = travel.postcode(details.get('Post code',''))
        except ValueError:
            raise ValueError(name+': add a complete postcode in Units before planning this trip.') from None
        return {'name':name,'postcode':code,'unit_id':unit_id,'unit_revision':row[1]}
    name = str(values.get(prefix+'_name','')).strip()
    if not name or len(name)>200:
        raise ValueError('Enter a starting and finishing point name of up to 200 characters.')
    return {'name':name,'postcode':travel.postcode(values.get(prefix+'_postcode',''))}


def selected_route(database, values, groups):
    points = values.get('route_points')
    if not isinstance(points,list) or not 2 <= len(points) <= MAX_STOPS+2:
        raise ValueError('Choose a starting point, finishing point and up to 18 middle stops.')
    result, identifiers = [], set()
    for index,point in enumerate(points):
        if not isinstance(point,dict):
            raise ValueError('Choose valid route points.')
        record = endpoint(database,{'point_'+key:value for key,value in point.items()},'point')
        identifier = point.get('point_id',str(index))
        if not isinstance(identifier,str) or not identifier or len(identifier)>80 or identifier in identifiers:
            raise ValueError('Each route point must have a unique identifier.')
        identifiers.add(identifier)
        result.append(record|{'point_id':identifier,'issues':[]})
    for group in groups:
        positions = [index for index,point in enumerate(result) if point.get('unit_id')==group['unit_id']]
        if not positions:
            raise ValueError('Every selected issue must have its unit in the route. Refresh the selected route.')
        if len(positions)>1 and positions != [0,len(result)-1]:
            raise ValueError('A selected unit can appear once, or as both the start and finish.')
        position = positions[-1] if positions[-1] == len(result)-1 else positions[0]
        result[position]['issues'] = group['issues']
    return result


def editing_trip(database, values):
    if values.get('edit_trip_id') is None:
        return None
    if type(values['edit_trip_id']) is not int or type(values.get('edit_revision')) is not int:
        raise ValueError('Reload the saved trip before editing it.')
    record = trip(database,values['edit_trip_id'])
    if not record or not record['active']:
        raise ValueError('Only an existing active trip can be edited. Reversed trips retain their history.')
    if record['revision'] != values['edit_revision']:
        raise ValueError('This trip has changed. Reload it before editing.')
    return record


def original_issue_ids(record):
    return {issue['id'] for group in record['plan']['groups'] for issue in group['issues']} if record else set()


def store_quote(database, payload):
    quote_id = str(uuid.uuid4())
    with closing(sqlite3.connect(database)) as db,db:
        db.execute('DELETE FROM maintenance_route_quotes WHERE expires<? AND id NOT IN (SELECT quote_id FROM maintenance_route_trips)',(now().isoformat(),))
        db.execute('INSERT INTO maintenance_route_quotes VALUES(?,?,?)',(quote_id,json.dumps(payload),(now()+timedelta(hours=4)).isoformat()))
    return {'quote_id':quote_id,**payload}


def edit_quote(database, trip_id, revision):
    """Refresh concurrency snapshots while retaining the recorded route and costs."""
    record = editing_trip(database,{'edit_trip_id':trip_id,'edit_revision':revision})
    plan = record['plan']
    plan['groups'] = selection(database,sorted(original_issue_ids(record)),original_issue_ids(record),require_postcodes=False)
    points = plan.get('route_points',[plan['start'],*plan['stops']])
    with closing(sqlite3.connect(database)) as db:
        for point in [plan['start'],plan['finish'],*points]:
            if point.get('unit_id') is not None:
                row = db.execute('SELECT revision FROM maintenance_units WHERE id=?',(point['unit_id'],)).fetchone()
                if not row:
                    raise ValueError('A trip unit no longer exists. Review the unit directory before editing.')
                point['unit_revision'] = row[0]
    plan['route_points'] = points
    plan.update(edit_trip_id=trip_id,edit_revision=revision)
    return store_quote(database,plan)


def draft_selection(database, values):
    ids=values.get('draft_unit_ids')
    if not isinstance(ids,list) or not 1 <= len(ids) <= 18 or any(type(value) is not int for value in ids):
        raise ValueError('Choose up to 18 existing units.')
    return [endpoint(database,{'point_unit_id':value},'point') | {'issues':[]} for value in dict.fromkeys(ids)]


def assign_charge_units(plan, charge_units):
    plan['charge_units'] = charge_units if charge_units is not None else [None]*len(plan['stops'])
    if not any(value is not None for value in plan['charge_units']):return plan
    plan['has_custom_charge_units'] = True
    recipients, visited = [plan['start'],*plan['stops']], plan['stops'][:-1]
    issue_ids = [[part['issue_id'] for part in stop.get('allocations',[])] for stop in recipients]
    for stop in recipients:
        stop.update(charge_components=[],assigned_mileage_cost_pence=0,assigned_time_cost_pence=0,assigned_duration_seconds=0,total_cost_pence=0,finish_share_cost_pence=0,finish_share_mileage_cost_pence=0,finish_share_time_cost_pence=0)
    def add(recipient,index,mileage,time_cost,seconds,miles,shared):
        leg=plan['stops'][index];cost=mileage+time_cost
        recipient['charge_components'].append(dict(leg_index=index,from_name=leg['from_name'],to_name=leg['name'],from_postcode=leg['from_postcode'],to_postcode=leg['postcode'],shared=shared,final=leg['final'],mileage_cost_pence=mileage,time_cost_pence=time_cost,duration_seconds=seconds,miles=miles,total_cost_pence=cost))
        recipient['assigned_mileage_cost_pence']+=mileage
        recipient['assigned_time_cost_pence']+=time_cost
        recipient['assigned_duration_seconds']+=seconds
        recipient['total_cost_pence']+=cost
        if shared:recipient.update(finish_share_cost_pence=cost,finish_share_mileage_cost_pence=mileage,finish_share_time_cost_pence=time_cost)
    for index,leg in enumerate(plan['stops']):
        target=plan['charge_units'][index]
        if target is not None:
            recipient=next((stop for stop in reversed(recipients) if stop.get('unit_id')==target),None)
            if recipient is None:raise ValueError('The charge unit is no longer in this journey.')
            add(recipient,index,leg['billing']['total_cost_pence'],leg['time_cost_pence'],leg['billing_duration_seconds'],leg['billing']['total_miles'] if leg['charged'] else 0,False)
        elif leg['final'] and visited:
            totals=split_pence(leg['incoming_cost_pence'],range(len(visited)));mileage=split_pence(leg['billing']['total_cost_pence'],range(len(visited)))
            for i,stop in enumerate(visited):add(stop,index,mileage[i]['cost_pence'],totals[i]['cost_pence']-mileage[i]['cost_pence'],leg['billing_duration_seconds']/len(visited),leg['billing']['total_miles']/len(visited) if leg['charged'] else 0,True)
        else:add(leg,index,leg['billing']['total_cost_pence'],leg['time_cost_pence'],leg['billing_duration_seconds'],leg['billing']['total_miles'] if leg['charged'] else 0,False)
        leg['charge_unit_id']=target
    for index,stop in enumerate(recipients):
        stop['allocations']=split_pence(stop['total_cost_pence'],issue_ids[index])
        stop['unallocated_pence']=0 if stop['allocations'] else stop['total_cost_pence']
    plan['finish_shared_between']=len(visited) if plan['charge_units'][-1] is None else 0
    for stop in recipients:stop['finish_shared_between']=plan['finish_shared_between']
    selected=[next(stop for stop in reversed(recipients) if stop.get('unit_id')==group['unit_id']) for group in plan['groups']]
    plan['unit_charges']=[dict(unit_id=stop['unit_id'],name=stop['name'],total_cost_pence=stop['total_cost_pence'],mileage_cost_pence=stop['assigned_mileage_cost_pence'],time_cost_pence=stop['assigned_time_cost_pence'],duration_seconds=stop['assigned_duration_seconds'],components=stop['charge_components']) for stop in selected]
    if sum(stop['total_cost_pence'] for stop in recipients)!=plan['total_cost_pence']:raise ValueError('Journey charge allocations do not balance.')
    return plan


def quote(database, values, progress=lambda message: None):
    editing = editing_trip(database,values)
    groups = draft_selection(database,values) if 'draft_unit_ids' in values else selection(database,values.get('issue_ids'),original_issue_ids(editing))
    rate = str(travel.rate_value(values.get('rate_per_mile','0.50')))
    time_rate = hourly_rate(values.get('rate_per_hour','10.00'))
    preference = values.get('preference','shortest')
    if preference not in ('shortest','fastest'):
        raise ValueError('Choose shortest distance or fastest journey.')
    manual = 'route_points' in values
    if manual:
        nodes = selected_route(database,values,groups)
        start, finish = nodes[0],nodes[-1]
        intermediate = nodes[1:-1]
        optimise = values.get('optimise_order',False)
        if type(optimise) is not bool:
            raise ValueError('Choose a valid route order.')
    else:
        start = endpoint(database,values,'start')
        finish = endpoint(database,values,'finish')
        held_finish = next((group for group in groups if group['unit_id']==finish.get('unit_id')),None)
        held_start = next((group for group in groups if group['unit_id']==start.get('unit_id') and group is not held_finish),None)
        start['issues'] = held_start['issues'] if held_start else []
        finish['issues'] = held_finish['issues'] if held_finish else []
        intermediate = [group for group in groups if group is not held_finish and group is not held_start]
        optimise = True
    charged_legs=values.get('charged_legs')
    if charged_legs is not None and (not isinstance(charged_legs,list) or len(charged_legs)!=len(intermediate)+1 or any(type(value) is not bool for value in charged_legs)):
        raise ValueError('Choose valid route-leg charges.')
    charge_units=values.get('charge_units')
    if charge_units is not None and (not isinstance(charge_units,list) or len(charge_units)!=len(intermediate)+1 or any(value is not None and (type(value) is not int or not any(group['unit_id']==value for group in groups)) for value in charge_units)):
        raise ValueError('Charge each leg to a selected unit or use automatic allocation.')
    codes = list(dict.fromkeys([start['postcode'],*[group['postcode'] for group in intermediate],finish['postcode']]))
    matrix, vehicle = road_matrix(codes,preference,progress)
    # Different units can share a postcode; give each stop its own optimisation node.
    nodes = [start,*intermediate,finish]
    indexed = [[matrix[codes.index(a['postcode'])][codes.index(b['postcode'])] for b in nodes] for a in nodes]
    if optimise:
        order, exact = best_order(indexed,list(range(1,len(nodes)-1)),0,len(nodes)-1,'distance' if preference=='shortest' else 'duration')
    else:
        order, exact = list(range(1,len(nodes)-1)),False
    ordered = [*map(lambda index:nodes[index],order),finish]
    start.update(initial=True,final=False,from_name=start['name'],from_postcode=start['postcode'],
                 billing=travel.mileage_route([start['postcode'],start['postcode']],[0],rate),
                 allocations=split_pence(0,[issue['id'] for issue in start.get('issues',[])]),unallocated_pence=0)
    start.update(billing_duration_seconds=0,time_cost_pence=0,total_cost_pence=0)
    stops, actual_legs = [], []
    previous = start
    for index, stop in enumerate(ordered,1):
        outbound = matrix[codes.index(previous['postcode'])][codes.index(stop['postcode'])]
        final = index == len(ordered)
        charged = charged_legs is None or charged_legs[index-1]
        billing = travel.mileage_route([previous['postcode'],stop['postcode']],[outbound['distance']],rate,[charged])
        issues = stop.get('issues',[])
        duration = outbound['duration'] if charged else 0
        time_cost = int((Decimal(str(duration))*Decimal(time_rate)*100/3600).quantize(Decimal('1'),rounding=ROUND_HALF_UP))
        total_cost = billing['total_cost_pence'] + time_cost
        allocations = split_pence(total_cost,[issue['id'] for issue in issues])
        stops.append({'charged':charged,'name':stop['name'],'postcode':stop['postcode'],'unit_id':stop.get('unit_id'),'point_id':stop.get('point_id'),
                      'from_name':previous['name'],'from_postcode':previous['postcode'],
                      'final':final,'billing':billing,'allocations':allocations,
                      'billing_duration_seconds':duration,'outbound_duration_seconds':outbound['duration'],
                      'return_duration_seconds':0,'charge_basis':'incoming_shared_finish','incoming_cost_pence':total_cost,
                      'time_cost_pence':time_cost,'total_cost_pence':total_cost,
                      'unallocated_pence':0 if allocations else total_cost})
        actual_legs.append({'from_name':previous['name'],'to_name':stop['name'],'from_postcode':previous['postcode'],
                            'to_postcode':stop['postcode'],**outbound,'charged':charged})
        previous = stop
    # Split the final leg between visits first, then split each visit's total between its issues.
    final_stop, visited = stops[-1], stops[:-1]
    finish_shares = split_pence(final_stop['incoming_cost_pence'],range(len(visited)))
    mileage_shares = split_pence(final_stop['billing']['total_cost_pence'],range(len(visited)))
    for index, stop in enumerate(visited):
        stop['finish_share_cost_pence'] = finish_shares[index]['cost_pence']
        stop['finish_share_mileage_cost_pence'] = mileage_shares[index]['cost_pence']
        stop['finish_share_time_cost_pence'] = stop['finish_share_cost_pence']-stop['finish_share_mileage_cost_pence']
        stop['finish_shared_between'] = len(visited)
        stop['total_cost_pence'] = stop['incoming_cost_pence']+stop['finish_share_cost_pence']
        stop['allocations'] = split_pence(stop['total_cost_pence'],[part['issue_id'] for part in stop['allocations']])
        stop['unallocated_pence'] = 0 if stop['allocations'] else stop['total_cost_pence']
    final_stop['finish_shared_between'] = len(visited)
    if visited:
        final_stop.update(total_cost_pence=0,unallocated_pence=0,allocations=split_pence(0,[part['issue_id'] for part in final_stop['allocations']]))
    actual = travel.mileage_route([start['postcode'],*[stop['postcode'] for stop in stops]], [leg['distance'] for leg in actual_legs],rate,[leg['charged'] for leg in actual_legs])
    payload = {'charged_legs':[leg['charged'] for leg in actual_legs],'charging_method':'incoming_shared_finish','finish_shared_between':len(visited),'start':start,'finish':finish,'stops':stops,'groups':groups,'actual':actual,'actual_legs':actual_legs,
               'route_points':[start,*ordered],'order_mode':'optimised' if optimise else 'manual',
               'duration_seconds':sum(leg['duration'] for leg in actual_legs),'exact_order':exact,'preference':preference,
               'rate_per_mile':rate,'rate_per_hour':time_rate,'vehicle':vehicle,
               'mileage_cost_pence':sum(stop['billing']['total_cost_pence'] for stop in stops),
               'time_cost_pence':sum(stop['time_cost_pence'] for stop in stops),
               'billable_duration_seconds':sum(stop['billing_duration_seconds'] for stop in stops),
               'total_cost_pence':sum(stop['total_cost_pence'] for stop in stops),
               'billable_miles':float(sum(Decimal(str(stop['billing']['total_miles'])) for stop in stops if stop['charged'])),
               'finishing_stop_cost_pence':final_stop['incoming_cost_pence']}
    assign_charge_units(payload,charge_units)
    if editing:
        payload.update(edit_trip_id=editing['id'],edit_revision=editing['revision'])
    try:
        payload['map'] = route_map([start,*stops],preference,progress)
    except ValueError:
        # A map-provider failure must not discard a usable route or its reviewed costs.
        payload['map'] = {'unavailable':True}
    payload['draft'] = 'draft_unit_ids' in values
    return store_quote(database,payload)


def save(database, values):
    driver = str(values.get('driver','')).strip()
    if not driver or len(driver)>200:
        raise ValueError('Enter the driver name, up to 200 characters.')
    trip_date = travel.valid_route_date(values.get('trip_date'))
    try:
        request_id = str(uuid.UUID(str(values.get('request_id',''))))
    except ValueError:
        raise ValueError('Reload the planner before saving.') from None
    with closing(sqlite3.connect(database)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN IMMEDIATE')
        existing = db.execute('SELECT trip AS id FROM maintenance_route_trip_saves WHERE request_id=? OR quote_id=?',(request_id,values.get('quote_id'))).fetchone()
        if existing:
            return existing['id']
        row = db.execute('SELECT * FROM maintenance_route_quotes WHERE id=?',(values.get('quote_id'),)).fetchone()
        if not row or row['expires'] < now().isoformat():
            raise ValueError('This route preview has expired. Calculate it again before saving.')
        plan = json.loads(row['payload'])
        if plan.get('draft'):raise ValueError('Save the unit issues and recalculate their journey before saving a trip.')
        edited = None
        if plan.get('edit_trip_id') is not None:
            edited = db.execute('SELECT * FROM maintenance_route_trips WHERE id=? AND active=1 AND revision=?',(plan['edit_trip_id'],plan['edit_revision'])).fetchone()
            if not edited:
                return False
        allowed_resolved = {issue['id'] for group in json.loads(edited['payload'])['groups'] for issue in group['issues']} if edited else set()
        for point in plan.get('route_points',[plan['start'],plan['finish']]):
            if 'unit_revision' in point:
                unit = db.execute('SELECT revision FROM maintenance_units WHERE id=?',(point['unit_id'],)).fetchone()
                if not unit or unit['revision'] != point['unit_revision']:
                    return False
        for group in plan['groups']:
            unit = db.execute('SELECT revision FROM maintenance_units WHERE id=?',(group['unit_id'],)).fetchone()
            if not unit or unit['revision'] != group['unit_revision']:
                return False
            for issue in group['issues']:
                current = db.execute('SELECT revision,status FROM maintenance_issues WHERE id=? AND unit=?',(issue['id'],group['unit_id'])).fetchone()
                if not current or current['revision'] != issue['revision'] or (current['status'] not in ('open','postponed') and not (current['status']=='solved' and issue['id'] in allowed_resolved)):
                    return False
        plan.update(driver=driver,trip_date=trip_date)
        affected = set()
        if edited:
            trip_id, revision = edited['id'],edited['revision']+1
            affected.update(item[0] for item in db.execute('SELECT issue FROM maintenance_route_charges WHERE trip=?',(trip_id,)))
            db.execute('INSERT INTO maintenance_route_trip_versions(trip,revision,payload) VALUES(?,?,?)',(trip_id,edited['revision'],edited['payload']))
            db.execute('DELETE FROM maintenance_route_charges WHERE trip=?',(trip_id,))
            db.execute('UPDATE maintenance_route_trips SET quote_id=?,request_id=?,payload=?,revision=? WHERE id=?',(row['id'],request_id,json.dumps(plan),revision,trip_id))
        else:
            revision = 0
            trip_id = db.execute('INSERT INTO maintenance_route_trips(quote_id,request_id,payload) VALUES(?,?,?)',(row['id'],request_id,json.dumps(plan))).lastrowid
        for index,stop in enumerate([plan['start'],*plan['stops']]):
            for allocation in stop.get('allocations',[]):
                issue_id, amount = allocation['issue_id'],allocation['cost_pence']
                issue = db.execute('SELECT cost_pence,parts_cost_pence,travel FROM maintenance_issues WHERE id=?',(issue_id,)).fetchone()
                existing_cost = db.execute('''SELECT COALESCE(SUM(c.cost_pence),0) FROM maintenance_route_charges c
                    JOIN maintenance_route_trips t ON t.id=c.trip WHERE c.issue=? AND t.active=1''',(issue_id,)).fetchone()[0]
                if (issue['cost_pence'] or 0)+(issue['parts_cost_pence'] or 0)+existing_cost+amount > 9007199254740991:
                    raise ValueError('One issue’s final cost is too large.')
                db.execute('INSERT INTO maintenance_route_charges VALUES(?,?,?,?,?)',(trip_id,issue_id,stop['unit_id'],amount,index))
                affected.add(issue_id)
        for issue_id in affected:
            db.execute('UPDATE maintenance_issues SET revision=revision+1 WHERE id=?',(issue_id,))
        db.execute('INSERT INTO maintenance_route_trip_saves VALUES(?,?,?,?)',(request_id,row['id'],trip_id,revision))
    return trip_id


def trips(database):
    with closing(sqlite3.connect(database)) as db:
        db.row_factory = sqlite3.Row
        result = []
        for row in db.execute('SELECT id,active,revision,created_at,payload FROM maintenance_route_trips ORDER BY id DESC LIMIT 50'):
            record = dict(row)
            record['plan'] = json.loads(record.pop('payload'))
            result.append(record)
        return result


def trip(database, trip_id):
    with closing(sqlite3.connect(database)) as db:
        db.row_factory = sqlite3.Row
        row = db.execute('SELECT id,active,revision,created_at,payload FROM maintenance_route_trips WHERE id=?',(trip_id,)).fetchone()
        if not row:
            return None
        record = dict(row)
        record['plan'] = json.loads(record.pop('payload'))
        return record


def reverse(database, trip_id, revision):
    with closing(sqlite3.connect(database)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        changed = db.execute('UPDATE maintenance_route_trips SET active=0,revision=revision+1 WHERE id=? AND revision=? AND active=1',(trip_id,revision)).rowcount
        if not changed:
            return False
        db.execute('UPDATE maintenance_issues SET revision=revision+1 WHERE id IN (SELECT issue FROM maintenance_route_charges WHERE trip=?)',(trip_id,))
    return True


def issue_charges(db):
    result = {}
    for row in db.execute('''SELECT c.*,t.payload FROM maintenance_route_charges c
        JOIN maintenance_route_trips t ON t.id=c.trip WHERE t.active=1 ORDER BY t.id DESC'''):
        record = dict(row)
        plan = json.loads(record.pop('payload'))
        stop = plan['start'] if record['stop_index']==0 else plan['stops'][record['stop_index']-1]
        result.setdefault(record['issue'],[]).append(record|{'driver':plan['driver'],'trip_date':plan['trip_date'],
            'rate_per_mile':plan['rate_per_mile'],'rate_per_hour':plan.get('rate_per_hour','0'),'stop':stop})
    return result


def start_job(database, values):
    if 'draft_unit_ids' in values:draft_selection(database,values)
    else:selection(database,values.get('issue_ids'),original_issue_ids(editing_trip(database,values)))
    if not _slots.acquire(blocking=False):
        raise ValueError('Two routes are already calculating. Try again when one finishes.')
    token = str(uuid.uuid4())
    def update(**changes):
        with _lock:
            _jobs[token].update(**changes,updated=time.monotonic())
    with _lock:
        for old in [key for key,item in _jobs.items() if item['state'] != 'working' and time.monotonic()-item['updated']>1800]:
            del _jobs[old]
        _jobs[token] = {'state':'working','message':'Checking selected units and postcodes…','updated':time.monotonic()}
    def run():
        try:
            plan = quote(database,values,lambda message:update(message=message))
            update(state='ready',plan=plan,message='Route ready for review.')
        except ValueError as error:
            update(state='failed',message=str(error))
        except Exception:
            update(state='failed',message='Could not calculate this trip. Try again.')
        finally:
            _slots.release()
    threading.Thread(target=run,daemon=True).start()
    return token


def job(token):
    with _lock:
        item = _jobs.get(token)
        return {key:value for key,value in item.items() if key != 'updated'} if item else None
