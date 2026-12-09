/* Shared navigation count; no browser notification permissions are needed. */
(() => {
    let loading = false;
    const update = count => {
        if (!Number.isInteger(count) || count<0) return;
        for (const link of document.querySelectorAll('[data-dispatch-nav]')) {
            const badge = link.querySelector('[data-dispatch-count]');
            badge.textContent = String(count);
            badge.hidden = !count;
            link.setAttribute('aria-label','Dispatch Tasks'+(count ? ', '+count+' pending '+(count === 1 ? 'task' : 'tasks') : ''));
        }
    };
    const refresh = async () => {
        if (loading || document.hidden || Api.busy) return;
        loading = true;
        try {
            await Api.ready;
            if(!Api.can('dispatch_tasks'))return;
            const response = await Api.fetch('/api/dispatch/summary');
            if (response.ok) update((await Api.read(response)).pending_count);
        } catch { /* Keep the last known count and retry. */ }
        finally { loading = false; }
    };
    window.addEventListener('dispatch-count',event => update(event.detail));
    document.addEventListener('visibilitychange',refresh);
    refresh();
    setInterval(refresh,3000);
})();
