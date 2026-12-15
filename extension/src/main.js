// The extension page: connects to the org with the browser's own Salesforce login, then shows the
// same Org Narrator screens as the Salesforce app.
import { createElement } from 'lwc';
import OrgNarrator from 'c/orgNarrator';
import { connect, connection, lit, loggedInOrgs, rows } from './sf.js';

const root = document.getElementById('root');

function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function card(inner) {
    root.innerHTML = `<div class="pick"><div class="pick__brand"><img src="icons/icon48.png" alt=""><h1>Org Narrator</h1></div>${inner}</div>`;
}

async function showOrgPicker(message) {
    const orgs = await loggedInOrgs().catch(() => []);
    const list = orgs.length
        ? `<p>Choose an org you're logged in to in this browser:</p><ul>${orgs
            .map((o) => `<li><a class="org" href="app.html?host=${encodeURIComponent(o.host)}">${esc(o.host)}</a></li>`)
            .join('')}</ul>`
        : '<p>Log in to Salesforce in this browser, then click the Org Narrator button in the toolbar while a Salesforce tab is open.</p>';
    card(`${message ? `<p class="error">${esc(message)}</p>` : ''}${list}
        <p>Org Narrator reads your org with your own login, so it shows only what your access allows. Nothing is sent anywhere except your org.</p>`);
}

/** Object Manager links carry ids (01I… object, 00N… field): turn them into API names for the screens. */
async function resolveIds(params) {
    const objectId = params.get('c__objectId');
    const fieldId = params.get('c__fieldId');
    if (objectId && /^01I[A-Za-z0-9]{12,15}$/.test(objectId)) {
        const found = await rows(`SELECT QualifiedApiName FROM EntityDefinition WHERE DurableId = ${lit(objectId.slice(0, 15))} LIMIT 1`).catch(() => []);
        if (found.length) params.set('c__object', found[0].QualifiedApiName);
    }
    const object = params.get('c__object');
    if (object && fieldId && /^00N[A-Za-z0-9]{12,15}$/.test(fieldId) && /^[A-Za-z0-9_]+$/.test(object)) {
        const defs = await rows(`SELECT QualifiedApiName, DurableId FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = ${lit(object)}`).catch(() => []);
        const hit = defs.find((d) => d.DurableId && d.DurableId.split('.')[1] && d.DurableId.split('.')[1].slice(0, 15) === fieldId.slice(0, 15));
        if (hit) params.set('c__field', hit.QualifiedApiName);
    }
    params.delete('c__objectId');
    params.delete('c__fieldId');
    history.replaceState(null, '', `app.html?${params}`);
}

/** Links inside the screens are Salesforce paths ("/lightning/r/Report/…"): open them in the org. */
function routeLinks() {
    document.addEventListener('click', (event) => {
        const a = event.composedPath().find((n) => n && n.tagName === 'A');
        const href = a && a.getAttribute('href');
        if (!href || !href.startsWith('/')) return;
        event.preventDefault();
        const { host } = connection();
        if (href.startsWith('/lightning/n/Org_Narrator')) {
            const params = new URL(href, 'https://x').searchParams;
            params.set('host', host);
            window.open(`app.html?${params}`, '_blank', 'noopener');
        } else {
            window.open(`https://${host}${href}`, '_blank', 'noopener');
        }
    }, true);
}

async function start() {
    const params = new URLSearchParams(window.location.search);
    const host = params.get('host');
    if (!host) {
        await showOrgPicker();
        return;
    }
    try {
        await connect(host);
    } catch (e) {
        await showOrgPicker(e.message);
        return;
    }
    await resolveIds(params);
    document.getElementById('bar-org').textContent = `Connected to ${host} as you`;
    const open = document.getElementById('bar-open');
    open.href = `https://${host}/lightning/page/home`;
    document.getElementById('bar').hidden = false;
    document.title = `Org Narrator · ${host.split('.')[0]}`;
    routeLinks();
    root.replaceChildren(createElement('c-org-narrator', { is: OrgNarrator }));
}

start();
