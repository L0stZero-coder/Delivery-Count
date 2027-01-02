"""Validated lifecycle record information, in integer pence."""
import re


def normalize(value):
    if value is None:
        return None
    if not isinstance(value, dict) or value.get('type') not in ('opening', 'closing', 'upgrade'):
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

    hours = amount('maintenance_hours')
    if hours > 1000000:
        raise ValueError('Maintenance hours cannot exceed 10,000.')
    disposition = '' if kind == 'opening' else text('disposition', True)
    if disposition and disposition not in ('warehouse', 'binned', 'sold'):
        raise ValueError('Choose what happens to the previous kiosk.')
    return dict(type=kind, stock_value_pence=None if kind == 'upgrade' else amount('stock_value'),
                design_cost_pence=0 if kind == 'closing' else amount('design_charge'),
                maintenance_hours_hundredths=hours, maintenance_rate_pence=1000, maintenance_cost_pence=hours * 10,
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
