// Toolbar button: opens Org Narrator in a new tab for the Salesforce org of the current tab,
// on the object (and field) that tab shows, when it shows one.
const SALESFORCE_HOST = /\.(salesforce|force|salesforce-setup)\.com$/i;

/** The org's My Domain host (where its API lives) for a Salesforce tab, or null. */
async function apiHostOf(tabUrl) {
    let url;
    try {
        url = new URL(tabUrl);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' || !SALESFORCE_HOST.test(url.hostname)) return null;
    if (/\.my\.salesforce\.com$/i.test(url.hostname)) return url.hostname;
    const here = await chrome.cookies.get({ url: url.origin, name: 'sid' });
    if (!here) return null;
    const orgId = here.value.split('!')[0];
    const all = await chrome.cookies.getAll({ name: 'sid', secure: true });
    const match = all.find((c) => c.value.startsWith(`${orgId}!`) && /\.my\.salesforce\.com$/i.test(c.domain.replace(/^\./, '')));
    return match ? match.domain.replace(/^\./, '') : null;
}

/** c__ parameters for what the tab shows: a record, a list, or an object or field in Object Manager. */
function pageParams(tabUrl) {
    const out = {};
    let path;
    try {
        path = new URL(tabUrl).pathname;
    } catch {
        return out;
    }
    let m = path.match(/^\/lightning\/[ro]\/([A-Za-z0-9_]+)\//);
    if (m) out.c__object = m[1];
    m = path.match(/^\/lightning\/setup\/ObjectManager\/([A-Za-z0-9_]+)(?:\/FieldsAndRelationships\/([A-Za-z0-9_]+))?/);
    if (m) {
        if (/^01I/.test(m[1])) out.c__objectId = m[1];
        else out.c__object = m[1];
        if (m[2]) {
            if (/^00N/.test(m[2])) out.c__fieldId = m[2];
            else out.c__field = m[2];
        }
    }
    return out;
}

chrome.action.onClicked.addListener(async (tab) => {
    const params = new URLSearchParams();
    const host = tab && tab.url ? await apiHostOf(tab.url) : null;
    if (host) {
        params.set('host', host);
        for (const [k, v] of Object.entries(pageParams(tab.url))) params.set(k, v);
    }
    const query = params.toString();
    await chrome.tabs.create({
        url: chrome.runtime.getURL('app.html') + (query ? `?${query}` : ''),
        index: tab ? tab.index + 1 : undefined
    });
});
