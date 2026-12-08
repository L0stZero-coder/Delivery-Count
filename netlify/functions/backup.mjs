import {PostgresStore,Files} from '../../cloud/store.mjs';
import {backupNow} from '../../cloud/migration.mjs';
export default async ()=>{await backupNow(new PostgresStore(),new Files());};
// Check hourly; a transaction permits a new automatic backup only after 96 hours.
export const config={schedule:'17 * * * *'};
