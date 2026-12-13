const test = require('node:test');
const assert = require('node:assert/strict');
const {group,spans,selection} = require('./stock-template.js');
const row = (id,product_id,name,model,colour,qty) => ({id,product_id,name,model,colour,qty});

test('template combines quantities across shipments without combining different models or colours', () => {
    const source = [row(1,1,'Glass','iPhone 17','Black',400),row(2,1,' GLASS ','IPHONE 17','black',600),
        row(1,2,'Glass','iPhone 17','Clear',200),row(1,3,'Glass','iPhone 18','Black',300)];
    const rows = group(source);
    assert.equal(rows.length,3);
    assert.deepEqual(rows.map(item => item.qty),[1000,200,300]);
    assert.deepEqual(rows[0].sources,['1:1','2:1']);
    assert.equal(rows.reduce((sum,item) => sum+item.qty,0),source.reduce((sum,item) => sum+item.qty,0));
    assert.equal(source[1].name,' GLASS ');
});

test('template uses alphabetical product groups and numeric model order with correct merged cell spans', () => {
    const rows = group([row(1,1,'Zebra','A2','Black',1),row(1,2,'Glass','iPhone 10','Clear',2),
        row(1,3,'Glass','iPhone 2','Black',3),row(1,4,'Glass','iPhone 2','Blue',4)]);
    assert.deepEqual(rows.map(item => item.model),['iPhone 2','iPhone 2','iPhone 10','A2']);
    assert.deepEqual(spans(rows),[{name:3,model:2},{name:0,model:0},{name:0,model:1},{name:1,model:1}]);
    assert.deepEqual(spans(rows.slice(0,1)),[{name:1,model:1}]);
    assert.deepEqual(spans([]),[]);
});

test('grouped selection preserves individual delivery selections and exposes partial selection', () => {
    const [item] = group([row(1,1,'Glass','iPhone 17','Black',1),row(2,1,'Glass','iPhone 17','Black',1)]);
    assert.deepEqual(selection(item,new Set()),{checked:false,indeterminate:false});
    assert.deepEqual(selection(item,new Set(['1:1'])),{checked:false,indeterminate:true});
    assert.deepEqual(selection(item,new Set(['1:1','2:1'])),{checked:true,indeterminate:false});
});

test('product box counts combine shipments and preserve incomplete carton data', () => {
    const source = [row(1,1,'Glass','iPhone 17','Black',100),row(2,1,'Glass','iPhone 17','Black',200)];
    source[0].product_box_count = {count:2,complete:true,issues:[]};
    source[1].product_box_count = {count:3,complete:true,issues:[]};
    assert.deepEqual(group(source)[0].product_box_count,{count:5,complete:true,issues:[]});
    source[1].product_box_count = {count:1,complete:false,issues:['Missing box number']};
    assert.deepEqual(group(source)[0].product_box_count,{count:3,complete:false,issues:['Missing box number']});
});
