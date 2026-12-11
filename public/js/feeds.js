/** Quick feeds (随手记) stream, link enrich, heatmap. */
import { escapeHtml, getEast8Time, skeletonListHtml, isSyncingNow, confirmDialog, showToast, mountDateFilter, filterItemsByYearMonth, getMonthGroupKey, groupItemsByMonth, decodeCssEscapedId } from './utils.js';
import { state } from './state.js';
import { actions } from './actions.js';
import {
    resolveAssetUrl,
    apiRequest,
    apiSyncFeed,
    stampLocalUpdate,
    addDeletedId,
    saveFeedsDatabase,
} from './api.js';
import { setHtml } from './trusted-types.js';

// 紧凑行（A1）：纯文字、且短（≤60 字）的随手记用紧凑密度渲染——一句话的碎片不该占一整张画廊卡片。
// 带图/带链接速览的卡片保持原密度（它们本来就有更多要展示的东西）。
// 必须放在模块顶层（initFeeds 之外）：整个 feeds.js 都写在 initFeeds 函数体里，函数体内不允许 export。
export const COMPACT_FEED_MAX_CHARS = 60;

export function shouldRenderCompactFeed(feed, linkHtml, contentText) {
    if (feed.media_url || linkHtml) return false;
    return String(contentText || '').trim().length <= COMPACT_FEED_MAX_CHARS;
}

