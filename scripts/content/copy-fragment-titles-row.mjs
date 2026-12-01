/**
 * Copies the metadata title of every en_US source fragment onto its ROW live copies,
 * for the explicitly named surfaces only (adobe-home, ccd). Covers base fragments,
 * PZN (children) variations, grouped variations and promotion project fragments,
 * since the source enumeration is recursive under /content/dam/mas/{surface}/{sourceLocale}.
 *
 * DRY-RUN BY DEFAULT — pass --apply to write. Source fragments are never written.
 *
 * Auth: author API needs an access token + api key, from the env or a .env file:
 *   MAS_ACCESS_TOKEN=<token>   # copy(adobeid.authorize()) from MAS Studio devtools
 *   MAS_API_KEY=mas-studio
 *
 * Usage:
 *   node copy-fragment-titles-row.mjs --surface adobe-home[,ccd] [--surface ccd] [--source-locale en_US] \
 *        [--bucket author-p22655-e59433] [--concurrency 4] [--apply]
 *
 * VERIFIED against sibling script repair-variations.mjs:
 *   GET  {cf}/{id}                                           read a fragment (title, fields, etag)
 *   PUT  {cf}/{id}                                           full-body update {title,description,fields} + If-Match
 *   GET  {lc}?filterByResourceId={sourceId}[&cursor&limit]   list live copies of a source
 *   POST {lc}/{liveCopyId}/suspend | .../resume              halt/restore inheritance (204)
 */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createHeaders, parseArgs, wait, listFolderFragments, ROOT_PATH } from './common.js';

// Load a .env (cwd, then repo root) — mirrors the REST Client {{$dotenv}} setup.
if (typeof process.loadEnvFile === 'function') {
    const here = dirname(fileURLToPath(import.meta.url));
    for (const envPath of [resolve(process.cwd(), '.env'), resolve(here, '../../.env')]) {
        if (existsSync(envPath)) {
            process.loadEnvFile(envPath);
            break;
        }
    }
}

const ALLOWED_SURFACES = ['adobe-home', 'ccd'];
const USAGE =
    'Usage: node copy-fragment-titles-row.mjs --surface <adobe-home|ccd>[,...] [--source-locale en_US] [--bucket author-p22655-e59433] [--concurrency 4] [--apply]';

// getFlag only returns the first occurrence, so scan argv for repeatable/comma-separated --surface.
function parseSurfaces(argv) {
    const args = argv.slice(2);
    const raw = [];
    args.forEach((arg, i) => {
        if (arg.startsWith('--surface=')) raw.push(arg.slice('--surface='.length));
        else if (arg === '--surface' && i < args.length - 1) raw.push(args[i + 1]);
    });
    return [
        ...new Set(
            raw
                .join(',')
                .split(',')
                .map((s) => s.trim().toLowerCase())
                .filter(Boolean),
        ),
    ];
}

const { getFlag, hasFlag } = parseArgs(process.argv);

const surfaces = parseSurfaces(process.argv);
const bucket = getFlag('--bucket') || 'author-p22655-e59433';
const sourceLocale = getFlag('--source-locale') || 'en_US';
const concurrency = Number(getFlag('--concurrency')) || 4;
const apply = hasFlag('--apply'); // dry-run unless --apply

const accessToken = process.env.MAS_ACCESS_TOKEN;
const apiKey = process.env.MAS_API_KEY;

const invalidSurfaces = surfaces.filter((s) => !ALLOWED_SURFACES.includes(s));
if (!surfaces.length || invalidSurfaces.length || !accessToken || !apiKey) {
    console.error(USAGE);
    if (!surfaces.length) console.error(`--surface is required. Allowed surfaces: ${ALLOWED_SURFACES.join(', ')}`);
    if (invalidSurfaces.length) {
        console.error(`Invalid surface: ${invalidSurfaces.join(', ')}. Allowed surfaces: ${ALLOWED_SURFACES.join(', ')}`);
    }
    if (!accessToken || !apiKey) console.error('Set MAS_ACCESS_TOKEN and MAS_API_KEY (e.g. in .env).');
    process.exit(1);
}

