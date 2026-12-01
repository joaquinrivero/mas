import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, classifyFragment } from '../content/copy-fragment-title.mjs';

const opts = { bucket: 'b', surface: 'ccd', accessToken: 'tok', apiKey: 'key', sleep: async () => {} };
const src = (id, path, title, fields = []) => ({ id, path, title, fields });
const base = '/content/dam/mas/ccd';

const sources = [
    src('s1', `${base}/en_US/card1`, 'Title 1', [{ name: 'variations', values: [`${base}/en_US/child`] }]),
    src('s2', `${base}/en_US/child`, 'Child'),
    src('s3', `${base}/en_US/pzn/group`, 'Group'),
    src('s4', `${base}/en_US/promotions/p1/card`, 'Promo'),
    src('s5', `${base}/en_US/empty`, ''),
];

function makeFetch({ folders = ['en_US', 'fr_FR', 'de_DE'], sourceList = sources, onCall } = {}) {
    const calls = [];
    const targets = {};
    const getTarget = (path) =>
        (targets[path] ??= { id: `t:${path}`, path, title: 'old', description: 'd', fields: [{ name: 'x' }] });
    globalThis.fetch = async (url, init = {}) => {
        const method = init.method ?? 'GET';
        const u = new URL(url);
        const res = (body, extra = {}) => ({
            ok: true,
            status: 200,
            headers: { get: () => 'etag1' },
            json: async () => body,
            ...extra,
        });
        const entry = { method, url: u.pathname + u.search, body: init.body && JSON.parse(init.body) };
        calls.push(entry);
        const override = onCall?.(entry);
        if (override) return override;
        if (u.pathname === '/bin/querybuilder.json') return res({ hits: folders.map((name) => ({ name })) });
        if (u.pathname.endsWith('/fragments/search')) return res({ items: sourceList });
        if (u.pathname.endsWith('/liveCopies')) {
            const id = u.searchParams.get('filterByResourceId');
            const s = sourceList.find((x) => x.id === id);
            const items = folders
                .filter((l) => l !== 'en_US')
                .map((l) => ({ liveCopyId: `lc:${l}:${id}`, rootPath: s.path.replace('/en_US/', `/${l}/`) }));
            return res({ items });
        }
        if (method === 'POST') return res({}, { status: 204 });
        if (method === 'PUT') {
            const t = Object.values(targets).find((x) => `/adobe/sites/cf/fragments/${x.id}` === u.pathname);
            t.title = entry.body.title;
            return res({});
        }
        if (u.pathname === '/adobe/sites/cf/fragments') return res({ items: [getTarget(u.searchParams.get('path'))] });
        const id = decodeURIComponent(u.pathname.split('/fragments/')[1]);
        return res(getTarget(id.replace(/^t:/, '')));
    };
    return calls;
}

const writes = (calls) => calls.filter((c) => c.method === 'POST' || c.method === 'PUT');
const silence = () => {
    const log = console.log;
    const error = console.error;
    console.log = () => {};
    console.error = () => {};
    return () => {
        console.log = log;
        console.error = error;
    };
};

test('classifyFragment labels each path type', () => {
    assert.equal(classifyFragment(`${base}/en_US/card`), 'base');
    assert.equal(classifyFragment(`${base}/en_US/card`, true), 'children-variation');
    assert.equal(classifyFragment(`${base}/en_US/pzn/card`), 'grouped-variation');
    assert.equal(classifyFragment(`${base}/en_US/promotions/p/card`), 'promo');
});

test('dry-run: no POST/PUT, one pair per target locale, en_US excluded, all types counted', async () => {
    const calls = makeFetch();
    const restore = silence();
    let result;
    try {
        result = await run(opts);
    } finally {
        restore();
    }
    assert.equal(writes(calls).length, 0);
    assert.equal(result.pairs.length, 4 * 2);
    assert.ok(result.pairs.every((p) => p.locale !== 'en_US'));
    assert.deepEqual(result.counts, { base: 1, 'children-variation': 1, 'grouped-variation': 1, promo: 1 });
});

