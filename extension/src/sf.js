// Talks to one Salesforce org with the user's own browser session (the "sid" cookie of the org's
// My Domain). Every call runs as that user, so nobody sees more than Salesforce already shows them.
// Nothing goes anywhere except the org itself.

export const API = 'v62.0';

let conn = null; // { host, sid, orgId }

/** An error the LWC screens understand (they read e.body.message). */
export class SfError extends Error {
    constructor(message, extra = {}) {
        super(message);
        this.body = { message };
        Object.assign(this, extra);
    }
}

async function readSid(host) {
    const c = await chrome.cookies.get({ url: `https://${host}`, name: 'sid' });
    return c ? c.value : null;
}

/** Connects to the org at `host` (its My Domain, e.g. acme.my.salesforce.com). */
export async function connect(host) {
    if (!/^[a-z0-9.-]+\.(salesforce|force|salesforce-setup)\.com$/i.test(host || '')) {
        throw new SfError('That is not a Salesforce address.');
    }
    const sid = await readSid(host);
    if (!sid) throw new SfError(`You're not logged in to ${host} in this browser. Log in to Salesforce, then reload this tab.`);
    conn = { host, sid, orgId: sid.split('!')[0] };
    return conn;
}

export function connection() {
    if (!conn) throw new SfError('Not connected to an org.');
    return conn;
}

/** Orgs this browser is logged in to: one entry per org id, with its My Domain host. */
export async function loggedInOrgs() {
    const cookies = await chrome.cookies.getAll({ name: 'sid', secure: true });
    const byOrg = new Map();
    for (const c of cookies) {
        const host = c.domain.replace(/^\./, '');
        if (!/\.my\.salesforce\.com$/i.test(host)) continue;
        const orgId = c.value.split('!')[0];
        if (!byOrg.has(orgId)) byOrg.set(orgId, { orgId, host });
    }
    return [...byOrg.values()].sort((a, b) => a.host.localeCompare(b.host));
}

function messageOf(body, status) {
    if (Array.isArray(body) && body[0]) {
        return `${body[0].errorCode || 'Error'}: ${body[0].message || ''}`.trim();
    }
    if (body && body.message) return body.message;
    return `Salesforce answered ${status}.`;
}

/** One REST call. `path` starts with /services/... Retries once with a fresh cookie after a 401. */
export async function request(path, { method = 'GET', body, retried = false } = {}) {
    const c = connection();
    const res = await fetch(`https://${c.host}${path}`, {
        method,
        credentials: 'omit',
        headers: {
            Authorization: `Bearer ${c.sid}`,
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: body !== undefined ? JSON.stringify(body) : undefined
    });
    if (res.status === 401) {
        const fresh = await readSid(c.host);
        if (!retried && fresh && fresh !== c.sid) {
            c.sid = fresh;
            return request(path, { method, body, retried: true });
        }
        throw new SfError('Your Salesforce session has expired. Log in to Salesforce again, then reload this tab.', { status: 401 });
    }
    if (res.status === 204) return null;
    const text = await res.text();
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    } catch {
        json = null;
    }
    if (!res.ok) throw new SfError(messageOf(json, res.status), { status: res.status, errorCode: Array.isArray(json) && json[0] ? json[0].errorCode : undefined });
    return json;
}

/**
 * A SOQL query (REST, or Tooling with { tooling: true }). Follows nextRecordsUrl for up to
 * `maxPages` pages. Returns { records, totalSize, truncated }; records lose their "attributes".
 */
export async function query(soql, { tooling = false, maxPages = 50 } = {}) {
    let path = `/services/data/${API}/${tooling ? 'tooling/' : ''}query/?q=${encodeURIComponent(soql)}`;
    const records = [];
    let totalSize = 0;
    let truncated = false;
    for (let page = 0; path; page++) {
        if (page === maxPages) {
            truncated = true;
            break;
        }
        const body = await request(path);
        totalSize = body.totalSize;
        for (const r of body.records || []) records.push(clean(r));
        path = body.done ? null : body.nextRecordsUrl;
    }
    return { records, totalSize, truncated };
}

export async function rows(soql, opts) {
    return (await query(soql, opts)).records;
}

export function toolingRows(soql, maxPages = 5) {
    return rows(soql, { tooling: true, maxPages });
}

/** Drops "attributes" (also inside parent relationships). */
function clean(r) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return r;
    const out = {};
    for (const [k, v] of Object.entries(r)) {
        if (k === 'attributes') continue;
        out[k] = v && typeof v === 'object' && !Array.isArray(v) && v.attributes ? clean(v) : v;
    }
    return out;
}

/** A quoted SOQL string literal. */
export function lit(value) {
    return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** Checks an API name before it goes into query text (objects, fields, classes). */
export function apiName(value, what = 'name') {
    if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*$/.test(value)) {
        throw new SfError(`Not a valid ${what}: ${value}`);
    }
    return value;
}

// ---------- describe, cached for the page ----------

let globalPromise = null;
const describes = new Map();

export function globalDescribe() {
    if (!globalPromise) {
        globalPromise = request(`/services/data/${API}/sobjects/`).then((b) => {
            const map = new Map();
            for (const s of b.sobjects) map.set(s.name.toLowerCase(), s);
            return map;
        });
        globalPromise.catch(() => (globalPromise = null));
    }
    return globalPromise;
}

/** The object's describe, or null when it doesn't exist (or the user can't see it). */
export function describe(objectName) {
    const key = String(objectName).toLowerCase();
    if (!describes.has(key)) {
        const p = globalDescribe().then((g) => {
            const s = g.get(key);
            return s ? request(`/services/data/${API}/sobjects/${s.name}/describe/`) : null;
        });
        p.catch(() => describes.delete(key));
        describes.set(key, p);
    }
    return describes.get(key);
}

/** Apex-style type name ("STRING", "BOOLEAN", "INTEGER") from a REST describe type ("string", "int"). */
export function displayType(restType) {
    const t = String(restType || '').toUpperCase();
    return t === 'INT' ? 'INTEGER' : t;
}

/** Runs `worker(item)` over items, at most `limit` at a time, keeping the input order in the result. */
export async function mapLimit(items, limit, worker) {
    const out = new Array(items.length);
    let next = 0;
    async function lane() {
        while (next < items.length) {
            const i = next++;
            out[i] = await worker(items[i], i);
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
    return out;
}
