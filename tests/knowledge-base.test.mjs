import test from 'node:test';
import assert from 'node:assert/strict';
import { handleClipBookmark } from '../workers/src/garden-resources.js';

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
