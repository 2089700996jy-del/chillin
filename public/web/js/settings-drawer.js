/**
 * P3 Account Security & Backup Settings drawer for /web/ (no reader module).
 */
import { setHtml } from '../../js/trusted-types.js';
import { escapeHtml } from '../../js/utils.js';
import {
    apiRequest,
    downloadBackupZip,
    getBackupGuardSettings,
    logoutAllDevices,
    sendBackupByEmail,
    setBackupGuardSettings,
} from '../../js/api.js';

async function loadSessionsHtml(container) {
    if (!container) return;
    setHtml(container, '<div class="web-list-meta">正在读取登录设备…</div>');
    try {
        const res = await apiRequest('/api/auth/sessions', { timeout: 10000 });
        const list = Array.isArray(res) ? res : (res?.sessions || []);
        if (!list.length) {
            setHtml(container, '<div class="web-list-meta">暂无活跃设备记录</div>');
            return;
        }
        setHtml(container, list.map((s) => `
            <div class="web-list-row">
                <div>
                    <div><strong>${escapeHtml(s.device || s.user_agent || '浏览器会话')}</strong> ${s.current ? '<span class="web-delta-pill ok">当前</span>' : ''}</div>
                    <div class="web-list-meta">${escapeHtml(s.last_seen_at || s.created_at || '')}</div>
                </div>
                ${!s.current
                    ? `<button type="button" class="web-btn-inline-danger web-press" data-revoke-session="${escapeHtml(String(s.id))}">踢出</button>`
                    : ''}
            </div>
        `).join(''));
        container.querySelectorAll('[data-revoke-session]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const sid = btn.getAttribute('data-revoke-session');
                if (!sid) return;
                btn.disabled = true;
                await apiRequest(`/api/auth/sessions/${sid}`, { method: 'DELETE' }).catch(() => {});
                loadSessionsHtml(container);
            });
        });
    } catch {
        setHtml(container, '<div class="web-list-meta">读取设备列表失败</div>');
    }
}

export function bindSettingsDrawer() {
    const drawer = document.getElementById('web-settings-drawer');
    const bodyEl = document.getElementById('web-settings-body');
    if (!drawer || !bodyEl) return;

    const renderBody = () => {
        const guard = getBackupGuardSettings();
        setHtml(bodyEl, `
            <div class="web-settings-section">
                <div class="web-section-head"><span>修改密码</span></div>
                <form id="web-pwd-form" class="web-settings-form">
                    <input id="web-pwd-cur" class="web-input-sm" type="password" required placeholder="当前密码" aria-label="当前密码">
                    <input id="web-pwd-new" class="web-input-sm" type="password" required placeholder="新密码（8位以上含字母数字）" aria-label="新密码">
                    <div class="web-settings-row">
                        <span id="web-pwd-msg" class="web-list-meta"></span>
                        <button type="submit" class="web-btn-obsidian web-press">更新密码</button>
                    </div>
                </form>
            </div>

            <div class="web-settings-section">
                <div class="web-section-head"><span>备份与提醒</span></div>
                <form id="web-email-backup-form" class="web-settings-form">
                    <div class="web-bm-compose">
                        <input id="web-backup-email" class="web-input-sm" type="email" placeholder="接收备份的邮箱（可选）" aria-label="备份邮箱">
                        <button type="submit" class="web-btn-outline web-press">发送邮件备份</button>
                    </div>
                </form>
                <div class="web-settings-row" style="margin-top:10px;">
                    <label class="web-list-meta" for="web-guard-days">本地备份提醒周期（天）</label>
                    <input id="web-guard-days" class="web-input-sm" style="max-width:90px;text-align:center;" type="number" min="1" max="90" value="${escapeHtml(String(guard.intervalDays || 7))}">
                </div>
                <div class="web-settings-row" style="margin-top:10px;">
                    <span id="web-backup-msg" class="web-list-meta"></span>
                    <button type="button" id="web-settings-zip" class="web-btn-outline web-press">下载 ZIP 备份</button>
                </div>
            </div>

            <div class="web-settings-section">
                <div class="web-settings-row" style="margin-bottom:8px;">
                    <span class="web-section-head" style="margin:0;">登录设备管理</span>
                    <button type="button" id="web-logout-all" class="web-btn-inline-danger web-press">全端退出</button>
                </div>
                <div id="web-sessions-list"></div>
            </div>
        `);

        const pwdMsg = document.getElementById('web-pwd-msg');
        document.getElementById('web-pwd-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const currentPassword = document.getElementById('web-pwd-cur')?.value || '';
            const newPassword = document.getElementById('web-pwd-new')?.value || '';
            if (newPassword.length < 8 || !/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
                if (pwdMsg) pwdMsg.textContent = '新密码需至少8位且包含字母和数字';
                return;
            }
            try {
                await apiRequest('/api/auth/password', {
                    method: 'POST',
                    body: JSON.stringify({ currentPassword, newPassword }),
                });
                if (pwdMsg) pwdMsg.textContent = '密码已更新';
                document.getElementById('web-pwd-cur').value = '';
                document.getElementById('web-pwd-new').value = '';
                loadSessionsHtml(document.getElementById('web-sessions-list'));
            } catch (err) {
                if (pwdMsg) pwdMsg.textContent = err?.message || '更新失败';
            }
        });

        const backupMsg = document.getElementById('web-backup-msg');
        document.getElementById('web-email-backup-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = document.getElementById('web-backup-email')?.value.trim() || '';
            if (!email) return;
            try {
                await sendBackupByEmail(email);
                if (backupMsg) backupMsg.textContent = '已触发发送';
            } catch (err) {
                if (backupMsg) backupMsg.textContent = err?.message || '发送失败';
            }
        });

        document.getElementById('web-guard-days')?.addEventListener('change', (e) => {
            const days = Number(e.target.value) || 7;
            setBackupGuardSettings(days);
            if (backupMsg) backupMsg.textContent = `已设为每 ${days} 天提醒`;
        });

        document.getElementById('web-settings-zip')?.addEventListener('click', () => {
            downloadBackupZip().catch(() => {});
        });

        const logoutAllBtn = document.getElementById('web-logout-all');
        let armed = false;
        let armTimer = null;
        logoutAllBtn?.addEventListener('click', async () => {
            if (!armed) {
                armed = true;
                logoutAllBtn.textContent = '确认全端退出？';
                logoutAllBtn.classList.add('is-armed');
                clearTimeout(armTimer);
                armTimer = setTimeout(() => {
                    armed = false;
                    logoutAllBtn.textContent = '全端退出';
                    logoutAllBtn.classList.remove('is-armed');
                }, 2400);
                return;
            }
            clearTimeout(armTimer);
            await logoutAllDevices().catch(() => {});
        });

        loadSessionsHtml(document.getElementById('web-sessions-list'));
    };

    const open = () => {
        renderBody();
        drawer.classList.add('open');
        drawer.setAttribute('aria-hidden', 'false');
    };
    const close = () => {
        drawer.classList.remove('open');
        drawer.setAttribute('aria-hidden', 'true');
    };

    document.getElementById('web-dock-settings')?.addEventListener('click', open);
    document.getElementById('web-settings-close')?.addEventListener('click', close);
    drawer.addEventListener('click', (e) => {
        if (e.target === drawer) close();
    });
    window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && drawer.classList.contains('open')) close();
    });
}