export function renderFeedContentHtml(contentText) {
    if (!contentText) return '';
    const lines = String(contentText).split('\n');
    return lines.map((line, idx) => {
        const m = line.match(/^(\s*(?:[-*]\s*)?)(?:\[([ xX])\]|(✅))\s*(.*)$/);
        if (m) {
            const prefix = m[1] || '';
            const isDone = (m[2] && m[2].toLowerCase() === 'x') || Boolean(m[3]);
            const body = m[4] || '';
            const rawBody = escapeHtml(body).replace(/(https?:\/\/[a-zA-Z0-9\-._~:/?#[\]@!$&'()*+,;=%]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
            const linkedBody = actions.parseWikilinksToHtml ? actions.parseWikilinksToHtml(rawBody, true) : rawBody;
            return `${escapeHtml(prefix)}<div class="feed-todo-line ${isDone ? 'is-completed' : ''}" data-todo-line="${idx}">` +
                `<button type="button" class="feed-todo-checkbox ${isDone ? 'is-checked' : ''}" data-action="toggle-todo" data-todo-line="${idx}" aria-label="${isDone ? '取消完成' : '标记为已完成'}">` +
                `<svg class="feed-todo-icon" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>` +
                `</button>` +
                `<span class="feed-todo-text">${linkedBody}</span>` +
                `</div>`;
        }
        const raw = escapeHtml(line).replace(/(https?:\/\/[a-zA-Z0-9\-._~:/?#[\]@!$&'()*+,;=%]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
        return actions.parseWikilinksToHtml ? actions.parseWikilinksToHtml(raw, true) : raw;
    }).join('\n');
}
export function initFeeds() {
// 1. Render Feeds Stream (随手记流)
function extractUrlFromText(text) {
    if (!text) return null;
    const match = text.match(/(https?:\/\/[a-zA-Z0-9\-._~:/?#[\]@!$&'()*+,;=%]+|(?:www\.)?[a-zA-Z0-9-]+\.(?:com|net|org|cn|fm|cc|co|tv|me|io|xyz)[a-zA-Z0-9\-._~:/?#[\]@!$&'()*+,;=%]*)/i);
    if (!match) return null;
    let raw = match[0].trim();
    let normalized = raw;
    if (!normalized.match(/^https?:\/\//i)) {
        normalized = 'https://' + normalized;
    }
    return { raw, normalized };
}

// 分页渲染：首屏 100 条，滚到底自动续载下一批（不再硬截断）。
// 兜底：没有 IntersectionObserver 的浏览器仍渲染「加载更多」按钮，可以手动点。
const FEEDS_PAGE_SIZE = 100;
let feedsVisibleCount = FEEDS_PAGE_SIZE;
let loadMoreObserver = null;
const expandedFeedMonths = new Set();
const collapsedFeedMonths = new Set();

const feedsFilter = mountDateFilter(document.getElementById('feeds-date-filter'), {
    getDate: (feed) => feed && feed.created_at,
    onChange: () => {
        feedsVisibleCount = FEEDS_PAGE_SIZE;
        renderFeeds();
    },
});

function getFilteredFeeds() {
    const range = feedsFilter?.getValue() || { year: 'all', month: 'all' };
    return filterItemsByYearMonth(state.feedsDatabase, (feed) => feed && feed.created_at, range.year, range.month);
}

function loadMoreFeeds() {
    if (loadMoreObserver) {
        loadMoreObserver.disconnect();
        loadMoreObserver = null;
    }
    if (feedsVisibleCount >= getFilteredFeeds().length) return;
    feedsVisibleCount += FEEDS_PAGE_SIZE;
    renderFeeds();
}

// 把「加载更多」按钮变成滚到底自动续载的哨兵；不支持 IO 时它就是普通按钮
function observeLoadMore(el) {
    if (typeof IntersectionObserver !== 'function') return;
    el.classList.add('list-load-more--auto');
    loadMoreObserver = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreFeeds();
    }, { rootMargin: '600px 0px' });
    loadMoreObserver.observe(el);
}

// 搜索跳转用：目标条目可能落在分页窗口之外（首屏只渲染 100 条），
// 先把它所在的整批纳入渲染窗口，再由 search.js 重新查询选择器。
function ensureFeedRendered(selector) {
    const matched = /data-feed-id="([^"]+)"/.exec(String(selector || ''));
    if (!matched) return false;
    const targetId = decodeCssEscapedId(matched[1]);
    const target = state.feedsDatabase.find((feed) => String(feed.id) === targetId);
    if (!target) return false;

    // 目标可能被年/月筛选藏起来了：先回到全部时间，否则搜索跳转会静默失败。
    let filterChanged = false;
    if (feedsFilter?.isActive()) {
        const range = feedsFilter.getValue();
        const stillVisible = filterItemsByYearMonth([target], (feed) => feed && feed.created_at, range.year, range.month);
        if (!stillVisible.length) {
            feedsFilter.reset();
            filterChanged = true;
        }
    }

    const filtered = getFilteredFeeds();
    const index = filtered.findIndex((feed) => String(feed.id) === targetId);
    if (index === -1) return false;
    const monthKey = getMonthGroupKey(target.created_at).key;
    let monthExpanded = false;
    if (monthKey && (!expandedFeedMonths.has(monthKey) || collapsedFeedMonths.has(monthKey))) {
        expandedFeedMonths.add(monthKey);
        collapsedFeedMonths.delete(monthKey);
        monthExpanded = true;
    }
    if (!filterChanged && !monthExpanded && index < feedsVisibleCount) return false;
    if (index >= feedsVisibleCount) {
        feedsVisibleCount = Math.ceil((index + 1) / FEEDS_PAGE_SIZE) * FEEDS_PAGE_SIZE;
    }
    renderFeeds();
    return true;
}

function renderFeeds() {
    const container = document.getElementById('feeds-stream-container');
    if (!container) return;

    if (loadMoreObserver) {
        loadMoreObserver.disconnect();
        loadMoreObserver = null;
    }

    feedsFilter?.update(state.feedsDatabase);
    const filteredFeeds = getFilteredFeeds();
    const totalFeeds = filteredFeeds.length;
    const displayFeeds = filteredFeeds.slice(0, feedsVisibleCount);

    if (!displayFeeds || displayFeeds.length === 0) {
        if (isSyncingNow()) {
            setHtml(container, skeletonListHtml(3));
            return;
        }
        if (feedsFilter?.isActive()) {
            setHtml(container, `
                <div class="list-empty">
                    <div class="list-empty-icon">🗓️</div>
                    <div class="list-empty-title">这个时间段还没有随手记</div>
                    <div class="list-empty-sub">换一年/月看看，或点上方「清除筛选」。</div>
                </div>
            `);
            return;
        }
        setHtml(container, `
            <div class="list-empty">
                <div class="list-empty-icon">⚡️</div>
                <div class="list-empty-title">随手记流空空如也</div>
                <div class="list-empty-sub">在上方输入框倾倒你的第一个思考吧</div>
            </div>
        `);
        return;
    }

    const renderFeedCardHtml = (feed) => {
        const tags = feed.tags || [];
        const tagHtml = tags.map(t => `<span class="feed-tag-pill">${escapeHtml(t)}</span>`).join('');

        
        // Format link preview if summary or link exists
        let linkHtml = '';
        const extracted = extractUrlFromText(feed.content);
        if (extracted || feed.summary) {
            const targetUrl = extracted ? extracted.normalized : '#';
            let meta = null;
            if (feed.summary) {
                try {
                    if (feed.summary.trim().startsWith('{')) {
                        meta = JSON.parse(feed.summary);
                    }
                } catch { /* audit-ignore: intentional-fallback 非 JSON 格式 summary 按纯文本渲染 */ }
            }

            let title = meta?.title || (feed.summary && !feed.summary.startsWith('{') ? feed.summary : '');
            let description = meta?.description || '';
            let coverUrl = meta?.cover || feed.media_url || '';
            let platformName = meta?.platform || '';
            let platformIcon = meta?.icon || '';

            if (!title || /^(403|404|500|Forbidden|Access Denied|Error)/i.test(title.trim())) {
                try {
                    title = new URL(targetUrl).hostname;
                } catch {
                    title = targetUrl;
                }
            }

            if (!platformName) {
                try {
                    const u = new URL(targetUrl);
                    const host = u.hostname;
                    if (targetUrl.match(/\.(?:xml|rss)(?:\?.*)?$/i) || targetUrl.includes('/feed') || targetUrl.includes('/rss')) { platformName = '播客 (RSS)'; platformIcon = '🎙️'; }
                    else if (host.includes('xiaohongshu.com') || host.includes('xhslink.com')) { platformName = '小红书'; platformIcon = '📕'; }
                    else if (host.includes('bilibili.com') || host.includes('b23.tv')) { platformName = 'Bilibili'; platformIcon = '📺'; }
                    else if (host.includes('weixin.qq.com')) { platformName = '微信文章'; platformIcon = '💬'; }
                    else if (host.includes('zhihu.com')) { platformName = '知乎'; platformIcon = '💡'; }
                    else if (host.includes('music.163.com')) { platformName = '网易云音乐'; platformIcon = '🎵'; }
                    else if (host.includes('weibo.com') || host.includes('weibo.cn')) { platformName = '微博'; platformIcon = '🔴'; }
                    else { platformName = host; platformIcon = '🌐'; }
                } catch {
                    platformName = '网络链接';
                    platformIcon = '🌐';
                }
            }

            linkHtml = `
                <div class="rich-link-card">
                    <a href="${escapeHtml(targetUrl)}" target="_blank" rel="noopener noreferrer" class="rich-link-header-link">
                        <div class="rich-link-main">
                            <div class="rich-link-info">
                                <div class="rich-link-title">${escapeHtml(title)}</div>
                                ${description ? `<div class="rich-link-desc">${escapeHtml(description)}</div>` : ''}
                            </div>
                            ${coverUrl ? `<img src="${escapeHtml(resolveAssetUrl(coverUrl))}" class="rich-link-cover" referrerpolicy="no-referrer" alt="" loading="lazy" decoding="async" data-img-hide-on-error="hide">` : ''}
                        </div>
                        <div class="rich-link-footer">
                            <span class="rich-platform-pill">
                                <span class="platform-icon">${escapeHtml(platformIcon)}</span>
                                <span class="platform-name">${escapeHtml(platformName)}</span>
                                <span class="platform-divider">|</span>
                                <span class="platform-action">链接速览</span>
                                <svg class="platform-arrow" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M6 9l6 6 6-6"/></svg>
                            </span>
                        </div>
                    </a>
                </div>
            `;
        }

        // Image preview
        let mediaHtml = '';
        if (feed.media_url && !linkHtml) {
            mediaHtml = `<img src="${escapeHtml(resolveAssetUrl(feed.media_url))}" class="feed-media-preview" alt="" loading="lazy" decoding="async" data-preview-image data-img-hide-on-error="hide">`;
        }

        // Remove raw URL text if a rich link card is displayed
        let contentText = feed.content || '';
        if (extracted && linkHtml) {
            contentText = contentText.replace(extracted.raw, '').replace(extracted.normalized, '').trim();
        }

        let textHtml = '';
        if (contentText) {
            textHtml = `<div class="feed-content-text">${renderFeedContentHtml(contentText)}</div>`;
        }

        const compact = shouldRenderCompactFeed(feed, linkHtml, contentText);

        return `
            <div class="feed-item-card${compact ? ' feed-item-card--compact' : ''}" data-feed-id="${feed.id}">
                <div class="feed-header">
                    <div class="feed-tags">${tagHtml}</div>
                    <div class="feed-actions">
                        <span class="feed-date">${escapeHtml(feed.created_at || '')}${feed._dirty ? '<span class="sync-dirty-dot" title="本地暂存，待同步到云端" aria-label="本地暂存"></span>' : ''}</span>
                        <button class="feed-action-btn feed-copy-btn" data-feed-id="${escapeHtml(String(feed.id))}" type="button" title="复制内容" aria-label="复制内容">
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                        </button>
                        <button class="feed-action-btn feed-delete-btn" data-feed-id="${escapeHtml(String(feed.id))}" type="button" title="删除" aria-label="删除">
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                        </button>
                    </div>
                </div>
                ${textHtml}
                ${mediaHtml}
                ${linkHtml}
            </div>
        `;
    };

    const groups = groupItemsByMonth(displayFeeds, (feed) => feed && feed.created_at, {
        minLatestItems: 5,
        forceExpandAll: Boolean(feedsFilter?.isActive()),
        expandedSet: expandedFeedMonths,
        collapsedSet: collapsedFeedMonths,
    });

    if (groups.length >= 2) {
        setHtml(container, groups.map((group) => `
            <section class="month-group${group.expanded ? '' : ' is-collapsed'}" data-month-key="${escapeHtml(group.key)}">
                <button type="button" class="month-group__header" data-month-toggle="${escapeHtml(group.key)}" aria-expanded="${group.expanded ? 'true' : 'false'}">
                    <span class="month-group__title">${escapeHtml(group.label)}</span>
                    <span class="month-group__count">${group.items.length} 条</span>
                    <svg class="k-disclosure-chevron month-group__chevron" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>
                </button>
                <div class="month-group__items month-group__items--feeds">
                    ${group.items.map(renderFeedCardHtml).join('')}
                </div>
            </section>
        `).join(''));
        container.querySelectorAll('.month-group__header[data-month-toggle]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const key = btn.getAttribute('data-month-toggle');
                const section = btn.closest('.month-group');
                if (!section || !key) return;
                const willCollapse = !section.classList.contains('is-collapsed');
                section.classList.toggle('is-collapsed', willCollapse);
                btn.setAttribute('aria-expanded', willCollapse ? 'false' : 'true');
                if (willCollapse) {
                    collapsedFeedMonths.add(key);
                    expandedFeedMonths.delete(key);
                } else {
                    expandedFeedMonths.add(key);
                    collapsedFeedMonths.delete(key);
                }
            });
        });
    } else {
        setHtml(container, displayFeeds.map(renderFeedCardHtml).join(''));
    }

    if (totalFeeds > displayFeeds.length) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'list-load-more';
        more.textContent = `加载更多（还有 ${totalFeeds - displayFeeds.length} 条）`;
        more.addEventListener('click', loadMoreFeeds);
        container.appendChild(more);
        observeLoadMore(more);
    }

    renderTodayTodosWidget();
}

function renderTodayTodosWidget() {
    const widget = document.getElementById('today-todos-widget');
    const listEl = document.getElementById('today-todos-list');
    const badgePending = document.getElementById('today-todos-badge-pending');
    const badgeDone = document.getElementById('today-todos-badge-done');
    if (!widget || !listEl) return;

    const todayStr = getEast8Time().slice(0, 10);
    const pendingItems = [];
    const doneItems = [];

    const feeds = state.feedsDatabase || [];
    for (const feed of feeds) {
        if (!feed || !feed.content) continue;
        const feedDate = (feed.created_at || feed.updated_at || '').slice(0, 10);
        const isToday = feedDate === todayStr;
        const lines = String(feed.content).split('\n');
        lines.forEach((line, lineIdx) => {
            const m = line.match(/^(\s*(?:[-*]\s*)?)(?:\[([ xX])\]|(✅))\s*(.*)$/);
            if (!m) return;
            const isDone = (m[2] && m[2].toLowerCase() === 'x') || Boolean(m[3]);
            const body = m[4] || '';
            if (!isDone) {
                pendingItems.push({ feedId: feed.id, lineIdx, body, isDone: false });
            } else if (isToday) {
                doneItems.push({ feedId: feed.id, lineIdx, body, isDone: true });
            }
        });
    }

    if (pendingItems.length === 0 && doneItems.length === 0) {
        widget.style.display = 'none';
        return;
    }

    widget.style.display = 'block';
    if (badgePending) badgePending.textContent = `${pendingItems.length} 待办`;
    if (badgeDone) badgeDone.textContent = `${doneItems.length} 完成`;

    const allItems = [...pendingItems, ...doneItems];
    setHtml(listEl, allItems.map(item => {
        const raw = escapeHtml(item.body).replace(/(https?:\/\/[a-zA-Z0-9\-._~:/?#[\]@!$&'()*+,;=%]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
        const text = actions.parseWikilinksToHtml ? actions.parseWikilinksToHtml(raw, true) : raw;
        return `
            <div class="today-todo-row ${item.isDone ? 'is-completed' : ''}">
                <button type="button" class="feed-todo-checkbox ${item.isDone ? 'is-checked' : ''}" data-action="toggle-todo" data-feed-id="${escapeHtml(String(item.feedId))}" data-todo-line="${item.lineIdx}" aria-label="${item.isDone ? '取消完成' : '标记为已完成'}">
                    <svg class="feed-todo-icon" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
                </button>
                <span class="feed-todo-text">${text}</span>
            </div>
        `;
    }).join(''));
}

// 2. Add Feed Handler
const btnSendFeed = document.getElementById('btn-send-feed');
const feedInputText = document.getElementById('feed-input-text');
const feedMediaUrlInput = document.getElementById('feed-media-url');
const btnFeedAddMedia = document.getElementById('btn-feed-add-media');
const feedMediaInputWrapper = document.getElementById('feed-media-input-wrapper');
const btnFeedRemoveMedia = document.getElementById('btn-feed-remove-media');

if (btnFeedAddMedia && feedMediaInputWrapper) {
    btnFeedAddMedia.addEventListener('click', () => {
        feedMediaInputWrapper.style.display = 'block';
    });
}

if (btnFeedRemoveMedia) {
    btnFeedRemoveMedia.addEventListener('click', () => {
        if (feedMediaUrlInput) {
            feedMediaUrlInput.value = '';
            feedMediaUrlInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
    });
}

const updateFeedMediaPreview = () => {
    const previewWrap = document.getElementById('feed-media-preview');
    const previewImg = document.getElementById('feed-media-preview-img');
    if (!previewWrap || !previewImg || !feedMediaUrlInput) return;
    const url = feedMediaUrlInput.value.trim();
    if (url) {
        previewImg.src = resolveAssetUrl(url);
        previewWrap.style.display = 'inline-block';
        if (feedMediaInputWrapper) feedMediaInputWrapper.style.display = 'block';
    } else {
        previewImg.removeAttribute('src');
        previewWrap.style.display = 'none';
        if (feedMediaInputWrapper) feedMediaInputWrapper.style.display = 'none';
    }
};
if (feedMediaUrlInput) {
    feedMediaUrlInput.addEventListener('input', updateFeedMediaPreview);
}

// Chip Tag click listener
document.querySelectorAll('.feed-tools .btn-chip[data-tag]').forEach(chip => {
    chip.addEventListener('click', () => {
        const tag = chip.dataset.tag;
        if (feedInputText) {
            if (!feedInputText.value.includes(tag)) {
                feedInputText.value += ` ${tag} `;
            }
        }
    });
});

const chipTodo = document.getElementById('btn-chip-todo');
if (chipTodo && feedInputText) {
    chipTodo.addEventListener('click', () => {
        const val = feedInputText.value;
        if (!val.trim()) {
            feedInputText.value = '[ ] ';
        } else if (!val.endsWith('\n')) {
            feedInputText.value += '\n[ ] ';
        } else {
            feedInputText.value += '[ ] ';
        }
        feedInputText.focus();
    });
}

async function sendFeed() {
    if (!feedInputText) return;
    if (feedMediaUrlInput?.dataset?.uploading === '1') {
        showToast('图片还在上传中，请稍候…', 'info');
        return;
    }
    const content = feedInputText.value.trim();
    const mediaUrl = feedMediaUrlInput ? feedMediaUrlInput.value.trim() : '';
    if (!content && !mediaUrl) return;

    btnSendFeed.disabled = true;
    btnSendFeed.innerText = '发送中...';

    const summary = null;
    let type = mediaUrl ? 'image' : 'text';

    // 含链接的随手记直接按链接卡片展示：不再解析标题/封面（第三方抓取长期不可用）
    const extracted = extractUrlFromText(content);
    if (extracted) {
        type = 'link';
    } else if (mediaUrl) {
        type = 'image';
    }

    const extractedTags = (content.match(/#([\w\u4e00-\u9fa5\-_]+)/g) || []).map(t => t.slice(1));

    const newFeed = {
        id: Date.now(),
        content: content || '分享了图片/链接',
        type,
        media_url: mediaUrl || null,
        summary,
        tags: extractedTags,
        created_at: getEast8Time().slice(0, 16)
    };
    stampLocalUpdate(newFeed);

    state.feedsDatabase.unshift(newFeed);
    saveFeedsDatabase();
    renderFeeds();
    actions.renderHeatmap();
    actions.renderTopicShelves?.();

    feedInputText.value = '';
    if (feedMediaUrlInput) feedMediaUrlInput.value = '';
    if (feedMediaInputWrapper) feedMediaInputWrapper.style.display = 'none';
    const feedPreview = document.getElementById('feed-media-preview');
    const feedPreviewImg = document.getElementById('feed-media-preview-img');
    if (feedPreview) feedPreview.style.display = 'none';
    if (feedPreviewImg) feedPreviewImg.removeAttribute('src');

    btnSendFeed.disabled = false;
    btnSendFeed.innerText = '发送';
    actions.resetBottomNav?.();
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => actions.resetBottomNav?.());
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        showToast('已暂存本地，恢复网络后将自动同步', 'info');
    }

    // Sync with Cloudflare Worker API
    try {
        const apiRes = await apiRequest('/api/feeds', {
            method: 'POST',
            body: JSON.stringify(newFeed)
        });
        if (apiRes && apiRes.id) {
            const idx = state.feedsDatabase.findIndex(f => f.id === newFeed.id);
            if (idx !== -1) {
                state.feedsDatabase[idx] = apiRes;
            } else {
                state.feedsDatabase.unshift(apiRes);
            }
            saveFeedsDatabase();
            renderFeeds();
        }
    } catch (err) {
        console.warn('Silent feed sync failed:', err);
        showToast('网络较弱，已暂存本地待同步', 'info');
    }
}

if (btnSendFeed) {
    btnSendFeed.addEventListener('click', sendFeed);
}
if (feedInputText) {
    feedInputText.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            sendFeed();
        }
    });
}

function handleTodoToggle(todoBtn) {
    if (!todoBtn) return;
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
        try { navigator.vibrate(10); } catch { /* audit-ignore: intentional-fallback 移动端触觉反馈静默安全忽略 */ }
    }
    const feedCard = todoBtn.closest('.feed-item-card');
    const feedId = todoBtn.dataset.feedId || feedCard?.dataset?.feedId;
    const lineIdx = Number(todoBtn.dataset.todoLine);
    const feed = state.feedsDatabase.find(f => String(f.id) === String(feedId));
    if (!feed) return;
    const lines = (feed.content || '').split('\n');
    if (lineIdx < 0 || lineIdx >= lines.length) return;
    const targetLine = lines[lineIdx];
    const m = targetLine.match(/^(\s*(?:[-*]\s*)?)(?:\[([ xX])\]|(✅))\s*(.*)$/);
    if (!m) return;
    const prefix = m[1] || '';
    const wasDone = (m[2] && m[2].toLowerCase() === 'x') || Boolean(m[3]);
    const body = m[4] || '';
    lines[lineIdx] = wasDone ? `${prefix}[ ] ${body}` : `${prefix}[x] ${body}`;
    feed.content = lines.join('\n');
    stampLocalUpdate(feed);
    saveFeedsDatabase();
    renderFeeds();
    actions.renderHeatmap?.();
    apiSyncFeed(feed, 'PUT');
}

const feedsStreamContainer = document.getElementById('feeds-stream-container');
if (feedsStreamContainer) {
    feedsStreamContainer.addEventListener('click', (e) => {
        const todoBtn = e.target.closest('[data-action="toggle-todo"]');
        if (todoBtn) {
            e.preventDefault();
            e.stopPropagation();
            handleTodoToggle(todoBtn);
            return;
        }

        const copyBtn = e.target.closest('.feed-copy-btn');
        if (copyBtn && copyBtn.dataset.feedId) {
            e.preventDefault();
            e.stopPropagation();
            const feed = state.feedsDatabase.find(f => String(f.id) === String(copyBtn.dataset.feedId));
            if (feed) {
                navigator.clipboard.writeText(feed.content || '').then(() => {
                    copyBtn.classList.add('copied');
                    showToast('已复制内容至剪贴板', 'success');
                    setTimeout(() => { copyBtn.classList.remove('copied'); }, 1500);
                });
            }
            return;
        }

        const deleteBtn = e.target.closest('.feed-delete-btn');
        if (deleteBtn && deleteBtn.dataset.feedId) {
            e.preventDefault();
            e.stopPropagation();
            window.deleteFeed(deleteBtn.dataset.feedId);
        }
    });
}

const todayTodosWidget = document.getElementById('today-todos-widget');
if (todayTodosWidget) {
    todayTodosWidget.addEventListener('click', (e) => {
        const todoBtn = e.target.closest('[data-action="toggle-todo"]');
        if (todoBtn) {
            e.preventDefault();
            e.stopPropagation();
            handleTodoToggle(todoBtn);
            return;
        }
        const toggleHeader = e.target.closest('#btn-toggle-today-todos, #today-todos-header');
        if (toggleHeader) {
            todayTodosWidget.classList.toggle('is-collapsed');
        }
    });
}

window.deleteFeed = async function(id) {
    if (!(await confirmDialog('确定要删除这条随手记吗？'))) return;
    addDeletedId(id, 'feeds');
    state.feedsDatabase = state.feedsDatabase.filter(f => String(f.id) !== String(id));
    saveFeedsDatabase();
    renderFeeds();
    actions.renderHeatmap();
    actions.renderTopicShelves?.();
    apiSyncFeed({ id }, 'DELETE');
};

window.previewImage = function(src) {
    if (!src) return;
    const img = document.getElementById('image-preview-img');
    const modal = document.getElementById('image-preview-modal');
    if (img && modal) {
        img.src = src;
        modal.classList.add('show');
    }
};

window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const modal = document.getElementById('image-preview-modal');
        if (modal && modal.classList.contains('show')) {
            modal.classList.remove('show');
        }
    }
});