test('source with empty title is skipped and its live copies are not listed', async () => {
    const calls = makeFetch();
    const restore = silence();
    try {
        await run(opts);
    } finally {
        restore();
    }
    assert.ok(!calls.some((c) => c.url.includes('filterByResourceId=s5')));
});

test('--apply: suspend, GET, PUT, resume; PUT body changes only the title', async () => {
    const calls = makeFetch({ folders: ['en_US', 'fr_FR'], sourceList: [sources[0]] });
    const restore = silence();
    let result;
    try {
        result = await run({ ...opts, apply: true });
    } finally {
        restore();
    }
    assert.equal(result.errors.length, 0);
    assert.equal(result.written, 1);
    const seq = writes(calls).map((c) => (c.method === 'PUT' ? 'PUT' : c.url.split('/').pop()));
    assert.deepEqual(seq, ['suspend', 'PUT', 'resume']);
    const put = calls.find((c) => c.method === 'PUT');
    assert.deepEqual(put.body, { title: 'Title 1', description: 'd', fields: [{ name: 'x' }] });
});

test('PUT 500: resume still runs and run reports failure', async () => {
    const calls = makeFetch({
        folders: ['en_US', 'fr_FR'],
        sourceList: [sources[0]],
        onCall: (c) => (c.method === 'PUT' ? { ok: false, status: 500, text: async () => 'boom' } : null),
    });
    const restore = silence();
    let result;
    try {
        result = await run({ ...opts, apply: true });
    } finally {
        restore();
    }
    assert.equal(result.errors.length, 1);
    assert.ok(calls.some((c) => c.url.endsWith('/resume')));
});

test('403 on locale folder preflight names surface and status', async () => {
    makeFetch({ onCall: () => ({ ok: false, status: 403, statusText: 'Forbidden' }) });
    await assert.rejects(() => run(opts), /ccd.*403/);
    await assert.rejects(() => run({ ...opts, surface: 'adobe-home' }), /adobe-home.*403/);
});

test('403 on suspend is a permission failure and stops further suspends', async () => {
    const calls = makeFetch({
        sourceList: [sources[0]],
        onCall: (c) => (c.url.endsWith('/suspend') ? { ok: false, status: 403, statusText: 'Forbidden' } : null),
    });
    const restore = silence();
    let result;
    try {
        result = await run({ ...opts, apply: true, concurrency: 1 });
    } finally {
        restore();
    }
    assert.ok(result.errors.some((e) => e.name === 'PermissionError' && /ccd.*403/.test(e.message)));
    assert.equal(calls.filter((c) => c.url.endsWith('/suspend')).length, 1);
});

test('transient 503 on suspend is retried; persistent 503 fails only that locale', async () => {
    let first = true;
    const calls = makeFetch({
        folders: ['en_US', 'fr_FR', 'de_DE'],
        sourceList: [sources[0]],
        onCall: (c) => {
            if (!c.url.endsWith('/suspend')) return null;
            if (c.url.includes('de_DE')) return { ok: false, status: 503, statusText: 'Unavailable' };
            if (first) {
                first = false;
                return { ok: false, status: 503, statusText: 'Unavailable' };
            }
            return null;
        },
    });
    const restore = silence();
    let result;
    try {
        result = await run({ ...opts, apply: true, concurrency: 1 });
    } finally {
        restore();
    }
    assert.equal(result.written, 1);
    assert.equal(result.errors.length, 1);
    assert.equal(calls.filter((c) => c.url.includes('de_DE') && c.url.endsWith('/suspend')).length, 3);
});

test('unsupported surface is rejected', async () => {
    await assert.rejects(() => run({ ...opts, surface: 'acom' }), /Unsupported surface/);
});
