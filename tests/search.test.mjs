import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Node.js test environment mock for browser globals
if (typeof globalThis.window === 'undefined') {
    globalThis.window = globalThis;
}
if (typeof globalThis.localStorage === 'undefined') {
    const store = new Map();
    globalThis.localStorage = {
        getItem: (k) => store.get(k) || null,
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
        clear: () => store.clear()
    };
}
// feeds.js 的模块图会经 api.js → auth.js 读到 window.location（配置解析），缺了会抛 protocol of undefined
if (typeof globalThis.location === 'undefined') {
    globalThis.location = { protocol: 'https:', hostname: 'chillin.local', host: 'chillin.local', origin: 'https://chillin.local', href: 'https://chillin.local/' };
}
if (typeof globalThis.navigator === 'undefined') {
    globalThis.navigator = { onLine: true, userAgent: 'node-test', serviceWorker: null };
}
if (typeof globalThis.document === 'undefined') {
    globalThis.document = {
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {}
    };
}

const { highlightMatches } = await import('../public/js/search.js');

test('Search - highlightMatches wraps matched keywords in mark tags', () => {
    const raw = '在数字花园中探索算法与深度学习的奥秘';
    const highlighted = highlightMatches(raw, '算法');
    assert.strictEqual(
        highlighted,
        '在数字花园中探索<mark class="search-highlight">算法</mark>与深度学习的奥秘'
    );
});

test('Search - highlightMatches performs case-insensitive matching and escapes HTML', () => {
    const raw = 'Learn JavaScript & <script>alert(1)</script>';
    const highlighted = highlightMatches(raw, 'javascript');
    assert.strictEqual(
        highlighted,
        'Learn <mark class="search-highlight">JavaScript</mark> &amp; &lt;script&gt;alert(1)&lt;/script&gt;'
    );
});

test('Search - highlightMatches handles empty query or text gracefully', () => {
    assert.strictEqual(highlightMatches('', 'test'), '');
    assert.strictEqual(highlightMatches('Hello World', ''), 'Hello World');
    assert.strictEqual(highlightMatches(null, 'test'), '');
});

