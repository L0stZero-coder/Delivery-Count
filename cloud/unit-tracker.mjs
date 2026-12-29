import {parseJSON} from './core.mjs';
/* Compatibility reader; transfer datasets are no longer persisted. */
import {createRequire} from 'node:module';
import Parser from '../unit-tracker-import.js';
const require=createRequire(import.meta.url),XLSX=require('xlsx');
export const collection='unit_transfer_orders';
export async function readTransfers(bytes,extension){return Parser.readTransfers(bytes,extension,XLSX);}

export function unitDirectory(state){return state.rows('maintenance_units').filter(unit=>!unit.deleted_at).map(unit=>{const d=parseJSON(unit.details,{});return {number:String(d['Units number'] || ''),name:String(d['Unit name'] || ''),manager:String(d.Manager || ''),gm:String(d.GM || '')};});}
export function purgeStored(state){const rows=state.export().filter(row=>row.collection===collection);for(const row of rows)state.remove(collection,row.record_id);return rows.length;}