// 3. Render Heatmap (思考与记忆轨迹热力图)
function renderHeatmap() {
    const grid = document.getElementById('heatmap-grid');
    if (!grid) return;

    // Build date counts map for last 365 days
    const dateMap = {};
    const toLocalIsoDate = (d) => {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    };
    const toIsoDateKey = (value) => {
        if (!value) return '';
        const s = String(value).trim();
        const iso = s.match(/^(\d{4}-\d{2}-\d{2})/);
        if (iso) return iso[1];
        const cn = s.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日/);
        if (cn) {
            return `${cn[1]}-${String(cn[2]).padStart(2, '0')}-${String(cn[3]).padStart(2, '0')}`;
        }
        const t = Date.parse(s.includes('T') || s.includes('-') ? s : s.replace(' ', 'T'));
        if (Number.isFinite(t)) return toLocalIsoDate(new Date(t));
        return '';
    };
    const addCount = (dateStr) => {
        const key = toIsoDateKey(dateStr);
        if (!key) return;
        dateMap[key] = (dateMap[key] || 0) + 1;
    };

    (state.database || []).forEach(w => addCount(w.created_at || w.date));
    (state.notesDatabase || []).forEach(n => addCount(n.created_at || n.date));
    (state.bookmarksDatabase || []).forEach(b => addCount(b.created_at));
    (state.feedsDatabase || []).forEach(f => addCount(f.created_at));

    // Calculate streak badge
    const streakBadge = document.getElementById('heatmap-streak-badge');
    if (streakBadge) {
        let currentStreak = 0;
        let checkDate = new Date();
        const todayKey = toLocalIsoDate(checkDate);
        if (!dateMap[todayKey]) {
            checkDate.setDate(checkDate.getDate() - 1);
        }
        while (true) {
            const k = toLocalIsoDate(checkDate);
            if ((dateMap[k] || 0) > 0) {
                currentStreak++;
                checkDate.setDate(checkDate.getDate() - 1);
            } else {
                break;
            }
        }
        if (currentStreak > 1) {
            streakBadge.textContent = `${currentStreak}天连续`;
            streakBadge.style.display = 'inline-flex';
        } else {
            const activeDays = Object.keys(dateMap).length;
            if (activeDays > 0) {
                streakBadge.textContent = `累计${activeDays}天`;
                streakBadge.style.display = 'inline-flex';
            } else {
                streakBadge.style.display = 'none';
            }
        }
    }

    // Generate columns (52 weeks x 7 days)
    const today = new Date();
    let colsHtml = '';

    for (let w = 51; w >= 0; w--) {
        let cellsHtml = '';
        for (let d = 0; d < 7; d++) {
            const dayOffset = (w * 7) + (6 - d);
            const cellDate = new Date(today);
            cellDate.setDate(today.getDate() - dayOffset);
            const dateKey = toLocalIsoDate(cellDate);
            const count = dateMap[dateKey] || 0;

            let levelClass = '';
            if (count >= 5) levelClass = 'level-4';
            else if (count >= 3) levelClass = 'level-3';
            else if (count >= 2) levelClass = 'level-2';
            else if (count >= 1) levelClass = 'level-1';

            cellsHtml += `<div class="heatmap-cell ${levelClass}" title="${dateKey}: ${count} 次记录"></div>`;
        }
        colsHtml += `<div class="heatmap-col">${cellsHtml}</div>`;
    }

    setHtml(grid, colsHtml);
    grid.scrollLeft = grid.scrollWidth;
}



    actions.renderFeeds = renderFeeds;
    actions.renderTodayTodos = renderTodayTodosWidget;
    actions.renderHeatmap = renderHeatmap;
    actions.ensureItemRendered = ensureFeedRendered;

    return { renderFeeds, renderHeatmap, sendFeed };
}
