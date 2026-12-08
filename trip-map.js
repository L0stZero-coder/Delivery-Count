/* The road journey is shown here; return-leg charge calculations remain in the ledger. */
let activeTripMap = null;
let tripMapObserver = null;
let tripMapGeneration = 0;
let tripMapFullscreenCleanup = null;

function disposeTripMap() {
    tripMapGeneration++;
    tripMapFullscreenCleanup?.();
    tripMapFullscreenCleanup = null;
    tripMapObserver?.disconnect();
    tripMapObserver = null;
    activeTripMap?.remove();
    activeTripMap = null;
}

function installTripMapFullscreen(panel,button,map,fitRoute) {
    let dialog = null;
    let placeholder = null;
    let entering = false;
    let disposed = false;
    const isFull = () => document.fullscreenElement === panel || Boolean(dialog?.open);
    const refresh = () => {
        if (disposed) return;
        const full = isFull();
        button.textContent = full ? 'Exit full screen' : 'Full screen';
        button.setAttribute('aria-pressed',String(full));
        requestAnimationFrame(() => {
            if (activeTripMap !== map) return;
            map.invalidateSize({pan:false});
            fitRoute();
        });
    };
    const restoreDialog = () => {
        if (!dialog) return;
        const closing = dialog;
        dialog = null;
        placeholder?.replaceWith(panel);
        placeholder = null;
        closing.remove();
        refresh();
        if (!disposed && panel.isConnected) button.focus({preventScroll:true});
    };
    const leave = () => {
        if (document.fullscreenElement === panel) document.exitFullscreen().catch(() => {});
        if (dialog) { dialog.close(); restoreDialog(); }
    };
    button.addEventListener('click',async () => {
        if (entering || disposed) return;
        if (isFull()) { leave(); return; }
        entering = true;
        try {
            if (panel.requestFullscreen && document.fullscreenEnabled) {
                try { await panel.requestFullscreen(); return; }
                catch { /* A full-window dialog also works on browsers without native fullscreen. */ }
            }
            if (disposed || !panel.isConnected) return;
            placeholder = document.createComment('journey map position');
            panel.before(placeholder);
            dialog = document.createElement('dialog');
            dialog.className = 'trip-map-fullscreen-dialog';
            dialog.setAttribute('aria-label','Journey map full screen');
            dialog.append(panel);
            document.body.append(dialog);
            dialog.addEventListener('cancel',event => { event.preventDefault(); leave(); });
            dialog.addEventListener('close',restoreDialog);
            dialog.showModal();
            refresh();
            button.focus({preventScroll:true});
        } finally { entering = false; }
    });
    document.addEventListener('fullscreenchange',refresh);
    tripMapFullscreenCleanup = () => {
        disposed = true;
        document.removeEventListener('fullscreenchange',refresh);
        leave();
    };
}