const baseUrl = `https://${bucket}.adobeaemcloud.com`;
const cf = `${baseUrl}/adobe/sites/cf/fragments`;
const lc = `${baseUrl}/adobe/liveCopies`;
const headers = createHeaders(accessToken, apiKey);
// bodyless POSTs (suspend/resume) 415 if a Content-Type is present
const bodylessHeaders = { Authorization: headers.Authorization, 'x-api-key': headers['x-api-key'] };

async function getFragmentById(id) {
    const response = await fetch(`${cf}/${id}`, { headers });
    if (!response.ok) throw new Error(`GET ${id} -> ${response.status} ${response.statusText}`);
    const fragment = await response.json();
    fragment.etag = response.headers.get('Etag') ?? fragment.etag;
    return fragment;
}

async function getFragmentByPath(path) {
    const params = new URLSearchParams({ path });
    const response = await fetch(`${cf}?${params}`, { headers });
    if (!response.ok) throw new Error(`GET path ${path} -> ${response.status} ${response.statusText}`);
    const { items } = await response.json();
    return items?.length ? items[0] : null;
}

// The metadata title is the fragment's top-level `title` property.
const readTitle = (fragment) => {
    const title = typeof fragment?.title === 'string' ? fragment.title.trim() : '';
    return title || null;
};

// Full-body update; only the title changes, description and fields pass through.
async function writeTitle(fragment, newTitle) {
    const response = await fetch(`${cf}/${fragment.id}`, {
        method: 'PUT',
        headers: { ...headers, 'If-Match': fragment.etag },
        body: JSON.stringify({ title: newTitle, description: fragment.description, fields: fragment.fields }),
    });
    if (!response.ok) throw new Error(`PUT ${fragment.id} -> ${response.status} ${await response.text().catch(() => '')}`);
    await wait(1000);
}

async function suspendLiveCopy(liveCopyId) {
    const response = await fetch(`${lc}/${liveCopyId}/suspend`, { method: 'POST', headers: bodylessHeaders });
    if (!response.ok) throw new Error(`suspend -> ${response.status} ${await response.text().catch(() => '')}`);
}

async function resumeLiveCopy(liveCopyId) {
    const response = await fetch(`${lc}/${liveCopyId}/resume`, { method: 'POST', headers: bodylessHeaders });
    if (!response.ok) throw new Error(`resume -> ${response.status} ${await response.text().catch(() => '')}`);
}

async function* listLiveCopies(sourceId) {
    let cursor = '';
    do {
        const params = new URLSearchParams({ filterByResourceId: sourceId, limit: '50' });
        if (cursor) params.set('cursor', cursor);
        const response = await fetch(`${lc}?${params}`, { headers });
        if (!response.ok) throw new Error(`list live copies -> ${response.status} ${response.statusText}`);
        const page = await response.json();
        for (const item of page.items ?? []) yield item;
        cursor = page.cursor ?? '';
        if (cursor) await wait(1000);
    } while (cursor);
}

const localeOf = (path, surface) => path.slice(`${ROOT_PATH}/${surface}/`.length).split('/')[0];

function kindOf(path, fragment) {
    if (path.includes('/promotions/')) return 'promo';
    if (path.includes('/pzn/')) return 'pzn';
    if (/grouped/i.test(path) || /grouped/i.test(fragment?.model?.path ?? '')) return 'grouped';
    return 'base';
}

