"""Validated lifecycle record information, in integer pence."""
import re
from datetime import datetime


def record_period(value, label='Time period'):
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ValueError('Enter valid ' + label.lower() + ' details.')
    start, end = str(value.get('start') or '').strip(), str(value.get('end') or '').strip()
    if not start and not end:
        return None
    def parse(text):
        if not re.fullmatch(r'[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}', text):
            raise ValueError('Enter valid dates and times for ' + label.lower() + '.')
        try:
            return datetime.fromisoformat(text)
        except ValueError:
            raise ValueError('Enter valid dates and times for ' + label.lower() + '.') from None
    if not start:
        raise ValueError(label + ': enter the starting date and time.')
    first = parse(start)
    if not end:
        return dict(start=start, end='', duration_minutes=None)
    minutes = int((parse(end) - first).total_seconds() // 60)
    if minutes < 0:
        raise ValueError(label + ': the end must not be before the start. Check both dates.')
    if minutes > 600000:
        raise ValueError(label + ': check the dates; the period exceeds 10,000 hours.')
    return dict(start=start, end=end, duration_minutes=minutes)


def single_maintenance(value):
    time_in = str(value.get('maintenance_time_in') or '').strip()
    time_out = str(value.get('maintenance_time_out') or '').strip()
    if time_in or time_out:
        if not time_in or not time_out:
            raise ValueError('Enter the date and time for both Time in and Time out.')
        def parse(text):
            if not re.fullmatch(r'[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}', text):
                raise ValueError('Enter valid dates and times for maintenance.')
            try:
                return datetime.fromisoformat(text)
            except ValueError:
                raise ValueError('Enter valid dates and times for maintenance.') from None
        minutes = int((parse(time_out) - parse(time_in)).total_seconds() // 60)
        if minutes <= 0:
            raise ValueError('Time out must be after Time in. Check both dates.')
        if minutes > 600000:
            raise ValueError('Maintenance hours cannot exceed 10,000.')
        return dict(maintenance_time_in=time_in, maintenance_time_out=time_out, maintenance_duration_minutes=minutes,
                    maintenance_hours_hundredths=(minutes * 100 + 30) // 60, maintenance_rate_pence=1000, maintenance_cost_pence=(minutes * 1000 + 30) // 60)
    raw = str(value.get('maintenance_hours', '0'))
    if not re.fullmatch(r'\d+(?:\.\d{1,2})?', raw):
        raise ValueError('Enter valid maintenance hours.')
    whole, _, fraction = raw.partition('.')
    hours = int(whole) * 100 + int(fraction.ljust(2, '0'))
    if hours > 1000000:
        raise ValueError('Maintenance hours cannot exceed 10,000.')
    return dict(maintenance_time_in='', maintenance_time_out='', maintenance_duration_minutes=None,
                maintenance_hours_hundredths=hours, maintenance_rate_pence=1000, maintenance_cost_pence=hours * 10)


def maintenance(value):
    staff = value.get('maintenance_staff', [])
    if not isinstance(staff, list) or len(staff) > 50:
        raise ValueError('Select up to 50 maintenance staff.')
    if not staff:
        attendance = record_period(value.get('attendance'), 'Attendance')
        paid = dict(value, maintenance_time_in=attendance['start'], maintenance_time_out=attendance['end']) if attendance else value
        return dict(single_maintenance(paid), maintenance_staff=[])
    people, seen = [], set()
    for person in staff:
        if not isinstance(person, dict) or type(person.get('contact_id')) is not int or person['contact_id'] < 1 or person['contact_id'] in seen:
            raise ValueError('Choose each maintenance staff member once from M/GM.')
        seen.add(person['contact_id'])
        name = str(person.get('name', '')).strip()
        if not name or len(name) > 200:
            raise ValueError('Choose maintenance staff from M/GM.')
        if not person.get('time_in') or not person.get('time_out'):
            raise ValueError('Enter Time in and Time out, including dates, for ' + name + '.')
        quote = single_maintenance(dict(maintenance_time_in=person['time_in'], maintenance_time_out=person['time_out']))
        people.append(dict(contact_id=person['contact_id'], name=name, time_in=quote['maintenance_time_in'], time_out=quote['maintenance_time_out'],
                           duration_minutes=quote['maintenance_duration_minutes'], hours_hundredths=quote['maintenance_hours_hundredths'], rate_pence=1000, cost_pence=quote['maintenance_cost_pence']))
    minutes = sum(person['duration_minutes'] for person in people)
    if minutes > 600000:
        raise ValueError('Total maintenance hours cannot exceed 10,000.')
    return dict(maintenance_time_in='', maintenance_time_out='', maintenance_duration_minutes=minutes, maintenance_hours_hundredths=(minutes * 100 + 30) // 60,
                maintenance_rate_pence=1000, maintenance_cost_pence=sum(person['cost_pence'] for person in people), maintenance_staff=people)


def normalize(value):
    if value is None:
        return None
    if not isinstance(value, dict) or value.get('type') not in ('issue', 'opening', 'closing', 'upgrade'):
        raise ValueError('Choose a valid unit record type.')
    kind = value['type']

    def text(name, required=False):
        result = str(value.get(name, '')).strip()
        if len(result) > 500 or (required and not result):
            raise ValueError('Complete the ' + name.replace('_', ' ') + '.')
        return result

    def amount(name):
        raw = str(value.get(name, '0'))
        if not re.fullmatch(r'\d+(?:\.\d{1,2})?', raw):
            raise ValueError('Enter a valid ' + name.replace('_', ' ') + '.')
        whole, _, fraction = raw.partition('.')
        result = int(whole) * 100 + int(fraction.ljust(2, '0'))
        if result > 99999999900:
            raise ValueError('The amount is too large.')
        return result

    labour = maintenance(value)
    warehouse_time = str(value.get('warehouse_attendance_time') or '').strip()
    if warehouse_time and not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d', warehouse_time):
        raise ValueError('Enter a valid warehouse attendance time.')
    timing = dict(warehouse_attendance_time=warehouse_time, attendance=record_period(value.get('attendance'), 'Attendance'), travel_time=record_period(value.get('travel_time'), 'Travel time'))
    if labour['maintenance_staff']:
        timing['attendance'] = record_period(dict(start=min(person['time_in'] for person in labour['maintenance_staff']), end=max(person['time_out'] for person in labour['maintenance_staff'])), 'Attendance')
    if kind == 'issue':
        return dict(type=kind, **labour, **timing, stock_value_pence=None, design_cost_pence=0, from_kiosk_type='', to_kiosk_type='', disposition='', buyer='', sale_value_pence=None)
    disposition = '' if kind == 'opening' else text('disposition', True)
    if disposition and disposition not in ('warehouse', 'binned', 'sold'):
        raise ValueError('Choose what happens to the previous kiosk.')
    return dict(type=kind, stock_value_pence=None if kind == 'upgrade' else amount('stock_value'),
                design_cost_pence=0 if kind == 'closing' else amount('design_charge'),
                **labour, **timing,
                from_kiosk_type=text('from_kiosk_type', True) if kind == 'upgrade' else '',
                to_kiosk_type='' if kind == 'closing' else text('to_kiosk_type', kind == 'upgrade'),
                disposition=disposition, buyer=text('buyer', True) if disposition == 'sold' else '',
                sale_value_pence=amount('sale_value') if disposition == 'sold' else None)


def cost(operation):
    return (operation.get('design_cost_pence', 0) + operation.get('maintenance_cost_pence', 0)) if operation else 0


def unit_status(issues):
    records = [issue for issue in issues if not issue.get('deleted_at') and issue.get('status') == 'solved'
               and (issue.get('operation') or {}).get('type') in ('opening', 'closing')]
    latest = max(records, key=lambda issue: (issue.get('solved_date') or '', issue.get('lifecycle_completed_at') or issue.get('created_at') or '', issue.get('id') or 0), default=None)
    return 'closed' if latest and latest['operation']['type'] == 'closing' else 'open'
