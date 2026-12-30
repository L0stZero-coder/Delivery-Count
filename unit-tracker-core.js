/* Shared transfer report rules. Tracking links do not imply a verified delivery. */
(function(root) {
    const text = value => String(value ?? '').normalize('NFKC').trim();
    const key = value => text(value).toLowerCase().replace(/[_\s]+/g, ' ');
    const statuses = ['Not checked','In transit','Out for delivery','Delivered','Delayed','Delivery attempted','Exception','Returned','Cancelled','Not found','Available for pickup','Label created','Needs manual check'];
    const columns = ['Date','Reference','From Store','To Store','net transfer value','Note (Only for external Stock)','Status','Stock Type','Manager','GM','Unit Check','Deliver Status','courier service','Tracking number','No. of boxes'];
    function parseTracking(value, courier = '') {
        const input = text(value), parcels = [], seen = new Set();
        if (!input) return parcels;
        let current = /dpd/i.test(courier) ? 'DPD' : /fedex/i.test(courier) ? 'FedEx' : '';
        // Keep labels associated with the following numbers, including multi-parcel orders.
        const tokens = input.match(/fed\s*ex|dpd|\b\d{8,30}\b/gi) || [];
        for (const token of tokens) {
            if (/^fed\s*ex$/i.test(token)) { current = 'FedEx'; continue; }
            if (/^dpd$/i.test(token)) { current = 'DPD'; continue; }
            const carrier = current || (token.length === 12 ? 'FedEx' : token.length === 14 ? 'DPD' : '');
            const identity = carrier + ':' + token;
            if (!seen.has(identity)) { seen.add(identity); parcels.push({number:token,courier:carrier,status:'Not checked',checked_at:''}); }
        }
        if (!parcels.length) parcels.push({number:input,courier:current,status:'Not checked',checked_at:''});
        return parcels;
    }
    function trackingUrl(parcel) {
        if (parcel.courier === 'FedEx') return 'https://www.fedex.com/fedextrack/?trknbr=' + encodeURIComponent(parcel.number);
        if (parcel.courier === 'DPD') return 'https://track.dpd.co.uk/parcels/' + encodeURIComponent(parcel.number);
        return '';
    }
    function deliveryStatus(row) {
        const parcels = row.parcels || [];
        if (!parcels.length) return '';
        const unique = [...new Set(parcels.map(parcel => parcel.status || 'Not checked'))];
        return unique.length === 1 ? unique[0] : parcels.map(parcel => parcel.number + ': ' + (parcel.status || 'Not checked')).join('; ');
    }
    function reportValues(row) {
        const parcels = row.parcels || [];
        return [row.date,row.reference,row.from_store,row.to_store,row.net_transfer_value,
            key(row.stock_type) === 'external stock' ? row.note : '',row.status,row.stock_type,row.manager || '',row.gm || '',
            key(row.unit_check) === 'unkown' ? 'UNKNOWN' : row.unit_check || (key(row.status) === 'dispatched' ? 'UNKNOWN' : ''),
            deliveryStatus(row),[...new Set(parcels.map(parcel => parcel.courier).filter(Boolean))].join(', '),parcels.map(parcel => parcel.number).join(', '),new Set(parcels.map(parcel=>parcel.number)).size];
    }
    function csvCell(value) {
        let output = String(value ?? '');
        if (/^\s*[=+@-]/.test(output)) output = "'" + output;
        return '"' + output.replaceAll('"','""') + '"';
    }
    function csv(rows) { return [columns,...rows.map(reportValues)].map(fields => fields.map(csvCell).join(',')).join('\r\n') + '\r\n'; }
    function mergeTrackingResults(rows,results){
        const byParcel=new Map(results.map(result=>[result.courier+':'+result.number,result]));
        for(const row of rows)for(const parcel of row.parcels){
            const result=byParcel.get(parcel.courier+':'+parcel.number);if(!result)continue;
            if(result.verified && statuses.includes(result.status) && !['Not checked','Needs manual check'].includes(result.status)){
                Object.assign(parcel,{status:result.status,checked_at:result.checked_at,checked_by:result.source==='fedex_api'?'FedEx API':'Browser agent',check_error:''});
            }else{
                if(['Not checked','Needs manual check'].includes(parcel.status))parcel.status='Needs manual check';
                parcel.check_error=result.reason || 'The courier status needs manual checking.';
            }
        }
        return rows;
    }
    function assignUnits(rows,units){
        const numberKey=value=>text(value).replace(/^unit\s*/i,'').replace(/^0+(?=\d)/,'');
        return rows.map(row=>{
            const destination=numberKey(row.to_store),exact=units.filter(unit=>numberKey(unit.number)===destination),named=units.filter(unit=>key(unit.name)===key(row.to_store)),unit=exact.length===1?exact[0]:!exact.length && named.length===1?named[0]:null;
            return {...row,manager:unit?.manager || '',gm:unit?.gm || '',unit_matched:Boolean(unit)};
        });
    }
    const api = {text,key,statuses,columns,parseTracking,trackingUrl,deliveryStatus,reportValues,csv,assignUnits,mergeTrackingResults};
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.UnitTracker = api;
})(typeof window !== 'undefined' ? window : globalThis);