// 说明：这两条用例放在 search 套件里，是因为它已经搭好了 localStorage / document 的浏览器 mock，
// 而 feeds.js 的模块图（state.js / api.js）在导入期就会读 localStorage。
test('Feeds - 紧凑行判定（A1）与自动续载兜底（B2）', async () => {
    const feeds = await import('../public/js/feeds.js');
    assert.equal(typeof feeds.shouldRenderCompactFeed, 'function', 'feeds.js 必须导出 shouldRenderCompactFeed（注意：整个 feeds.js 写在 initFeeds 函数体里，函数体内 export 会让整份模块解析失败）');
    // 纯文字短碎片 → 紧凑
    assert.equal(feeds.shouldRenderCompactFeed({ content: '吃饭' }, '', '吃饭'), true);
    assert.equal(feeds.shouldRenderCompactFeed({ content: 'x' }, '', '一'.repeat(60)), true, '恰好 60 字仍算紧凑');
    assert.equal(feeds.shouldRenderCompactFeed({ content: 'x' }, '', '一'.repeat(61)), false, '超过 60 字保持原密度');
    assert.equal(feeds.shouldRenderCompactFeed({ content: 'x', media_url: 'https://x/y.png' }, '', 'x'), false, '带图的卡片必须保持原密度');
    assert.equal(feeds.shouldRenderCompactFeed({ content: 'x' }, '<div class="rich-link-card"></div>', 'x'), false, '带链接速览的卡片必须保持原密度');
    assert.equal(feeds.shouldRenderCompactFeed({ content: 'x' }, '', '   '), true, '空白正文按 0 字算');
    const src = (await import('node:fs')).readFileSync(new URL('../public/js/feeds.js', import.meta.url), 'utf8');
    assert.match(src, /new IntersectionObserver\([\s\S]*?\{ rootMargin: '600px 0px' \}/, '自动续载必须在哨兵进入视口前 600px 就预取，否则滚到底会看到空白等待');
    assert.match(src, /if \(typeof IntersectionObserver !== 'function'\) return;/, '必须保留无 IntersectionObserver 时的兜底（不 return 的话旧浏览器会抛错、整个列表渲染不出来）');
    assert.match(src, /more\.addEventListener\('click', loadMoreFeeds\)/, '兜底按钮必须仍然可点（loadMoreFeeds 同时服务观察器与手动点击）');
});

test('Search - 跳转失联修复（C3）：分页列表之外的条目必须先扩渲染窗口', async () => {
    // 背景：随手记首屏只渲染 100 条，搜索命中的条目若在窗口之外，
    // 旧的 document.querySelector(selector) 什么也查不到，于是「点了搜索结果是静默什么都不发生」。
    const fs = await import('node:fs');
    const search = fs.readFileSync(new URL('../public/js/search.js', import.meta.url), 'utf8');
    const feeds = fs.readFileSync(new URL('../public/js/feeds.js', import.meta.url), 'utf8');
    assert.match(search, /actions\.ensureNoteRendered\(selector\)/, 'jumpToElement 查不到元素时必须先问笔记列表要渲染窗口');
    assert.match(search, /actions\.ensureItemRendered\(selector\)/, 'jumpToElement 也要继续兼容随手记的 ensureItemRendered');
    assert.match(search, /if \(ensured\) el = document\.querySelector\(selector\)/, '扩窗口后必须重新查询一次选择器（否则拿到的是旧 DOM 的 null）');
    assert.match(feeds, /actions\.ensureItemRendered = ensureFeedRendered/, 'feeds.js 必须把 ensureFeedRendered 注册进 actions 注册表');
    assert.match(feeds, /feedsVisibleCount = Math\.ceil\(\(index \+ 1\) \/ FEEDS_PAGE_SIZE\) \* FEEDS_PAGE_SIZE/, '扩窗口必须按整页对齐（否则数目零散、状态难以推理）');
    assert.match(fs.readFileSync(new URL('../public/js/actions.js', import.meta.url), 'utf8'), /ensureItemRendered: null/, 'actions.js 注册表必须声明 ensureItemRendered 占位');
});

test('Timeline - 年/月过滤只认合法日期，且月份必须依附年份', async () => {
    const { parseYearMonth, filterItemsByYearMonth, decodeCssEscapedId } = await import('../public/js/utils.js');
    assert.equal(decodeCssEscapedId('\\34 '), '4', 'CSS.escape("4") 的结果必须还原为 4，否则搜索跳转找不到记录');
    assert.equal(decodeCssEscapedId('abc'), 'abc');
    assert.deepEqual(parseYearMonth('2026-10-27 09:00:00'), { year: '2026', month: '10' });
    assert.deepEqual(parseYearMonth('2026-01-01'), { year: '2026', month: '01' });
    assert.deepEqual(parseYearMonth('2026年11月19日'), { year: '2026', month: '11' });
    assert.deepEqual(parseYearMonth('2026年3月5日'), { year: '2026', month: '03' });
    assert.equal(parseYearMonth('2026-13-01'), null, '13 月必须判非法');
    assert.equal(parseYearMonth('not-a-date'), null);
    assert.equal(parseYearMonth(''), null);

    const items = [
        { id: 1, date: '2026-10-01' },
        { id: 2, date: '2026-10-27 09:00:00' },
        { id: 3, date: '2026-09-30' },
        { id: 4, date: '2025-10-01' },
        { id: 5, date: '没有日期' },
    ];
    const getDate = (item) => item.date;
    assert.deepEqual(filterItemsByYearMonth(items, getDate).map((x) => x.id), [1, 2, 3, 4, 5], '全部时间不过滤任何条目');
    assert.deepEqual(filterItemsByYearMonth(items, getDate, '2026', 'all').map((x) => x.id), [1, 2, 3]);
    assert.deepEqual(filterItemsByYearMonth(items, getDate, '2026', '10').map((x) => x.id), [1, 2]);
    assert.deepEqual(filterItemsByYearMonth(items, getDate, '2025', '10').map((x) => x.id), [4]);
    assert.deepEqual(filterItemsByYearMonth(items, getDate, 'all', '10').map((x) => x.id), [], '只选月份不选年份时不能越过年份语义');
    assert.deepEqual(filterItemsByYearMonth([], getDate, '2026').map((x) => x.id), []);
});

test('Timeline - 周记/随手记筛选条接线，筛选变化会复位分页窗口', async () => {
    const fs = await import('node:fs');
    const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    const weeklies = fs.readFileSync(new URL('../public/js/weeklies.js', import.meta.url), 'utf8');
    const feeds = fs.readFileSync(new URL('../public/js/feeds.js', import.meta.url), 'utf8');
    const search = fs.readFileSync(new URL('../public/js/search.js', import.meta.url), 'utf8');
    const actions = fs.readFileSync(new URL('../public/js/actions.js', import.meta.url), 'utf8');
    const sync = fs.readFileSync(new URL('../public/js/sync.js', import.meta.url), 'utf8');
    const echo = fs.readFileSync(new URL('../public/js/echo-ai.js', import.meta.url), 'utf8');
    const bookmarks = fs.readFileSync(new URL('../public/js/bookmarks.js', import.meta.url), 'utf8');

    assert.match(html, /id="weekly-date-filter"/, '周记必须有独立的年/月筛选条');
    assert.match(html, /id="weekly-load-more-container"/, '周记的加载更多必须有独立的整宽容器，不能被多列画廊切开');
    assert.match(weeklies, /WEEKLY_PAGE_SIZE = 60/, '周记首屏应只渲染一批，而不是全量');
    assert.match(weeklies, /weeklyLoadMoreContainer/, '加载更多按钮要挂到独立容器');
    assert.match(sync, /PULL_PAGE_SIZE = 100/, '聚合拉取必须有明确的每页上限');
    assert.match(sync, /cursor_' \+ spec\.resource/, '客户端必须把服务端游标带回下一页');
    assert.match(sync, /cursors\[spec.resource\] = 'done'/, '已完成的资源要标记 done，避免下一页从头重复拉');
    assert.match(html, /id="feeds-date-filter"/, '随手记必须有独立的年/月筛选条');
    assert.match(weeklies, /mountDateFilter\(document\.getElementById\('weekly-date-filter'\)/, '周记筛选条必须接到共享过滤器');
    assert.match(weeklies, /weeklyFilter\?\.update\(state\.database\)/, '每次渲染都要把最新数据交给筛选器重建年份计数');
    assert.match(feeds, /mountDateFilter\(document\.getElementById\('feeds-date-filter'\)/, '随手记筛选条必须接到共享过滤器');
    assert.match(feeds, /feedsVisibleCount = FEEDS_PAGE_SIZE;\n\s*renderFeeds\(\);/, '切换年月后必须复位到首屏 100 条，避免沿用旧窗口');
    assert.match(feeds, /filterChanged/, '搜索跳转遇到被筛选藏起来的条目时要先复位筛选再重查');
    assert.match(search, /ensureWeeklyRendered/, '周记被年月筛选后，搜索跳转仍必须能展开目标');
    assert.match(search, /actions\.ensureBookmarkRendered/, '收藏落在 100 条分页外时，搜索跳转也要先扩窗');
    assert.match(actions, /ensureWeeklyRendered: null/, 'actions 注册表必须声明周记的扩窗口占位');
    assert.match(echo, /actions\.ensureItemRendered/, 'AI 回响跳到随手记前，必须先让分页列表把目标纳入窗口');
    assert.match(echo, /actions\.ensureBookmarkRendered/, 'AI 回响跳到收藏前，必须先让收藏分页把目标纳入窗口');
    assert.match(echo, /revealSourceCard/, '跳转后的滚动与高亮必须共用同一套兜底');
    assert.match(bookmarks, /actions\.ensureBookmarkRendered = ensureBookmarkRendered/, 'bookmarks.js 必须注册收藏列表的扩窗口能力');
    assert.match(actions, /ensureBookmarkRendered: null/, 'actions 注册表必须声明收藏扩窗口占位');
});

test('Search - 输入防抖 120ms，Enter 立即 flush', () => {
    const src = fs.readFileSync(path.join(root, 'public/js/search.js'), 'utf8');
    assert.match(src, /const SEARCH_DEBOUNCE_MS = 120;/, '搜索防抖必须有一个明确的毫秒常量');
    assert.match(src, /clearTimeout\(searchDebounceTimer\)/, '连续输入必须取消上一次定时器');
    assert.match(src, /searchDebounceTimer = setTimeout\(/, '输入应走 setTimeout，而不是每个按键同步全量扫描');
    assert.match(src, /if \(searchDebounceTimer\) \{[\s\S]*?renderGlobalSearchResults/, 'Enter 必须先 flush 挂起的搜索，否则会选中上一条结果');
});

test('Search - 支持初始查询参数并挂载到 actions 注册表供标签快速检索', () => {
    const searchSrc = fs.readFileSync(path.join(root, 'public/js/search.js'), 'utf8');
    const actionsSrc = fs.readFileSync(path.join(root, 'public/js/actions.js'), 'utf8');
    const appSrc = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    assert.match(searchSrc, /openGlobalSearch\(initialQuery = ''\)/, 'openGlobalSearch 应支持带入初始 query');
    assert.match(searchSrc, /actions\.openGlobalSearch = openGlobalSearch/, 'search.js 应将 openGlobalSearch 注册到 actions');
    assert.match(actionsSrc, /openGlobalSearch: null/, 'actions 注册表应声明 openGlobalSearch 占位');
    assert.match(appSrc, /actions\.openGlobalSearch\(tag\)/, 'app.js 应委托标签点击触发全局搜索');
});

test('Feeds - 待办 Markdown 一键点选与今日闭环渲染（Interactive Checkbox）', async () => {
    const { renderFeedContentHtml } = await import('../public/js/feeds.js');
    assert.equal(typeof renderFeedContentHtml, 'function');

    // 未完成待办
    const pendingHtml = renderFeedContentHtml('[ ] 去超市买牛奶');
    assert.match(pendingHtml, /feed-todo-line/);
    assert.match(pendingHtml, /feed-todo-checkbox/);
    assert.ok(!pendingHtml.includes('is-checked'));
    assert.ok(!pendingHtml.includes('is-completed'));
    assert.match(pendingHtml, /去超市买牛奶/);

    // 已完成待办 [x] 与 ✅
    const doneHtml1 = renderFeedContentHtml('[x] 买鸡蛋');
    assert.match(doneHtml1, /feed-todo-checkbox is-checked/);
    assert.match(doneHtml1, /feed-todo-line is-completed/);

    const doneHtml2 = renderFeedContentHtml('✅ 晨跑 5 公里');
    assert.match(doneHtml2, /feed-todo-checkbox is-checked/);
    assert.match(doneHtml2, /feed-todo-line is-completed/);

    // 普通文本不产生待办控件
    const plainHtml = renderFeedContentHtml('今天天气真好\n分享一个链接 https://example.com');
    assert.ok(!plainHtml.includes('feed-todo-checkbox'));
    assert.match(plainHtml, /<a href="https:\/\/example\.com"/);
});

test('Search - 点击搜索按钮传入 PointerEvent 时不崩溃且清空输入', async () => {
    const prevDoc = globalThis.document;
    const prevActions = (await import('../public/js/actions.js')).actions;
    const listeners = new Map();
    const classes = new Set();
    const modal = {
        addEventListener: () => {},
        classList: {
            add: (c) => classes.add(c),
            remove: (c) => classes.delete(c),
            contains: (c) => classes.has(c)
        }
    };
    const input = {
        value: 'old',
        focused: false,
        focus() { this.focused = true; },
        addEventListener: () => {}
    };
    const results = { innerHTML: '', addEventListener: () => {}, querySelectorAll: () => [] };
    const btnOpen = {
        addEventListener: (type, fn) => listeners.set(type, fn)
    };
    const els = {
        'global-search-modal': modal,
        'global-search-input': input,
        'global-search-results': results,
        'btn-open-global-search': btnOpen
    };
    globalThis.document = {
        getElementById: (id) => els[id] || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {}
    };
    try {
        const { initSearch } = await import('../public/js/search.js');
        initSearch();
        const onClick = listeners.get('click');
        assert.equal(typeof onClick, 'function', 'btn-open-global-search 必须绑定点击事件');
        // 模拟浏览器传入 PointerEvent（没有 startsWith 方法）
        assert.doesNotThrow(() => onClick({ type: 'click', pointerType: 'touch' }));
        assert.equal(classes.has('show'), true, '点击搜索按钮应打开全局搜索弹窗');
        assert.equal(input.value, '', '非字符串入参不得写入 [object Object]');
        assert.doesNotThrow(() => prevActions.openGlobalSearch({ type: 'pointerdown' }));
        assert.equal(input.value, '', 'openGlobalSearch 收到事件对象时必须回退为空字符串');
    } finally {
        globalThis.document = prevDoc;
    }
});

test('Feeds & Upload - 随手记传图未完成前锁定发送且发送后解锁底栏 inert', () => {
    const uploadSrc = fs.readFileSync(path.join(root, 'public/js/upload.js'), 'utf8');
    const feedsSrc = fs.readFileSync(path.join(root, 'public/js/feeds.js'), 'utf8');
    const appSrc = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    const actionsSrc = fs.readFileSync(path.join(root, 'public/js/actions.js'), 'utf8');

    assert.match(uploadSrc, /targetInput\.dataset\.uploading = '1'/, 'uploadSingleImage 开始时必须标记上传中');
    assert.match(uploadSrc, /feedSendBtn\.disabled = true/, '随手记上传图片期间必须禁用发送按钮防丢图');
    assert.match(uploadSrc, /delete targetInput\.dataset\.uploading/, 'uploadSingleImage finally 必须清理上传标记');
    assert.match(feedsSrc, /feedMediaUrlInput\?\.dataset\?\.uploading === '1'/, 'sendFeed 必须兜底拦截仍在上传的图片提交');
    assert.match(feedsSrc, /actions\.resetBottomNav\?\.\(\)/, 'sendFeed 完成后必须复位底部导航防止 inert 锁死');
    assert.match(actionsSrc, /resetBottomNav: null/, 'actions 注册表必须声明 resetBottomNav');
    assert.match(appSrc, /actions\.resetBottomNav = resetBottomNav/, 'app.js 必须注册 resetBottomNav');
    assert.match(appSrc, /maxScroll <= 96 \|\| Date\.now\(\) < bottomNavRevealLockUntil/, '底栏隐藏判断必须避开短页面与复位保护期');
    assert.match(appSrc, /await refreshSession\(\{ onlyIfStale: true \}\)\.catch\(\(\) => \{\}\)/, '启动恢复会话后必须先完成 refreshSession 再并发拉取数据');
    assert.ok(
        appSrc.indexOf('setSessionInitPromise(sessionGate)') !== -1 &&
        appSrc.indexOf('setSessionInitPromise(sessionGate)') < appSrc.indexOf("safeInit('insights'"),
        '启动期会话门闩必须在 initInsights 之前注册，防止并发 401 竞态'
    );
    assert.match(appSrc, /checkAuth\(\{ skipInboxRefresh: true \}\)/, '启动恢复期间 checkAuth 不得抢跑 refreshAgentInbox');
});

test('Utils - groupItemsByMonth 智能按月分组折叠与手动/筛选展开优先', async () => {
    const { getMonthGroupKey, groupItemsByMonth } = await import('../public/js/utils.js');
    assert.deepEqual(getMonthGroupKey('2026-12-11 15:30'), { key: '2026-12', label: '2026年12月' });
    assert.deepEqual(getMonthGroupKey('2026年9月3日'), { key: '2026-09', label: '2026年9月' });
    assert.deepEqual(getMonthGroupKey(''), { key: 'unknown', label: '更早记录' });

    // 最新月不足 5 条：默认展开最新 2 个月，第 3 个月折叠
    const sparse = [
        { id: 1, date: '2026-12-02' },
        { id: 2, date: '2026-12-01' },
        { id: 3, date: '2026-11-28' },
        { id: 4, date: '2026-10-15' },
    ];
    const sparseGroups = groupItemsByMonth(sparse, (x) => x.date, { minLatestItems: 5 });
    assert.equal(sparseGroups.length, 3);
    assert.equal(sparseGroups[0].expanded, true);
    assert.equal(sparseGroups[1].expanded, true);
    assert.equal(sparseGroups[2].expanded, false);

    // 最新月 >= 5 条：仅展开最新 1 个月，第 2 个月折叠
    const dense = [
        { id: 1, date: '2026-12-05' },
        { id: 2, date: '2026-12-04' },
        { id: 3, date: '2026-12-03' },
        { id: 4, date: '2026-12-02' },
        { id: 5, date: '2026-12-01' },
        { id: 6, date: '2026-11-20' },
    ];
    const denseGroups = groupItemsByMonth(dense, (x) => x.date, { minLatestItems: 5 });
    assert.equal(denseGroups[0].expanded, true);
    assert.equal(denseGroups[1].expanded, false);

    // 手动展开/折叠与 forceExpandAll 覆盖
    const customGroups = groupItemsByMonth(dense, (x) => x.date, {
        expandedSet: new Set(['2026-11']),
        collapsedSet: new Set(['2026-12']),
    });
    assert.equal(customGroups[0].expanded, false);
    assert.equal(customGroups[1].expanded, true);

    const forced = groupItemsByMonth(dense, (x) => x.date, { forceExpandAll: true });
    assert.equal(forced.every((g) => g.expanded), true);
});