function tripMapPanel(plan,{printMode = false,onReady = null} = {}) {
    const panel = textElement('section','','trip-map-panel');
    panel.setAttribute('aria-label','Journey map preview');
    const header = textElement('div','','trip-map-header');
    const heading = textElement('div');
    heading.append(textElement('h4','Journey map'),textElement('p','Road route · stops shown in visiting order'));
    header.append(heading);
    panel.append(header);
    if (!plan.map?.geometry || typeof L === 'undefined') {
        panel.append(textElement('p',typeof L === 'undefined'
            ? 'The map display could not load. Refresh the page to try again; your route and charges remain available below.' : plan.map?.unavailable
            ? 'The map service is temporarily unavailable. Your route, mileage and charges are still available below.'
            : 'This older trip has no saved map. New route calculations include a map preview.','trip-map-notice'));
        if (onReady) requestAnimationFrame(() => onReady(false));
        return panel;
    }
    const fit = textElement('button','Show full route','secondary');
    fit.type = 'button';
    const actions = textElement('div','','trip-map-actions');
    actions.append(fit);
    const fullscreen = printMode ? null : textElement('button','Full screen','secondary');
    if (fullscreen) {
        fullscreen.type = 'button';
        fullscreen.disabled = true;
        fullscreen.setAttribute('aria-pressed','false');
        actions.append(fullscreen);
    }
    header.append(actions);
    const canvas = textElement('div','','trip-map-canvas');
    canvas.setAttribute('role','region');
    canvas.setAttribute('aria-label','Interactive van route map. Use the numbered markers to review each stop.');
    const status = textElement('p','','trip-map-status');
    status.setAttribute('role','status');
    const legend = textElement('div','','trip-map-legend');
    for (const [symbol,label,type] of [['S','Starting point','start'],['1','Repair stops','stop'],['F','Finishing point','finish']]) {
        const item = textElement('span');
        item.append(textElement('b',symbol,'trip-map-key '+type),document.createTextNode(label));
        legend.append(item);
    }
    panel.append(canvas,legend,status,textElement('p','The map follows the van’s journey. Return journeys used for charging are listed separately below. Postcodes provide estimated locations.','trip-map-caption'));
    const generation = tripMapGeneration;
    requestAnimationFrame(() => {
        if (generation !== tripMapGeneration || !canvas.isConnected || (!printMode && view !== 'trips')) return;
        try {
            const map = L.map(canvas,{scrollWheelZoom:false,dragging:!printMode,zoomControl:!printMode,doubleClickZoom:!printMode,touchZoom:!printMode,boxZoom:!printMode,keyboard:!printMode});
            activeTripMap = map;
            const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
                maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
            }).addTo(map);
            tiles.once('load',() => onReady?.(true));
            tiles.on('tileerror',() => { status.textContent = 'Background map tiles could not load. The route and stop markers remain available; check the internet connection.'; });
            map.attributionControl.addAttribution('<a href="https://openrouteservice.org/" target="_blank" rel="noopener">openrouteservice</a>');
            L.geoJSON(plan.map.geometry,{style:{color:'#fff',weight:9,opacity:.9}}).addTo(map);
            const route = L.geoJSON(plan.map.geometry,{style:{color:'#2477aa',weight:5,opacity:.95}}).addTo(map);
            const locations = new Map();
            const last = plan.map.stops.length-1;
            plan.map.stops.forEach((stop,index) => {
                const key = stop.coordinates.join(',');
                if (!locations.has(key)) locations.set(key,[]);
                locations.get(key).push({stop,index});
            });
            for (const entries of locations.values()) {
                const labels = entries.map(({index}) => index === 0 ? 'S' : index === last ? 'F' : String(index));
                const kind = entries.some(({index}) => index === 0) ? 'start' : entries.some(({index}) => index === last) ? 'finish' : 'stop';
                const markerLabel = labels.length > 4 ? labels[0]+' + '+(labels.length-1) : labels.join(' / ');
                const badge = textElement('span',markerLabel,'trip-map-marker '+kind);
                const title = entries.map(({stop,index}) => (index === 0 ? 'Start' : index === last ? 'Finish' : 'Stop '+index)+': '+stop.name).join(' · ');
                const width = Math.max(32,markerLabel.length*8+18);
                const icon = L.divIcon({html:badge,className:'trip-map-pin',iconSize:[width,34],iconAnchor:[width/2,17]});
                const popup = textElement('div','','trip-map-popup');
                for (const {stop,index} of entries) {
                    const item = textElement('div');
                    item.append(textElement('small',index === 0 ? 'STARTING POINT' : index === last ? 'FINISHING POINT' : 'STOP '+index),
                        textElement('strong',stop.name),textElement('span',stop.postcode));
                    popup.append(item);
                }
                const [lon,lat] = entries[0].stop.coordinates;
                L.marker([lat,lon],{icon,title,alt:title,keyboard:true,riseOnHover:true}).addTo(map).bindPopup(popup);
            }
            const bounds = route.getBounds();
            for (const stop of plan.map.stops) bounds.extend([stop.coordinates[1],stop.coordinates[0]]);
            const fitRoute = () => map.fitBounds(bounds,{padding:[35,35],maxZoom:14,animate:false});
            fit.addEventListener('click',fitRoute);
            fitRoute();
            if (fullscreen) {
                installTripMapFullscreen(panel,fullscreen,map,fitRoute);
                fullscreen.disabled = false;
            }
            tripMapObserver = new ResizeObserver(() => { if (activeTripMap === map) map.invalidateSize({pan:false}); });
            tripMapObserver.observe(canvas);
        } catch {
            activeTripMap?.remove();
            activeTripMap = null;
            canvas.replaceChildren(textElement('p','The map could not be displayed. The route and charges remain available below.','trip-map-notice'));
            onReady?.(false);
        }
    });
    return panel;
}
