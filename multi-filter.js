/* Searchable checkbox filters shared by delivery and maintenance pages. */
(() => {
    const controls = new Map();
    const node = (tag, text, className) => {
        const element = document.createElement(tag);
        if (text != null) element.textContent = text;
        if (className) element.className = className;
        return element;
    };
    const values = id => [...document.getElementById(id).selectedOptions].map(option => option.value).filter(Boolean);
    function mount(select) {
        const id = select.id;
        let groups = null;
        const oldLabel = select.parentElement;
        const labelText = oldLabel.firstChild.textContent.trim();
        const placeholder = select.querySelector('option[value=""]')?.textContent || 'All options';
        const field = node('div',null,'multi-filter-field');
        const label = node('label',labelText);
        label.htmlFor = id + '-toggle';
        const button = node('button',null,'multi-filter-toggle');
        button.id = label.htmlFor;
        button.type = 'button';
        button.setAttribute('aria-expanded','false');
        button.setAttribute('aria-controls',id + '-panel');
        select.multiple = true;
        select.hidden = true;
        select.tabIndex = -1;
        select.querySelector('option[value=""]')?.remove();
        oldLabel.replaceWith(field);
        field.append(label,button,select);

        // Keep modal options inside the native dialog top layer; page filters use the body.
        const panel = node('section',null,'multi-filter-panel');
        panel.id = id + '-panel';
        panel.setAttribute('aria-label',labelText + ' options');
        panel.hidden = true;
        const search = node('input');
        search.type = 'search';
        search.placeholder = 'Search options…';
        search.setAttribute('aria-label','Search ' + labelText + ' options');
        const list = node('div',null,'multi-filter-options');
        list.setAttribute('role','group');
        list.setAttribute('aria-label',labelText + ' choices');
        const footer = node('div',null,'multi-filter-footer');
        const count = node('span');
        count.setAttribute('role','status');
        const clear = node('button','Clear','secondary');
        const done = node('button','Done');
        clear.type = done.type = 'button';
        footer.append(count,clear,done);
        const groupHint=node('p','Date and other filters still apply.','multi-filter-empty');groupHint.hidden=true;
        panel.append(search,groupHint,list,footer);
        (select.closest('dialog')||document.body).append(panel);

        function summary() {
            const chosen = [...select.selectedOptions];
            const text = chosen.length === 0 ? placeholder : chosen.length === 1 ? chosen[0].textContent : chosen.length + ' selected';
            button.textContent = text;
            button.classList.toggle('has-selection',Boolean(chosen.length));
            button.setAttribute('aria-label',labelText + ': ' + text);
            button.title = chosen.length ? chosen.map(option => option.textContent).join(', ') : placeholder;
            count.textContent = chosen.length ? chosen.length + ' selected' : 'All options';
        }
        function renderOptions() {
            const query = search.value.trim().toLocaleLowerCase();
            const fragment = document.createDocumentFragment();
            const expanded=new Set([...list.querySelectorAll('details[open]')].map(group=>group.dataset.group));
            const optionRow=option=>{
                const row = node('label',null,'multi-filter-option');
                const checkbox = node('input');
                checkbox.type = 'checkbox';
                checkbox.checked = option.selected;
                checkbox.value = option.value;
                checkbox.addEventListener('change',() => {
                    option.selected = checkbox.checked;
                    summary();
                    select.dispatchEvent(new Event('change',{bubbles:true}));
                });
                row.append(checkbox,node('span',option.textContent));
                return row;
            };
            if(groups){
                const indexed=new Map([...select.options].map(option=>[option.value,option])),seen=new Set();
                for(const group of groups){const headingMatch=group.label.toLocaleLowerCase().includes(query),options=group.options.map(option=>indexed.get(String(option.value))).filter(Boolean);for(const option of options)seen.add(option.value);
                    const matching=options.filter(option=>headingMatch||option.textContent.toLocaleLowerCase().includes(query));if(query&&!headingMatch&&!matching.length)continue;
                    const details=node('details',null,'multi-filter-month');details.dataset.group=group.label;details.open=Boolean(query)||expanded.has(group.label);
                    const title=node('summary');title.append(node('span',group.label),node('small',options.length+' '+(options.length===1?'delivery':'deliveries')));details.append(title);
                    if(matching.length)for(const option of matching)details.append(optionRow(option));else details.append(node('p','No arrivals recorded.','multi-filter-empty'));fragment.append(details);
                }
                const retained=[...select.options].filter(option=>option.selected&&!seen.has(option.value)&&(!query||option.textContent.toLocaleLowerCase().includes(query)));
                if(retained.length){fragment.append(node('p','Other selected options','multi-filter-empty'));for(const option of retained)fragment.append(optionRow(option));}
            }else{
                for(const option of [...select.options].filter(option=>option.textContent.toLocaleLowerCase().includes(query)))fragment.append(optionRow(option));
            }
            if (!fragment.childNodes.length) fragment.append(node('p','No matching options.','multi-filter-empty'));
            list.replaceChildren(fragment);
        }
        function position() {
            if (panel.hidden) return;
            const rect = button.getBoundingClientRect();
            const width = Math.min(Math.max(rect.width,280),window.innerWidth-24);
            const availableBelow = window.innerHeight-rect.bottom-12;
            const availableAbove = rect.top-12;
            const above = availableBelow < 250 && availableAbove > availableBelow;
            panel.style.width = width + 'px';
            panel.style.left = Math.max(12,Math.min(rect.left,window.innerWidth-width-12)) + 'px';
            panel.style.maxHeight = Math.max(150,above ? availableAbove : availableBelow) + 'px';
            panel.style.top = above ? 'auto' : rect.bottom + 6 + 'px';
            panel.style.bottom = above ? window.innerHeight-rect.top+6 + 'px' : 'auto';
        }
        function close(focus = false) {
            panel.hidden = true;
            button.setAttribute('aria-expanded','false');
            if (focus) button.focus();
        }
        function open() {
            for (const control of controls.values()) control.close();
            panel.hidden = false;
            button.setAttribute('aria-expanded','true');
            search.value = '';
            if(groups)list.replaceChildren();
            renderOptions();
            position();
            search.focus();
        }
        button.addEventListener('click',() => panel.hidden ? open() : close());
        button.addEventListener('keydown',event => {
            if (event.key === 'ArrowDown') { event.preventDefault(); open(); }
        });
        search.addEventListener('input',renderOptions);
        search.addEventListener('keydown',event => {
            if (event.key === 'ArrowDown') { event.preventDefault(); list.querySelector('summary, input')?.focus(); }
        });
        panel.addEventListener('keydown',event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
        });
        document.addEventListener('pointerdown',event => {
            if (!panel.hidden && !panel.contains(event.target) && !button.contains(event.target)) close();
        });
        document.addEventListener('focusin',event => {
            if (!panel.hidden && !panel.contains(event.target) && event.target !== button) close();
        });
        window.addEventListener('resize',position);
        window.addEventListener('scroll',position,true);
        done.addEventListener('click',() => close(true));
        clear.addEventListener('click',() => {
            for (const option of select.options) option.selected = false;
            summary();
            renderOptions();
            select.dispatchEvent(new Event('change',{bubbles:true}));
        });
        select.addEventListener('change',summary);
        const control = {
            close,
            isOpen:() => !panel.hidden,
            clear() {
                for (const option of select.options) option.selected = false;
                summary();
                if (!panel.hidden) renderOptions();
            },
            setValues(next,emit=false){const chosen=new Set(next.map(String));for(const option of select.options)option.selected=chosen.has(option.value);summary();if(!panel.hidden)renderOptions();if(emit)select.dispatchEvent(new Event('change',{bubbles:true}));},
            setGroups(next){groupHint.hidden=false;groups=next.map(group=>({label:String(group.label),options:group.options.map(option=>({value:String(option.value),label:String(option.label)}))}));this.setOptions(groups.flatMap(group=>group.options),true);if(!panel.hidden)renderOptions();},
            setOptions(options,keepGroups=false) {
                if(!keepGroups){groups=null;groupHint.hidden=true;}
                const previous = new Set(values(id));
                const next = options.map(option => typeof option === 'object' ? {value:String(option.value),label:String(option.label)} : {value:String(option),label:String(option)});
                for (const option of select.selectedOptions) {
                    if (!next.some(item => item.value === option.value)) next.push({value:option.value,label:option.textContent});
                }
                if (JSON.stringify(next) === JSON.stringify([...select.options].map(option => ({value:option.value,label:option.textContent})))) return;
                select.replaceChildren(...next.map(option => new Option(option.label,option.value,false,previous.has(option.value))));
                summary();
                if (!panel.hidden) renderOptions();
            },
        };
        controls.set(id,control);
        summary();
    }
    window.MultiFilters = {
        values,
        clear:id => controls.get(id).clear(),
        setOptions:(id,options) => controls.get(id).setOptions(options),
        setValues:(id,values,emit=false)=>controls.get(id).setValues(values,emit),
        setGroups:(id,groups)=>controls.get(id).setGroups(groups),
        isOpen:() => [...controls.values()].some(control => control.isOpen()),
    };
    for (const select of document.querySelectorAll('select[data-multi-filter]')) mount(select);
})();
