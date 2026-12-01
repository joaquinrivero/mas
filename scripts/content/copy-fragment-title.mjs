/**
 * Copies the fragment title (the AEM top-level `title`, "Fragment title" in Studio) of every
 * en_US fragment to its ROW locale live copies, for the surfaces whose rollout is still pending
 * (adobe-home, ccd). Covers base fragments, children variations, grouped variations and promo
 * project fragments. For each pair it suspends the live copy, PUTs the title, then resumes it.
 *
 * DRY-RUN BY DEFAULT — pass --apply to write. Listing live copies per source is paginated and
 * slow on 38+ locales; use --locale to scope a first run.
 *
 * Auth: author API needs an access token + api key, from the env or a .env file:
 *   MAS_ACCESS_TOKEN=<token>   # copy(adobeid.authorize()) from MAS Studio devtools
 *   MAS_API_KEY=mas-studio
 *
 * Usage:
 *   node copy-fragment-title.mjs --surface <adobe-home|ccd> [--bucket author-p22655-e59433] [--locale fr_FR] \
 *        [--concurrency 4] [--apply]
 *
 *   GET  {cf}/search?query=...                               list fragments of a folder
 *   GET  {cf}/{id} | {cf}?path={path}                        read a fragment (etag)
 *   PUT  {cf}/{id}                                           full-body update + If-Match
 *   GET  {lc}?filterByResourceId={sourceId}[&cursor&limit]   list live copies of a source
 *   POST {lc}/{liveCopyId}/suspend | .../resume              halt/restore inheritance
 *
 * NOTE: AEM refuses a write to a still-inherited field ("locked by live relationship").
 */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
    ROOT_PATH,
    createHeaders,
    getValidLocaleCodes,
    listFolderFragments,
    listLocaleFolders,
    parseArgs,
    wait,
} from './common.js';

export const SUPPORTED_SURFACES = ['adobe-home', 'ccd'];
const SOURCE_LOCALE = 'en_US';
const RETRYABLE_STATUSES = [502, 503, 504];
const SUSPEND_ATTEMPTS = 3;

export const FRAGMENT_TYPES = ['base', 'children-variation', 'grouped-variation', 'promo'];

export class PermissionError extends Error {
    constructor(surface, status) {
        super(
            `Permission denied for surface '${surface}' (HTTP ${status}) — the service account needs read/write access on ${ROOT_PATH}/${surface}; re-run once access is granted.`,
        );
        this.name = 'PermissionError';
    }
}

