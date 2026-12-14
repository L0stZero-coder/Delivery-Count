import {randomUUID} from 'node:crypto';
export class AppError extends Error {constructor(message,status=400){super(message);this.status=status;}}
export const requireValue=(condition,message,status=400)=>{if(!condition)throw new AppError(message,status);};
export const now=()=>new Date().toISOString();
export const today=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/London'});
export const text=value=>String(value ?? '').trim();
export const label=value=>text(value).normalize('NFKC').replace(/\s+/g,' ');
export const key=value=>label(value).toLocaleLowerCase();
export const uuid=value=>{requireValue(typeof value==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value),'Reload the form before saving.');return value.toLowerCase();};
export {randomUUID};
export function validDate(value,required=false){
    value=text(value);requireValue(!required || value,'Choose a date.');
    requireValue(!value || (/^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value+'T00:00:00Z')) && new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value),'Enter a valid date.');return value;
}
export function positiveInt(value,field='Quantity'){
    requireValue(typeof value!=='boolean' && /^\d+(?:\.0+)?$/.test(text(value)),field+' must be a positive whole number.');
    const number=Number(value);requireValue(Number.isSafeInteger(number) && number>0 && number<=2147483647,field+' is too large or invalid.');return number;
}
export function decimalFraction(value){
    const match=/^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text(value));requireValue(match,'Enter a valid number.');
    const exponent=Number(match[4] || 0)-(match[3]?.length || 0);requireValue(Math.abs(exponent)<=30,'Number is too large or precise.');
    let numerator=BigInt(match[2]+(match[3] || ''))*(match[1]==='-'?-1n:1n),denominator=1n;
    if(exponent<0)denominator=10n**BigInt(-exponent);else numerator*=10n**BigInt(exponent);
    return {numerator,denominator};
}
export function rateValue(value,places=3,maximum=100){
    const string=text(value);requireValue(/^\d+(?:\.\d+)?$/.test(string) && (string.split('.')[1]?.length || 0)<=places && Number(string)<=maximum,'Enter a non-negative rate with up to '+places+' decimal places.');return string;
}
export const roundDivide=(numerator,denominator)=>(numerator+denominator/2n)/denominator;
export function moneyPence(value){
    if(text(value)==='')return null;const string=rateValue(value,2,999999999),fraction=decimalFraction(string);
    return Number(fraction.numerator*100n/fraction.denominator);
}
export function safeTotal(...values){const total=values.reduce((sum,value)=>sum+(value || 0),0);requireValue(Number.isSafeInteger(total) && total>=0,'The final cost is too large.');return total;}
export const parseJSON=(value,fallback=null)=>typeof value==='string'?JSON.parse(value):value ?? fallback;
export const ascending=(a,b)=>String(a ?? '').localeCompare(String(b ?? ''),'en-GB',{numeric:true,sensitivity:'base'});
export const clone=value=>structuredClone(value);
export function checkRevision(record,revision){requireValue(record && Number.isInteger(revision) && revision===record.revision,'This record has changed. Refresh it before saving.',409);}

export function mileageRoute(postcodes,distances,rate='0.50',chargedLegs=null){
    requireValue(Array.isArray(distances) && distances.length===postcodes.length-1,'Calculate all route legs before saving.');
    requireValue(chargedLegs==null || Array.isArray(chargedLegs) && chargedLegs.length===distances.length && chargedLegs.every(value=>typeof value==='boolean'),'Choose valid route-leg charges.');
    rate=rateValue(rate);const price=decimalFraction(rate),legs=[];
    for(let index=0;index<distances.length;index++){
        const metres=decimalFraction(distances[index]);requireValue(metres.numerator>=0n && Number(distances[index])<=80467200,'Invalid road distance.');
        const milli=roundDivide(metres.numerator*1000000n,metres.denominator*1609344n);
        const cost=roundDivide(milli*price.numerator*100n,1000n*price.denominator);
        requireValue(cost<=BigInt(Number.MAX_SAFE_INTEGER),'Travel charge is too large.');
        legs.push({from_postcode:postcodes[index],to_postcode:postcodes[index+1],distance_metres:Number(distances[index]),miles:Number(milli)/1000,cost_pence:chargedLegs?.[index]===false?0:Number(cost),...(chargedLegs?{charged:chargedLegs[index],full_cost_pence:Number(cost)}:{})});
    }
    return {billing_method:'mileage',version:2,postcodes,legs,rate_per_mile:rate,total_miles:Math.round(legs.reduce((sum,leg)=>sum+leg.miles,0)*1000)/1000,total_cost_pence:safeTotal(...legs.map(leg=>leg.cost_pence))};
}
export function hourlyCharge(seconds,rate){const time=decimalFraction(seconds),price=decimalFraction(rateValue(rate,2,1000));return Number(roundDivide(time.numerator*price.numerator*100n,time.denominator*price.denominator*3600n));}
export function splitPence(total,ids){const unique=[...new Set(ids)].sort((a,b)=>a-b);return unique.map((id,index)=>({issue_id:id,cost_pence:Math.floor(total/unique.length)+(index<total%unique.length?1:0)}));}
