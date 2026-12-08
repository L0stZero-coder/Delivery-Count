const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const context = vm.createContext({URL,URLSearchParams});
vm.runInContext(fs.readFileSync(__dirname+'/trip-map.js','utf8'),context);
const links = (codes,version) => context.googleJourneyLinks({start:{postcode:codes[0]},stops:codes.slice(1).map(postcode => ({postcode}))},version);
const points = link => {
    const params = new URL(link.url).searchParams;
    assert.equal(params.get('api'),'1');
    assert.equal(params.get('travelmode'),'driving');
    return [params.get('origin'),...(params.get('waypoints')?.split('|') || []),params.get('destination')];
};
test('one link retains a round trip and the selected visiting order',() => {
    const result = links(['TW5 9PR','UB3 1EZ','UB2 4BD','TW5 9PR']);
    assert.equal(result.length,1);
    assert.deepEqual(points(result[0]),['TW5 9PR, UK','UB3 1EZ, UK','UB2 4BD, UK','TW5 9PR, UK']);
});
test('long journeys keep every leg and share an endpoint between consecutive links',() => {
    const codes = Array.from({length:20},(_,index) => 'POINT '+index);
    const result = links(codes);
    assert.equal(result.length,5);
    const actual = [];
    result.forEach((link,index) => {
        const stops = points(link);
        assert.ok(stops.length <= 5);
        assert.ok(link.url.length < 2048);
        if (index) assert.equal(stops[0],actual[actual.length-1]);
        actual.push(...(index ? stops.slice(1) : stops));
    });
    assert.deepEqual(actual,codes.map(code => code+', UK'));
});
test('a saved edit gets a new link even when stops stay unchanged, and refresh keeps the current link stable',() => {
    const route = ['TW5 9PR','UB3 1EZ','UB2 4BD','TW5 9PR'];
    const previous = links(route,'trip-12-revision-0')[0];
    const updated = links(route,'trip-12-revision-1')[0];
    assert.notEqual(updated.url,previous.url);
    assert.equal(updated.url,links(route,'trip-12-revision-1')[0].url);
    assert.deepEqual(points(updated),points(previous));
    assert.equal(new URL(updated.url).searchParams.get('utm_campaign'),'journey-sharing-trip-12-revision-1');
});
test('every part updates after an edit and reordered stops are shared in their new order',() => {
    const route = Array.from({length:20},(_,index) => 'POINT '+index);
    const previous = links(route,'trip-8-revision-3');
    const updated = links([...route].reverse(),'trip-8-revision-4');
    updated.forEach((part,index) => {
        assert.notEqual(part.url,previous[index].url);
        assert.equal(new URL(part.url).searchParams.get('utm_campaign'),'journey-sharing-trip-8-revision-4');
    });
    assert.equal(points(updated[0])[0],'POINT 19, UK');
    assert.equal(points(updated.at(-1)).at(-1),'POINT 0, UK');
});
