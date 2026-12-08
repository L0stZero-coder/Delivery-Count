/* API failures must never display an HTML page as a JSON parser exception. */
(function(root) {
    async function read(response) {
        const type=(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if(type!=='application/json' && !type.endsWith('+json')) {
            const detail=response.status===404 ? 'The API route was not found.' : 'The server returned a web page instead of application data.';
            throw new Error(detail+' Check that the Netlify backend connection is configured and running.');
        }
        let result;
        try { result=await response.json(); }
        catch { throw new Error('The delivery service returned an invalid response. Try again, or check the backend connection.'); }
        if(!result || typeof result!=='object')throw new Error('The delivery service returned an incomplete response. Try again.');
        if(!response.ok)throw new Error(result.error || 'The delivery service could not complete this request (HTTP '+response.status+').');
        return result;
    }
    async function request(input,options) {
        let response;
        try {response=await fetch(input,options);}
        catch(error) {
            if(error.name==='AbortError')throw error;
            throw new Error('Cannot reach the delivery service. Check the connection and backend. If you were saving, check the history before retrying.');
        }
        const type=(response.headers.get('content-type') || '').toLowerCase();
        if(!response.ok || (!type.includes('application/json') && !type.includes('+json')))await read(response);
        return response;
    }
    root.Api={read,fetch:request};
    if(typeof module!=='undefined')module.exports=root.Api;
})(typeof window!=='undefined'?window:globalThis);
