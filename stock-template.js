/* A delivery-history projection; the source delivery records remain authoritative. */
(function(root) {
    const normalise = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ');
    const key = value => normalise(value).toLocaleLowerCase('en-GB');
    const compare = new Intl.Collator('en-GB', {numeric:true, sensitivity:'base'}).compare;
    function group(rows) {
        const groups = new Map();
        for (const row of rows) {
            const identity = JSON.stringify([key(row.name), key(row.model), key(row.colour)]);
            let item = groups.get(identity);
            if (!item) {
                item = {name:normalise(row.name), model:normalise(row.model), colour:normalise(row.colour), qty:0, sources:[], product_box_count:{count:0, complete:true, issues:[]}};
                groups.set(identity, item);
            }
            item.qty += row.qty;
            item.sources.push(row.id + ':' + row.product_id);
            const boxes = row.product_box_count;
            item.product_box_count.count += boxes?.count || 0;
            item.product_box_count.complete &&= Boolean(boxes?.complete);
            item.product_box_count.issues = [...new Set([...item.product_box_count.issues, ...(boxes?.issues || ['Missing box count'])])];
        }
        return [...groups.values()].sort((a,b) => compare(a.name,b.name) || compare(a.model,b.model) || compare(a.colour,b.colour));
    }
    function selection(row, selected) {
        const count = row.sources.filter(source => selected.has(source)).length;
        return {checked:count === row.sources.length, indeterminate:count > 0 && count < row.sources.length};
    }
    function spans(rows) {
        return rows.map((row,index) => {
            const sameName = other => key(row.name) === key(other.name);
            const sameModel = other => sameName(other) && key(row.model) === key(other.model);
            const span = match => {let end=index+1;while(end<rows.length && match(rows[end]))end++;return end-index;};
            return {name:index && sameName(rows[index-1]) ? 0 : span(sameName), model:index && sameModel(rows[index-1]) ? 0 : span(sameModel)};
        });
    }
    const api = {group, selection, spans};
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.StockTemplate = api;
})(typeof window !== 'undefined' ? window : globalThis);
