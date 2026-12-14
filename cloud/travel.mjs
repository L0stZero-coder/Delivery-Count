import {requireValue,AppError,text,validDate,today,rateValue,mileageRoute,safeTotal} from './core.mjs';
export function postcode(value){const code=text(value).toUpperCase().replace(/\s/g,'');requireValue(/^(?:[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}|GIR0AA)$/.test(code),'Enter a complete UK postcode.');return code.slice(0,-3)+' '+code.slice(-3);}
export function routePostcodes(values){requireValue(Array.isArray(values) && values.length>=3 && values.length<=20,'Enter a start, 1–18 destination stops and a final postcode.');return values.map(postcode);}
export const tripCost=trip=>trip?.total_cost_pence ?? trip?.fuel_cost_pence ?? 0;
export function normalizeTravel(value){
    if(value==null)return null;requireValue(typeof value==='object' && !Array.isArray(value),'Invalid travel details.');
    if(value.billing_method==='saved_route'){requireValue(typeof value.enabled==='boolean','Choose whether to include saved van-trip charges.');return {billing_method:'saved_route',enabled:value.enabled};}
    const driver=text(value.driver);requireValue(driver && driver.length<=200,'Enter the driver name.');const trip_date=validDate(value.trip_date,true);
    if(value.billing_method==='mileage'){
        const codes=routePostcodes(value.postcodes);requireValue(Array.isArray(value.legs) && value.legs.every(leg=>leg && typeof leg==='object'),'Calculate all route legs before saving.');
        const route=mileageRoute(codes,value.legs.map(leg=>leg.distance_metres),value.rate_per_mile,value.legs.map(leg=>leg.charged ?? true));
        value.legs.forEach((leg,index)=>{if(leg.charge_unit_id!=null){requireValue(Number.isInteger(leg.charge_unit_id),'Choose a valid charge unit.');route.legs[index].charge_unit_id=leg.charge_unit_id;}});
        return {...route,driver,trip_date,estimated_on:validDate(value.estimated_on || today(),true)};
    }
    const miles=Number(value.return_miles),mpg=Number(value.mpg_uk),price=rateValue(value.price_per_litre,3,10);
    requireValue(Number.isFinite(miles) && Number.isFinite(mpg) && miles>=0 && miles<=50000 && mpg>=1 && mpg<=200 && Number(price)>0,'Calculate valid legacy travel details.');
    const source=text(value.price_source || 'Manually entered');requireValue(source.length<=1000,'Fuel source is too long.');
    return {driver,trip_date,from_postcode:postcode(value.from_postcode),to_postcode:postcode(value.to_postcode),return_miles:miles,mpg_uk:mpg,price_per_litre:price,price_date:validDate(value.price_date || today(),true),price_source:source,fuel_cost_pence:Math.round(miles/mpg*4.54609*Number(price)*100)};
}
export function settings(state){return {base_postcode:'TW5 9PR',...(state.get('maintenance_mileage',1) || {rate_per_mile:'0.50',revision:0})};}
export function fuelSettings(state){return state.get('maintenance_fuel',1) || {price_per_litre:'',effective_date:'',source:'',revision:0};}
export function saveTravelSettings(state,operation,values){
    const table=operation==='fuel'?'maintenance_fuel':'maintenance_mileage',old=state.get(table,1),revision=old?.revision || 0;requireValue(values.revision===revision,'This rate changed. Reload before saving.',409);
    if(operation==='rate')state.set(table,1,{id:1,rate_per_mile:rateValue(values.rate_per_mile),revision:revision+1});
    else {const price=rateValue(values.price_per_litre,3,10);requireValue(Number(price)>0,'Enter a positive diesel price.');const source=text(values.source || 'Manually entered');requireValue(source.length<=1000,'Fuel source is too long.');state.set(table,1,{id:1,price_per_litre:price,effective_date:validDate(values.effective_date || today(),true),source,revision:revision+1});}
    return operation==='fuel'?{fuel_settings:fuelSettings(state)}:{travel_settings:settings(state)};
}
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export function routingConfiguration(state,environmentKey=process.env.OPENROUTESERVICE_API_KEY){
    const saved=state.get('settings','routing') || {};
    return {...saved,openrouteservice_api_key:saved.openrouteservice_api_key || environmentKey || ''};
}
export function routingStatus(state){
    const saved=state.get('settings','routing') || {},config=routingConfiguration(state);
    return {routing_configured:Boolean(config.openrouteservice_api_key),routing_source:saved.openrouteservice_api_key?'saved':config.openrouteservice_api_key?'environment':'none',routing_saved_at:saved.saved_at || null};
}
export class Routing {
    constructor(config={},fetcher=fetch){this.config={base_postcode:'TW5 9PR',vehicle:{height_m:3.25,loaded_weight_kg:4700},...config};this.fetcher=fetcher;this.coordinatesCache=new Map();this.cache=new Map();this.queue=Promise.resolve();this.lastRequest=0;}
    vehicle(){const {vehicle}=this.config;requireValue(this.config.openrouteservice_api_key && Number(vehicle?.height_m)>0 && Number(vehicle?.height_m)<10 && Number(vehicle?.loaded_weight_kg)>0 && Number(vehicle?.loaded_weight_kg)<100000,'Add the routing API key in Netlify to calculate van routes.');return {height_m:Number(vehicle.height_m),loaded_weight_kg:Number(vehicle.loaded_weight_kg)};}
    async request(url,payload=null,routing=false){
        const run=async()=>{
            if(routing){await wait(Math.max(0,2000-(Date.now()-this.lastRequest)));this.lastRequest=Date.now();}
            for(let attempt=0;attempt<3;attempt++){
                let response;try{response=await this.fetcher(url,{method:payload?'POST':'GET',headers:{Accept:url.endsWith('/geojson')?'application/geo+json':'application/json',...(payload?{'Content-Type':'application/json'}:{}),...(routing?{Authorization:this.config.openrouteservice_api_key}:{})},body:payload?JSON.stringify(payload):undefined,signal:AbortSignal.timeout(25000)});}catch{throw new AppError('The routing service could not be reached. Try again.');}
                if(response.status===429 && attempt<2){await wait(3000*(attempt+1));continue;}
                requireValue(response.ok,'The routing service could not calculate this route. Check the key and try again.');
                try{return await response.json();}catch{throw new AppError('The routing service returned an invalid response.');}
            }
        };
        if(!routing)return run();const result=this.queue.then(run);this.queue=result.catch(()=>{});return result;
    }
    async coordinates(value){const code=postcode(value);if(this.coordinatesCache.has(code))return this.coordinatesCache.get(code);const response=await this.request('https://api.postcodes.io/postcodes/'+encodeURIComponent(code));const point=[response.result?.longitude,response.result?.latitude];requireValue(point.every(Number.isFinite),'No coordinates found for '+code+'.');this.coordinatesCache.set(code,point);return point;}
    options(vehicle){return {vehicle_type:'goods',profile_params:{restrictions:{height:vehicle.height_m,weight:vehicle.loaded_weight_kg/1000}}};}
    async matrix(codes,preference,progress=()=>{}){
        const vehicle=this.vehicle(),cacheKey=JSON.stringify([codes,preference,vehicle]);const cached=this.cache.get(cacheKey);if(cached && Date.now()-cached.time<1800000)return {matrix:cached.value,vehicle};
        const points=[];for(const code of codes)points.push(await this.coordinates(code));const size=codes.length;
        const matrix=points.map((_,i)=>points.map((_,j)=>i===j?{distance:0,duration:0}:null));
        const edges=points.map((_,i)=>points.map((_,j)=>j).filter(j=>j!==i).reverse()),stack=[0],walk=[];
        while(stack.length){const edge=edges[stack.at(-1)];if(edge.length)stack.push(edge.pop());else walk.push(stack.pop());}walk.reverse();
        const metres=(a,b)=>{const rad=value=>value*Math.PI/180,[lon1,lat1]=points[a].map(rad),[lon2,lat2]=points[b].map(rad),h=Math.sin((lat2-lat1)/2)**2+Math.cos(lat1)*Math.cos(lat2)*Math.sin((lon2-lon1)/2)**2;return 12742000*Math.asin(Math.min(1,Math.sqrt(h)));};
        const batches=[];let batch=[walk[0]],estimate=0;
        for(let i=1;i<walk.length;i++){const from=walk[i-1],to=walk[i],distance=metres(from,to);if(batch.length>=40 || (estimate+distance>1800000 && batch.length>1)){batches.push(batch);batch=[from];estimate=0;}batch.push(to);estimate+=distance;}if(batch.length>1)batches.push(batch);
        let completed=0;
        for(const batch of batches){const active=[batch[0]],segments=[];for(const index of batch.slice(1)){if(JSON.stringify(points[index])===JSON.stringify(points[active.at(-1)]))segments.push(null);else{segments.push(active.length-1);active.push(index);}}
            let details=[];if(active.length>1){await progress('Calculating van roads: '+completed+' of '+size*(size-1)+' connections…');const response=await this.request('https://api.heigit.org/openrouteservice/v2/directions/driving-hgv',{coordinates:active.map(index=>points[index]),instructions:true,geometry:false,preference,options:this.options(vehicle)},true);details=response.routes?.[0]?.segments || [];requireValue(details.length===active.length-1,'The routing service did not return every connection.');}
            for(let i=0;i<segments.length;i++){const leg=segments[i]==null?{distance:0,duration:0}:details[segments[i]];requireValue(Number.isFinite(leg.distance) && Number.isFinite(leg.duration) && leg.distance>=0 && leg.duration>=0,'No usable van route was returned.');matrix[batch[i]][batch[i+1]]={distance:leg.distance,duration:leg.duration};completed++;}
        }
        await progress('Finding the best visiting order…');if(this.cache.size>=24)this.cache.delete(this.cache.keys().next().value);this.cache.set(cacheKey,{time:Date.now(),value:matrix});return {matrix,vehicle};
    }
    async map(stops,preference){const vehicle=this.vehicle(),points=[];for(const stop of stops)points.push(await this.coordinates(stop.postcode));const active=points.filter((point,index)=>!index || JSON.stringify(point)!==JSON.stringify(points[index-1]));let geometry;
        if(active.length===1)geometry={type:'LineString',coordinates:[active[0],active[0]]};else {const response=await this.request('https://api.heigit.org/openrouteservice/v2/directions/driving-hgv/geojson',{coordinates:active,instructions:false,preference,options:this.options(vehicle)},true);geometry=response.features?.[0]?.geometry;requireValue(geometry?.type==='LineString' && geometry.coordinates?.length>=2 && geometry.coordinates.every(point=>Array.isArray(point) && point.length===2 && point.every(Number.isFinite) && Math.abs(point[0])<=180 && Math.abs(point[1])<=90),'The route map is temporarily unavailable.');}
        return {geometry,stops:stops.map((stop,index)=>({name:stop.name,postcode:stop.postcode,coordinates:points[index]}))};
    }
    async estimate(values){const codes=values.postcodes?routePostcodes(values.postcodes):[postcode(this.config.base_postcode),postcode(values.postcode),postcode(this.config.base_postcode)],vehicle=this.vehicle(),points=[];for(const code of codes)points.push(await this.coordinates(code));const active=[points[0]],segments=[];
        for(const point of points.slice(1)){if(JSON.stringify(point)===JSON.stringify(active.at(-1)))segments.push(null);else{segments.push(active.length-1);active.push(point);}}
        let distances=[];if(active.length>1){const response=await this.request('https://api.heigit.org/openrouteservice/v2/directions/driving-hgv',{coordinates:active,instructions:true,geometry:false,options:this.options(vehicle)},true);distances=response.routes?.[0]?.segments?.map(leg=>leg.distance) || [];requireValue(distances.length===active.length-1,'No distance returned for every stop.');}
        return {...mileageRoute(codes,segments.map(index=>index==null?0:distances[index]),values.rate_per_mile || '0.50'),estimated_on:today(),...vehicle};
    }
}
