import os
import sqlite3
import tempfile
import threading
import time
from contextlib import closing
from datetime import datetime
from pathlib import Path
from deployment import DATA

SOURCE = DATA / "deliveries.sqlite3"
BACKUPS = Path(os.environ.get('DELIVERY_BACKUP_DIR') or (DATA/'backups' if os.environ.get('DELIVERY_DATA_DIR') else Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "Delivery Count" / "Backups"))


def backup_database(source_path=None):
    BACKUPS.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now().strftime("%Y-%m-%d_%H%M%S_%f")
    destination = BACKUPS / f"deliveries_{timestamp}.sqlite3"
    with tempfile.NamedTemporaryFile(dir=BACKUPS, suffix=".tmp", delete=False) as staging:
        temporary = Path(staging.name)
    try:
        with closing(sqlite3.connect(Path(source_path or SOURCE).resolve().as_uri() + "?mode=ro", uri=True)) as source:
            with closing(sqlite3.connect(temporary)) as snapshot:
                source.backup(snapshot)
                snapshot.execute("PRAGMA journal_mode=DELETE")
                if snapshot.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                    raise RuntimeError("The database backup failed its integrity check.")
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)
    return destination


def start_backup_worker(database, days):
    """Cloud hosts do not have the PC's Windows scheduled task."""
    interval = int(days)*86400
    if interval<86400:
        raise ValueError('Backup interval must be at least one day.')
    def work():
        while True:
            try:
                latest = max((path.stat().st_mtime for path in BACKUPS.glob('deliveries_*.sqlite3')),default=0)
                if time.time()-latest>=interval:
                    print('Database backup saved:',backup_database(database),flush=True)
            except Exception as error:
                print('Database backup failed:',type(error).__name__,flush=True)
            time.sleep(3600)
    worker = threading.Thread(target=work,name='delivery-backup',daemon=True)
    worker.start()
    return worker


if __name__ == "__main__":
    print(backup_database())
