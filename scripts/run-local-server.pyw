"""Run the background service with a persistent startup and error log."""
import os
from pathlib import Path
import sys
import traceback
from datetime import datetime, timezone

root = Path(__file__).resolve().parent.parent
os.chdir(root)
log_path = root / 'data' / 'local-server.log'
log_path.parent.mkdir(parents=True, exist_ok=True)
if log_path.exists() and log_path.stat().st_size > 5 * 1024 * 1024:
    log_path.replace(log_path.with_suffix('.previous.log'))
with log_path.open('a', encoding='utf-8', buffering=1) as log:
    sys.stdout = sys.stderr = log
    sys.path.insert(0, str(root))
    print('\nStarting local service:', datetime.now(timezone.utc).isoformat(), flush=True)
    try:
        from server import main
        main()
    except Exception:
        traceback.print_exc()
        raise SystemExit(1)
