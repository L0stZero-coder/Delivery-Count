const test=require('node:test'),assert=require('node:assert/strict'),Invoice=require('./invoice-core.js');
const line=(cells,page=1)=>({text:cells.map(c=>c[0]).join(' '),words:cells.map(([text,x,width=45])=>({text,x,width})),file:'sample.pdf',page});
const header=()=>line([['Description',20,90],['Qty',300,25],['Unit',390,30],['Price',425,35],['Amount',510,60]]);
test('positioned invoice tables extract exact unit prices and whole quantities, never invoice totals',()=>{
 const parsed=Invoice.parse([line([['INVOICE 123',20]]),header(),line([['Hinge assembly',20,120],['2',310,10],['10.00',415,45],['20.00',525,45]]),line([['Cable ties',20,90],['3',310,10],['1.50',420,40],['4.50',530,40]]),line([['Subtotal',20],['24.50',520]]),line([['VAT 20%',20],['4.90',520]]),line([['Total due',20],['29.40',520]])]);
 assert.deepEqual(parsed.items.map(p=>[p.name,p.quantity,p.unit_cost_pence]),[['Hinge assembly',2,1000],['Cable ties',3,150]]);assert.equal(parsed.vat_rate,20);assert.equal(parsed.items[0].source_file,'sample.pdf');
});
test('plain-text invoice rows parse without interpreting dates, account numbers or VAT registration as parts',()=>{
 const parsed=Invoice.parse('Invoice 6789\nDate 02/01/2027\nAccount number 12345678\nVAT registration GB123456789\nHinge kit 2 £10.00 £20.00\nCable ties 3 1.50 4.50\nSubtotal 24.50\nVAT @ 20% 4.90\nTotal due 29.40');assert.equal(parsed.items.length,2);assert.equal(parsed.items[0].quantity,2);assert.equal(parsed.vat_rate,20);
});
test('missing VAT is left for review while explicit exempt and zero rates are retained',()=>{
 assert.equal(Invoice.parse('Bolt 1 2.00 2.00').vat_rate,null);assert.equal(Invoice.parse('Bolt 1 2.00 2.00\nNo VAT').vat_rate,0);assert.equal(Invoice.parse('Bolt 1 2.00 2.00\nVAT 0% 0.00').vat_rate,0);
});
test('VAT can be inferred from labelled totals; mixed rates and inclusive pricing require review',()=>{
 assert.equal(Invoice.parse('Bolt 2 10.00 20.00\nSubtotal 20.00\nVAT 4.00\nTotal 24.00').vat_rate,20);
 const mixed=Invoice.parse('Bolt 2 10.00 20.00\nVAT 20%\nVAT 5%');assert.equal(mixed.vat_rate,null);assert.ok(mixed.warnings.some(w=>w.includes('Mixed VAT')));
 assert.ok(Invoice.parse('Bolt 1 12.00 12.00\nAll prices include VAT\nVAT 20%').warnings.some(w=>w.includes('include VAT')));
});
test('line amounts cannot be mistaken for unit amounts and fractional averages are left blank',()=>{
 const h=line([['Description',20,90],['Qty',300,25],['Amount',510,60]]);
 let p=Invoice.parse([h,line([['Hinge',20],['2',310,10],['20.00',525,45]])]);assert.equal(p.items[0].unit_cost_pence,1000);
 p=Invoice.parse([h,line([['Hinge',20],['3',310,10],['1.00',525,45]])]);assert.equal(p.items[0].unit_cost_pence,null);assert.ok(p.warnings.some(w=>w.includes('exact unit price')));
});
test('money and quantities reject unsupported amounts and preserve genuine duplicate part rows',()=>{
 assert.equal(Invoice.money('£1,234.56'),123456);assert.equal(Invoice.money('-1.00'),null);assert.equal(Invoice.quantity('1.5'),null);assert.equal(Invoice.quantity('2 pcs'),2);assert.equal(Invoice.parse('Bolt 1 1.00 1.00\nBolt 1 1.00 1.00').items.length,2);
});
test('invoice content remains plain text and discounted line totals are flagged',()=>{
 const p=Invoice.parse('<script>alert(1)</script> 2 10.00 18.00\nVAT 20%');assert.equal(p.items[0].name,'<script>alert(1)</script>');assert.ok(p.warnings.some(w=>w.includes('discounts')));
});