// Path rules copied from studio (isPromoVariationPath, Fragment.isGroupedVariationPath).
export function classifyFragment(path, referencedAsVariation = false) {
    if (/^\/content\/dam\/mas\/[^/]+\/[^/]+\/promotions\//.test(path)) return 'promo';
    if (path.includes('/pzn/')) return 'grouped-variation';
    if (referencedAsVariation) return 'children-variation';
    return 'base';
}

const isPermissionStatus = (status) => status === 401 || status === 403;

export async function run({
    bucket = 'author-p22655-e59433',
    surface,
    apply = false,
    localeFilter = null,
    concurrency = 4,
    accessToken,
    apiKey,
    sleep = wait,
}) {
    if (!SUPPORTED_SURFACES.includes(surface)) {
        throw new Error(`Unsupported surface '${surface}'. Supported: ${SUPPORTED_SURFACES.join(', ')}`);
    }

    const baseUrl = `https://${bucket}.adobeaemcloud.com`;
    const cf = `${baseUrl}/adobe/sites/cf/fragments`;
    const lc = `${baseUrl}/adobe/liveCopies`;
    const headers = createHeaders(accessToken, apiKey);
    // bodyless POSTs (suspend/resume) 415 if a Content-Type is present
    const bodylessHeaders = { Authorization: headers.Authorization, 'x-api-key': headers['x-api-key'] };

    let permissionError = null;
    const checkStatus = (response, what) => {
        if (isPermissionStatus(response.status)) {
            permissionError ??= new PermissionError(surface, response.status);
            throw permissionError;
        }
        if (!response.ok) throw new Error(`${what} -> ${response.status} ${response.statusText ?? ''}`.trim());
    };

    async function getFragmentById(id) {
        const response = await fetch(`${cf}/${id}`, { headers });
        checkStatus(response, `GET ${id}`);
        const fragment = await response.json();
        fragment.etag = response.headers?.get('Etag') ?? fragment.etag;
        return fragment;
    }

    async function getFragmentByPath(path) {
        const response = await fetch(`${cf}?${new URLSearchParams({ path })}`, { headers });
        checkStatus(response, `GET path ${path}`);
        const { items } = await response.json();
        return items?.length ? items[0] : null;
    }

    async function listLiveCopies(sourceId) {
        const items = [];
        let cursor = '';
        do {
            const params = new URLSearchParams({ filterByResourceId: sourceId, limit: '50' });
            if (cursor) params.set('cursor', cursor);
            const response = await fetch(`${lc}?${params}`, { headers });
            checkStatus(response, `list live copies of ${sourceId}`);
            const page = await response.json();
            items.push(...(page.items ?? []));
            cursor = page.cursor ?? '';
            if (cursor) await sleep(1000);
        } while (cursor);
        return items;
    }

    async function suspendLiveCopy(liveCopyId) {
        for (let attempt = 1; ; attempt++) {
            const response = await fetch(`${lc}/${liveCopyId}/suspend`, { method: 'POST', headers: bodylessHeaders });
            if (response.ok) return;
            if (RETRYABLE_STATUSES.includes(response.status) && attempt < SUSPEND_ATTEMPTS) {
                await sleep(1000 * attempt);
                continue;
            }
            checkStatus(response, 'suspend');
        }
    }

    async function resumeLiveCopy(liveCopyId) {
        const response = await fetch(`${lc}/${liveCopyId}/resume`, { method: 'POST', headers: bodylessHeaders });
        checkStatus(response, 'resume');
    }

    // Only the title changes; description and fields are sent back as read.
    async function writeTitle(target, title) {
        const response = await fetch(`${cf}/${target.id}`, {
            method: 'PUT',
            headers: { ...headers, 'If-Match': target.etag },
            body: JSON.stringify({ title, description: target.description, fields: target.fields }),
        });
        if (isPermissionStatus(response.status)) checkStatus(response, `PUT ${target.id}`);
        if (!response.ok) throw new Error(`PUT ${target.id} -> ${response.status} ${await response.text().catch(() => '')}`);
        await sleep(1000);
    }

    async function pool(items, size, worker) {
        const queue = items.slice();
        const errors = [];
        const work = async () => {
            let item;
            while ((item = queue.shift()) !== undefined) {
                if (permissionError) return; // stop starting new writes; started pairs still resume
                try {
                    await worker(item);
                } catch (error) {
                    if (!errors.includes(error)) errors.push(error);
                    console.error(`  - ${error.message}`);
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(size, items.length) || 1 }, work));
        return errors;
    }

    console.log(`[${surface}] ${apply ? '--apply (writes enabled)' : 'DRY-RUN (no writes; pass --apply to write)'}`);

    let folders;
    try {
        folders = await listLocaleFolders(baseUrl, headers, surface);
    } catch (error) {
        const status = /: (401|403) /.exec(error.message)?.[1];
        if (status) throw new PermissionError(surface, Number(status));
        throw error;
    }
    const validCodes = getValidLocaleCodes(surface);
    const targetLocales = folders
        .map(({ name }) => name)
        .filter((name) => name !== SOURCE_LOCALE && validCodes.has(name) && (!localeFilter || name === localeFilter));
    if (!targetLocales.length) throw new Error(`No target locale folders found for surface '${surface}'`);

    const sources = await listFolderFragments(baseUrl, headers, `${ROOT_PATH}/${surface}/${SOURCE_LOCALE}`);
    const referenced = new Set();
    for (const fragment of sources) {
        for (const field of fragment.fields ?? []) {
            if (field.name === 'variations') field.values?.forEach((value) => referenced.add(value));
        }
    }

    const stats = { written: 0, skipped: 0, failed: 0, counts: Object.fromEntries(FRAGMENT_TYPES.map((t) => [t, 0])) };
    const withTitle = [];
    for (const source of sources) {
        if (!source.title?.trim()) {
            console.log(`[${surface}] SKIP: empty title ${source.path}`);
            stats.skipped++;
            continue;
        }
        const type = classifyFragment(source.path, referenced.has(source.path) || referenced.has(source.id));
        stats.counts[type]++;
        withTitle.push({ source, type });
    }

    const pairs = [];
    const listErrors = await pool(withTitle, concurrency, async ({ source, type }) => {
        for (const liveCopy of await listLiveCopies(source.id)) {
            const locale = targetLocales.find((l) => liveCopy.rootPath?.startsWith(`${ROOT_PATH}/${surface}/${l}/`));
            if (locale) pairs.push({ source, type, locale, liveCopy });
        }
    });

    async function processPair({ source, type, locale, liveCopy }) {
        const label = `[${surface}][${type}] ${SOURCE_LOCALE} ${source.path} "${source.title}" -> ${locale} ${liveCopy.rootPath}`;
        const target = await getFragmentByPath(liveCopy.rootPath);
        if (!target) {
            console.log(`${label} SKIP: no fragment at rootPath`);
            stats.skipped++;
            return;
        }
        if (target.title === source.title) {
            console.log(`${label} already in sync`);
            stats.skipped++;
            return;
        }
        if (!apply) {
            console.log(label);
            return;
        }

        await suspendLiveCopy(liveCopy.liveCopyId);
        try {
            const unlocked = await getFragmentById(target.id); // fresh etag while suspended
            await writeTitle(unlocked, source.title);
        } finally {
            try {
                await resumeLiveCopy(liveCopy.liveCopyId);
            } catch (error) {
                console.error(`LEFT SUSPENDED liveCopyId=${liveCopy.liveCopyId} ${liveCopy.rootPath}`);
                throw error;
            }
        }

        const after = await getFragmentById(target.id);
        if (after.title !== source.title) {
            throw new Error(`${label} MISMATCH after write: "${after.title}" != "${source.title}"`);
        }
        console.log(`${label} OK`);
        stats.written++;
    }

    const pairErrors = await pool(pairs, concurrency, processPair);
    const errors = [...new Set([...listErrors, ...pairErrors])];
    stats.failed = errors.length;

    console.log(`\n[${surface}] Fragment types: ${FRAGMENT_TYPES.map((t) => `${t}=${stats.counts[t]}`).join(', ')}`);
    console.log(`[${surface}] Pairs: ${pairs.length}`);
    console.log(`[${surface}] Done. written=${stats.written} skipped=${stats.skipped} failed=${stats.failed}`);
    return { ...stats, pairs, errors };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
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

    const { getFlag, hasFlag } = parseArgs(process.argv);
    const surface = getFlag('--surface');
    const accessToken = process.env.MAS_ACCESS_TOKEN;
    const apiKey = process.env.MAS_API_KEY;

    if (!SUPPORTED_SURFACES.includes(surface) || !accessToken || !apiKey) {
        console.error(
            `Usage: node copy-fragment-title.mjs --surface <${SUPPORTED_SURFACES.join('|')}> [--bucket author-p22655-e59433] [--locale <code>] [--concurrency 4] [--apply]`,
        );
        console.error('Set MAS_ACCESS_TOKEN and MAS_API_KEY (e.g. in .env).');
        process.exit(1);
    }

    run({
        bucket: getFlag('--bucket') || undefined,
        surface,
        apply: hasFlag('--apply'),
        localeFilter: getFlag('--locale'),
        concurrency: Number(getFlag('--concurrency')) || 4,
        accessToken,
        apiKey,
    })
        .then(({ errors }) => {
            if (errors.length) process.exit(1);
        })
        .catch((error) => {
            console.error(error.message ?? error);
            process.exit(1);
        });
}
