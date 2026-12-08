"""Paths and access settings shared by local and persistent cloud deployments."""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get('DELIVERY_DATA_DIR',str(ROOT/'data'))).resolve()


def api_token():
    value = os.environ.get('DELIVERY_API_TOKEN','')
    if value and len(value)<32:
        raise ValueError('DELIVERY_API_TOKEN must contain at least 32 characters.')
    if os.environ.get('DELIVERY_CLOUD_MODE')=='1' and not value:
        raise ValueError('Set DELIVERY_API_TOKEN before exposing the cloud backend.')
    return value