async function processTarget(surface, source, sourceTitle, liveCopy, stats) {
    const rootPath = liveCopy.rootPath;
    const skip = (reason) => {
        stats.skipped++;
        console.log(`SKIP ${rootPath} reason=${reason}`);
    };

    if (!rootPath.startsWith(`${ROOT_PATH}/${surface}/`)) return skip('outside surface');
    if (rootPath.startsWith(`${ROOT_PATH}/${surface}/${sourceLocale}/`)) return skip('source locale, read-only');

    const locale = localeOf(rootPath, surface);
    try {
        const target = await getFragmentByPath(rootPath);
        if (!target) return skip('no fragment at rootPath');

        const oldTitle = target.title ?? null;
        if (oldTitle === sourceTitle) return skip('already equal');

        const kind = kindOf(rootPath, target);
        if (!apply) {
            stats.done++;
            console.log(
                `PLAN ${rootPath} locale=${locale} kind=${kind} old=${JSON.stringify(oldTitle)} new=${JSON.stringify(sourceTitle)}`,
            );
            return;
        }

        await suspendLiveCopy(liveCopy.liveCopyId);
        try {
            const unlocked = await getFragmentById(target.id); // fresh etag while suspended
            await writeTitle(unlocked, sourceTitle);
        } finally {
            await resumeLiveCopy(liveCopy.liveCopyId); // always restore inheritance
        }

        const after = (await getFragmentById(target.id)).title ?? null;
        if (after !== sourceTitle) {
            throw new Error(`MISMATCH after write: ${JSON.stringify(after)} != ${JSON.stringify(sourceTitle)}`);
        }
        stats.done++;
        console.log(
            `UPDATE ${rootPath} locale=${locale} kind=${kind} old=${JSON.stringify(oldTitle)} new=${JSON.stringify(sourceTitle)}`,
        );
    } catch (error) {
        stats.failed++;
        console.error(`FAIL ${rootPath} locale=${locale} reason=${error.message}`);
    }
}

async function pool(items, size, worker) {
    const queue = items.slice();
    const run = async () => {
        let item;
        while ((item = queue.shift()) !== undefined) await worker(item);
    };
    await Promise.all(Array.from({ length: Math.min(size, items.length) || 1 }, run));
}

async function processSource(surface, source, stats) {
    const sourceTitle = readTitle(source);
    if (!sourceTitle) {
        stats.skipped++;
        console.log(`SKIP ${source.path} reason=no metadata/title present`);
        return;
    }
    console.log(`SOURCE ${source.path} kind=${kindOf(source.path, source)} title=${JSON.stringify(sourceTitle)}`);
    try {
        const targets = [];
        for await (const liveCopy of listLiveCopies(source.id)) targets.push(liveCopy);
        await pool(targets, concurrency, (liveCopy) => processTarget(surface, source, sourceTitle, liveCopy, stats));
    } catch (error) {
        stats.failed++;
        console.error(`FAIL ${source.path} locale=${sourceLocale} reason=${error.message}`);
    }
}

async function run() {
    console.log(apply ? '--apply (writes enabled)' : 'DRY-RUN (no writes; pass --apply to write)');
    console.log(`Surfaces: ${surfaces.join(', ')}`);

    const total = { done: 0, skipped: 0, failed: 0 };
    const label = apply ? 'updated' : 'planned';
    for (const surface of surfaces) {
        const stats = { done: 0, skipped: 0, failed: 0 };
        const sourceRoot = `${ROOT_PATH}/${surface}/${sourceLocale}`;
        const sources = (await listFolderFragments(baseUrl, headers, sourceRoot)).filter((f) =>
            f.path?.startsWith(`${sourceRoot}/`),
        );
        console.log(`\n[${surface}] ${sources.length} source fragments under ${sourceRoot}`);
        for (const source of sources) await processSource(surface, source, stats);
        console.log(`[${surface}] ${label}=${stats.done} skipped=${stats.skipped} failed=${stats.failed}`);
        for (const key of Object.keys(total)) total[key] += stats[key];
    }
    console.log(`\nTotal: ${label}=${total.done} skipped=${total.skipped} failed=${total.failed}`);
    if (total.failed) process.exit(1);
}

run().catch((error) => {
    console.error(error.message ?? error);
    process.exit(1);
});
