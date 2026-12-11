import test from 'node:test';
import assert from 'node:assert/strict';
import { handleClipBookmark } from '../workers/src/garden/garden-resources.js';
import { isPrivateOrReservedIp, runWebTool } from '../workers/src/agent/agent-web.js';

function makeJsonRequest(body) {
    return new Request('https://chillin.example/api/bookmarks/clip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
    });
}

test('Knowledge Base - handleClipBookmark rejects missing URL and SSRF/private URLs', async () => {
    const emptyRes = await handleClipBookmark(makeJsonRequest({}), {});
    assert.equal(emptyRes.status, 400);

    for (const badUrl of [
        'http://example.com/post',
        'https://127.0.0.1/secret',
        'https://169.254.169.254/latest/meta-data',
        'https://localhost/admin',
    ]) {
        const res = await handleClipBookmark(makeJsonRequest({ url: badUrl, title: 'test' }), {});
        assert.equal(res.status, 400, `Expected 400 for blocked URL: ${badUrl}`);
    }
});

test('Knowledge Base - handleClipBookmark sanitizes title link injection and falls back cleanly without LLM', async () => {
    const fakeFetch = async () => new Response(
        '<html><head><title>Article</title></head><body><article><p>Cloudflare D1 FTS5 知识检索实战正文。</p></article></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
    const fakeDns = async () => [{ address: '93.184.216.34', family: 4 }];

    const res = await handleClipBookmark(
        makeJsonRequest({
            url: 'https://example.com/article',
            title: '恶意标题](https://evil.example)\n# 注入',
        }),
        {},
        { fetchImpl: fakeFetch, lookup: fakeDns }
    );
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    assert.equal(data.ok, true);
    assert.doesNotMatch(data.title, /[\[\]()\r\n]/);
    assert.match(data.content, /^> 来源：\[[^\]]+\]\(https:\/\/example\.com\/article\)/);
    assert.match(data.content, /Cloudflare D1 FTS5 知识检索实战正文/);
});

test('Knowledge Base - agent-web blocks Teredo/NAT64 IPv6, redirect-to-private SSRF, and binary MIME', async () => {
    assert.equal(isPrivateOrReservedIp('2001:0000:4136:e378:8000:63bf:3fff:fdd2'), true);
    assert.equal(isPrivateOrReservedIp('64:ff9b:1::1'), true);

    const fakeDns = async () => [{ address: '93.184.216.34', family: 4 }];
    const redirectRes = await runWebTool({}, 'fetch_url', { url: 'https://example.com/start' }, {
        lookup: fakeDns,
        fetchImpl: async () => new Response('', { status: 302, headers: { Location: 'https://127.0.0.1/admin' } }),
    });
    assert.equal(redirectRes.ok, false);

    const binRes = await runWebTool({}, 'fetch_url', { url: 'https://example.com/bin' }, {
        lookup: fakeDns,
        fetchImpl: async () => new Response('binary', { status: 200, headers: { 'Content-Type': 'application/octet-stream' } }),
    });
    assert.equal(binRes.ok, false);
});
