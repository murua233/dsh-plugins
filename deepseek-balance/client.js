window.__ModuleLoader__.load({
  id: '@local/deepseek-balance',
  factory(require) {
    'use strict'

    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const NS = 'deepseekBalance'
    const ROUTE = '/dsh-deepseek-balance/query'
    const ACCOUNT_PROVIDER = 'deepseek-account'
    const API_KEY_PROVIDER = 'deepseek-official'
    const HINT_DELAY_MS = 1500
    const MANUAL_DEBOUNCE_MS = 2000
    /** Last successful balance snapshot per provider. Only the provider-level
     *  data is cached (never a sessionCost fold); a switch paints it at once,
     *  and a snapshot older than the TTL is refreshed in the background. */
    const balanceCache = new Map()
    const BALANCE_CACHE_MAX = 4
    const BALANCE_CACHE_TTL_MS = 30_000
    const CURRENCY_SYMBOLS = Object.freeze({ CNY: '¥', USD: '$' })

    // DeepSeek bills at half price outside its peak windows. Peak = Beijing
    // (UTC+8) time on Monday–Friday, 09:00–12:00 and 14:00–18:00, excluding
    // Chinese public holidays; weekends, holidays and every other hour bill
    // at the off-peak rate. Windows are half-open, so 12:00/18:00 sharp are
    // already off-peak. (Rule effective 2026-08; the old 00:30–08:30 nightly
    // discount was retired in 2025.)
    const BEIJING_UTC_OFFSET_MS = 8 * 60 * 60 * 1000
    const PEAK_WINDOWS_MINUTES = Object.freeze([[9 * 60, 12 * 60], [14 * 60, 18 * 60]])
    // Chinese public holiday dates as MMDD, per the State Council notices
    // (2026: 国办发明电〔2025〕7号, 2027: 国办发明电〔2026〕10号). Single
    // dates or inclusive ranges. Makeup workdays need no entry: peak requires
    // a Monday–Friday calendar day, so a working weekend is still off-peak.
    // Add the next year's notice when the State Council publishes it.
    const CN_HOLIDAYS = Object.freeze({
      2026: '0101-0103,0215-0223,0404-0406,0501-0505,0619-0621,0925-0927,1001-1007',
      2027: '0101-0103,0205-0213,0403-0405,0501-0505,0609,0915,1001-1007',
    })

    const STRINGS = {
      zh: {
        'aria.amount': 'DeepSeek 可用余额：{amount}',
        'aria.stale': 'DeepSeek 可用余额：{amount}。刷新失败，当前显示上次成功获取的余额：{reason}。点击重试',
        'aria.insufficient': 'DeepSeek 可用余额不足：{amount}。点击刷新',
        'checking': '查询余额中…',
        'unavailable': '余额暂不可用',
        'loading.aria': '正在查询 DeepSeek 可用余额',
        'unavailable.aria.reason': 'DeepSeek 余额暂不可用：{reason}。点击重试',
        'insufficient.badge': '余额不足',
        'phase.peak': '峰',
        'phase.offpeak': '谷',
        'phase.name.peak': '高峰',
        'phase.name.offpeak': '低谷',
        'aria.phase': 'DeepSeek 计费处于{phase}时段。',
        'title.phase.peak': '峰＝高峰时段：北京时间工作日 09:00–12:00、14:00–18:00（法定节假日除外），单价为低谷价的两倍',
        'title.phase.offpeak': '谷＝低谷时段：高峰时段（工作日 09:00–12:00、14:00–18:00）以外的所有时间，包括夜间、周末与法定节假日，单价为高峰价的一半',
        'pop.title': 'DeepSeek 余额',
        'pop.recharge': '充值余额',
        'pop.bonus': '赠送余额',
        'pop.sessionTotal': '当前会话总消耗',
        'pop.todayUsed': '今日已用',
        'pill.session': '本次 {amount}',
        'pop.turn.title': '本轮回复总扣费',
        'pop.turn.titleSteps': '本轮回复总扣费（{steps} 步）',
        'pop.cacheHit': '缓存命中扣费',
        'pop.cacheMiss': '未缓存命中扣费',
        'pop.output': '输出扣费',
        'pop.total': '合计',
        'title.session': '当前会话云端消耗 {amount}；本地模型未计入',
        'pop.updated': '更新时间',
        'pop.phase': '计费时段',
        'pop.refresh': '立即刷新',
        'title.balance': 'DeepSeek 可用余额',
        'title.recharge': '充值余额：{amount}',
        'title.bonus': '赠送余额：{amount}',
        'title.todayUsed': '今日已用（北京时间今日 0 点至今，按 DeepSeek 官方用量导出统计）：{amount}',
        'title.todayUsed.unavailable': '今日已用暂不可用：{reason}',
        'title.updated': '更新于 {time}',
        'title.clickRefresh': '点击立即刷新',
        'title.refreshFailed': '刷新失败：{reason}',
        'title.stale': '显示的是上次成功获取的余额',
        'title.refreshing': '正在刷新…',
        'title.insufficient': 'DeepSeek 返回余额不足，可能无法继续调用 API',
        'title.unavailable': 'DeepSeek 余额暂不可用：{reason}',
        'reason.signed-out': '未登录 DeepSeek 账号',
        'reason.no-key': '未配置 DeepSeek API Key',
        'reason.unauthorized': '凭据无效或已过期',
        'reason.rate-limited': '请求过于频繁，请稍后再试',
        'reason.timeout': '查询超时',
        'reason.network': '网络错误',
        'reason.http-error': '服务暂时不可用（HTTP {status}）',
        'reason.bad-response': '余额数据格式异常',
        'reason.service-unavailable': '当前环境不支持余额查询',
        'reason.forbidden': '无权访问',
        'reason.unavailable': 'DeepSeek 账户余额暂时不可用',
        'reason.unsupported-provider': '不支持的模型提供商',
        'reason.bad-request': '请求格式有误',
        'reason.internal-error': '内部错误',
        'reason.unknown': '未知错误',
      },
      en: {
        'aria.amount': 'DeepSeek available balance: {amount}',
        'aria.stale': 'DeepSeek available balance: {amount}. Refresh failed; showing the last successfully fetched balance: {reason}. Click to retry',
        'aria.insufficient': 'DeepSeek available balance is insufficient: {amount}. Click to refresh',
        'checking': 'Checking balance…',
        'unavailable': 'Balance unavailable',
        'loading.aria': 'Checking the DeepSeek available balance',
        'unavailable.aria.reason': 'DeepSeek balance unavailable: {reason}. Click to retry',
        'insufficient.badge': 'Insufficient',
        'phase.peak': '峰',
        'phase.offpeak': '谷',
        'phase.name.peak': 'peak',
        'phase.name.offpeak': 'off-peak',
        'aria.phase': 'DeepSeek billing is in the {phase} phase.',
        'title.phase.peak': 'Peak: Beijing time on weekdays 09:00–12:00 and 14:00–18:00, excluding Chinese public holidays; the unit price is double the off-peak rate',
        'title.phase.offpeak': 'Off-peak: every time outside the peak windows (weekday 09:00–12:00 and 14:00–18:00 Beijing time), including nights, weekends and Chinese public holidays; the unit price is half of the peak rate',
        'pop.title': 'DeepSeek balance',
        'pop.recharge': 'Top-up balance',
        'pop.bonus': 'Bonus balance',
        'pop.sessionTotal': 'Total session spend',
        'pop.todayUsed': 'Used today',
        'pill.session': 'Session {amount}',
        'pop.turn.title': 'Turn total spend',
        'pop.turn.titleSteps': 'Turn total spend ({steps} steps)',
        'pop.cacheHit': 'Cache-hit spend',
        'pop.cacheMiss': 'Uncached spend',
        'pop.output': 'Output spend',
        'pop.total': 'Total',
        'title.session': 'This session spent {amount} on cloud models; local models are not counted',
        'pop.updated': 'Updated',
        'pop.phase': 'Billing phase',
        'pop.refresh': 'Refresh now',
        'title.balance': 'DeepSeek available balance',
        'title.recharge': 'Top-up balance: {amount}',
        'title.bonus': 'Bonus balance: {amount}',
        'title.todayUsed': "Used today (Beijing time, since 00:00 today, from DeepSeek's official usage export): {amount}",
        'title.todayUsed.unavailable': 'Used today is unavailable: {reason}',
        'title.updated': 'Updated at {time}',
        'title.clickRefresh': 'Click to refresh now',
        'title.refreshFailed': 'Refresh failed: {reason}',
        'title.stale': 'Showing the last successfully fetched balance',
        'title.refreshing': 'Refreshing…',
        'title.insufficient': 'DeepSeek reports an insufficient balance; further API calls may fail',
        'title.unavailable': 'DeepSeek balance unavailable: {reason}',
        'reason.signed-out': 'Not signed in to a DeepSeek account',
        'reason.no-key': 'No DeepSeek API key is configured',
        'reason.unauthorized': 'The credential is invalid or expired',
        'reason.rate-limited': 'Too many requests. Try again later',
        'reason.timeout': 'The request timed out',
        'reason.network': 'Network error',
        'reason.http-error': 'Service unavailable (HTTP {status})',
        'reason.bad-response': 'Unexpected balance response',
        'reason.service-unavailable': 'Balance lookup is unavailable in this environment',
        'reason.forbidden': 'Access denied',
        'reason.unavailable': 'The DeepSeek account balance is temporarily unavailable',
        'reason.unsupported-provider': 'Unsupported model provider',
        'reason.bad-request': 'Malformed request',
        'reason.internal-error': 'Internal error',
        'reason.unknown': 'Unknown error',
      },
    }

    const CSS_TEXT = [
      '.dsb-anchor { position: relative; display: inline-flex; min-width: 0; font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); }',
      '.dsb-pill { display: inline-flex; align-items: center; gap: 6px; box-sizing: border-box; max-width: 100%; min-width: 0; padding: 1px 8px; border: none; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); font: inherit; font-variant-numeric: tabular-nums; line-height: inherit; white-space: nowrap; cursor: pointer; }',
      '@media (hover: hover) { .dsb-pill:hover { background: var(--dsw-alias-interactive-bg-hover, transparent); color: var(--dsw-alias-label-secondary); } }',
      '.dsb-pill:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary))); outline-offset: 1px; }',
      '.dsb-pill[aria-busy="true"] { cursor: progress; }',
      '.dsb-icon { display: block; width: 14px; height: 14px; flex: none; }',
      '.dsb-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }',
      // Mirrors the native TurnUsagePanel .trigger recipe verbatim (asar:
      // dsh-client-ui-chat/src/client/chat/TurnUsagePanel.module.css) so the
      // inline spend reads with the exact usage-pill typography: 12px secondary
      // font, tabular numerals, tertiary resting color, 15px glyph, and the
      // interactive-bg hover fill the native pills use.
      '.dsb-msg-session { display: inline-flex; align-items: center; gap: 4px; min-width: 0; height: calc(28px + var(--dsh-content-font-delta, 0px)); margin: 0 -6px; padding: 6px 8px; border: none; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-tertiary); font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); font-variant-numeric: tabular-nums; line-height: calc(24px + var(--dsh-content-font-delta, 0px)); white-space: nowrap; cursor: pointer; user-select: none; -webkit-user-select: none; }',
      '@media (hover: hover) { .dsb-msg-session:hover { background: var(--dsw-alias-interactive-bg-hover); } }',
      '.dsb-msg-session[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-hover); }',
      '.dsb-msg-session:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary))); outline-offset: 1px; }',
      '.dsb-msg-coin { width: calc(15px + var(--dsh-content-font-delta, 0px)); height: calc(15px + var(--dsh-content-font-delta, 0px)); flex: none; }',
      // Mirrors stat-dialog.module.css .panel/.title/.titleRule/.details.
      // Anchored exactly like the native TurnUsagePanel (stat-dialog.module.css):
      // fixed panel bound to the trigger via position-anchor, bottom edge 8px
      // above the anchor top, with safe position-try fallbacks. No JS scroll
      // tracking — the browser keeps it glued to the anchor, flips it when
      // there is no room above, and parks it safely when the anchor leaves
      // the viewport; scrolling back restores it in place.
      '.dsb-msg-pop { z-index: 1100; box-sizing: border-box; border-radius: var(--dsw-radius-lg); background: var(--dsw-specific-menu); width: max-content; min-width: min(300px, 100vw - 24px); max-width: min(440px, 100vw - 24px); backdrop-filter: var(--dsw-menu-backdrop-filter); --dsw-elevation-stroke-color: var(--dsw-alias-border-l1); box-shadow: var(--dsw-elevation-prominent); color: var(--dsw-alias-label-secondary); cursor: default; max-height: calc(100dvh - 12px - max(12px, var(--dsh-frame-overlay-top, 12px))); --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2); --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2); position-area: none; top: max(12px, var(--dsh-frame-overlay-top, 12px)); bottom: calc(anchor(top) + 8px); left: anchor(left); position-try-fallbacks: --dsb-stat-window, --dsb-stat-opposite, --dsb-stat-wide-opposite, --dsb-stat-tall, --dsb-stat-viewport; border: 0; place-self: end start; height: fit-content; min-height: 0; margin: 0; padding: 16px; font-size: 12px; line-height: 18px; position: fixed; right: 12px; overflow: hidden auto; }',
      '@position-try --dsb-stat-window { position-area: none; top: max(12px, var(--dsh-frame-overlay-top, 12px)); bottom: calc(anchor(top) + 8px); left: 12px; right: 12px; margin: 0; align-self: safe end; justify-self: safe end; }',
      '@position-try --dsb-stat-opposite { top: calc(anchor(bottom) + 8px); bottom: 12px; align-self: start; }',
      '@position-try --dsb-stat-wide-opposite { top: calc(anchor(bottom) + 8px); bottom: 12px; left: 12px; right: 12px; align-self: start; justify-self: safe end; }',
      '@position-try --dsb-stat-tall { position-area: none; top: max(12px, var(--dsh-frame-overlay-top, 12px)); bottom: 12px; left: anchor(left); right: 12px; margin: 0; align-self: safe start; justify-self: start; }',
      '@position-try --dsb-stat-viewport { position-area: none; inset: max(12px, var(--dsh-frame-overlay-top, 12px)) 12px 12px; margin: 0; align-self: safe start; justify-self: safe end; }',
      '.dsb-msg-pop-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 8px; color: var(--dsw-alias-label-primary); font-weight: 500; }',
      '.dsb-msg-pop-headlabel { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }',
      '.dsb-msg-pop-head .dsb-msg-coin { width: 14px; height: 14px; }',
      '.dsb-msg-pop-total { margin-left: auto; font-variant-numeric: tabular-nums; }',
      '.dsb-msg-pop-rule { margin-bottom: 10px; border-top: 0.5px solid var(--dsw-alias-border-l2); }',
      '.dsb-msg-pop-rows { display: grid; grid-template-columns: minmax(76px, auto) minmax(0, 1fr); gap: 6px 16px; margin: 0; }',
      '.dsb-msg-pop-key { min-width: 0; color: var(--dsw-alias-label-tertiary); }',
      '.dsb-msg-pop-value { min-width: 0; margin: 0; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; text-align: right; }',
      '.dsb-warn { color: var(--dsw-alias-state-warn-primary, currentColor); font-size: 12px; line-height: 1; flex: none; }',
      '.dsb-phase { flex: none; font-size: 12px; line-height: 1; font-weight: 600; }',
      '.dsb-phase-peak { color: var(--dsw-alias-state-error-primary, currentColor); }',
      '.dsb-phase-offpeak { color: var(--dsw-alias-state-success-primary, currentColor); }',
      '.dsb-pop { position: absolute; bottom: calc(100% + 8px); left: 0; z-index: 1100; box-sizing: border-box; display: flex; flex-direction: column; gap: 6px; width: max-content; min-width: min(232px, 100vw - 24px); max-width: min(360px, 100vw - 24px); padding: 16px; border: 0; border-radius: var(--dsw-radius-lg); background: var(--dsw-specific-menu); backdrop-filter: var(--dsw-menu-backdrop-filter); --dsw-elevation-stroke-color: var(--dsw-alias-border-l1); box-shadow: var(--dsw-elevation-prominent); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; text-align: left; white-space: normal; cursor: default; }',
      '.dsb-pop-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 2px; color: var(--dsw-alias-label-primary); font-weight: 500; }',
      '.dsb-pop-head-label { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }',
      '.dsb-pop-head-value { font-variant-numeric: tabular-nums; }',
      '.dsb-pop-rule { border-top: 0.5px solid var(--dsw-alias-border-l2); margin-bottom: 4px; }',
      '.dsb-pop-rows { display: grid; grid-template-columns: minmax(76px, auto) minmax(0, 1fr); gap: 6px 16px; color: var(--dsw-alias-label-tertiary); }',
      '.dsb-pop-key { min-width: 0; }',
      '.dsb-pop-value { color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; text-align: right; min-width: 0; }',
      '.dsb-pop-phase-peak { color: var(--dsw-alias-state-error-primary, currentColor); font-weight: 500; }',
      '.dsb-pop-phase-offpeak { color: var(--dsw-alias-state-success-primary, currentColor); font-weight: 500; }',
      '.dsb-pop-note { color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); font-size: 11px; line-height: 16px; }',
      '.dsb-pop-warn { color: var(--dsw-alias-state-warn-primary, currentColor); }',
      '.dsb-pop-refresh { align-self: flex-end; margin-top: 2px; padding: 2px 8px; border: none; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--dsw-alias-label-secondary, var(--dsw-alias-label-tertiary)); font: inherit; font-size: 12px; cursor: pointer; }',
      '@media (hover: hover) { .dsb-pop-refresh:hover { background: var(--dsw-alias-interactive-bg-hover, transparent); color: var(--dsw-alias-label-primary, var(--dsw-alias-label-secondary)); } }',
      '.dsb-pop-refresh:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary))); outline-offset: 1px; }',
      '.dsb-spin { display: inline-block; width: 12px; height: 12px; margin-right: 6px; border: 2px solid currentColor; border-right-color: transparent; border-bottom-color: transparent; border-radius: 50%; vertical-align: -2px; animation: dsb-spin-rotate 0.8s linear infinite; }',
      '@keyframes dsb-spin-rotate { to { transform: rotate(1turn); } }',
      '.dsb-sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }',
    ].join('\n')

    function groupThousands(digits) {
      return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    }

    /**
     * Format with the same two-decimal, sub-cent rules as the account settings
     * page, rounding down so the pill never claims more than the balance.
     */
    function formatMoney(value, currency) {
      const amount = Number(value)
      if (!Number.isFinite(amount)) return ''
      const symbol = CURRENCY_SYMBOLS[currency] ?? `${String(currency || '')} `
      if (amount === 0) return `${symbol}0.00`
      if (amount > 0 && amount < 0.01) return `<${symbol}0.01`
      if (amount < 0 && amount > -0.01) return `-${symbol}0.01`
      const sign = amount < 0 ? '-' : ''
      const cents = Math.floor(Math.abs(amount) * 100 + 1e-7)
      const whole = Math.floor(cents / 100)
      const fraction = String(cents % 100).padStart(2, '0')
      return `${sign}${symbol}${groupThousands(String(whole))}.${fraction}`
    }

    function readWallets(value) {
      if (!Array.isArray(value)) return []
      const wallets = []
      for (const item of value) {
        if (item === null || typeof item !== 'object') continue
        const total = Number(item.total)
        if (!Number.isFinite(total)) continue
        const currency = typeof item.currency === 'string' ? item.currency : ''
        wallets.push({
          currency,
          total,
          recharge: Number(item.recharge) || 0,
          bonus: Number(item.bonus) || 0,
        })
      }
      return wallets
    }

    function amountsOf(wallets, field) {
      return wallets.map(wallet => formatMoney(wallet[field], wallet.currency)).filter(Boolean).join(' · ')
    }

    /**
     * Normalize the host's `todayUsed` payload into { ok: true, cost, currency }
     * when the usage query succeeded, { ok: false, error } when it failed, or
     * null when there is nothing to show (older host, absent field).
     */
    function readTodayUsed(payload) {
      const value = payload !== null && typeof payload === 'object' ? payload.todayUsed : null
      if (value === null || typeof value !== 'object') return null
      if (value.ok === true) {
        const cost = Number(value.cost)
        if (!Number.isFinite(cost)) return null
        return { ok: true, cost, currency: typeof value.currency === 'string' ? value.currency : 'CNY' }
      }
      if (value.ok === false) {
        const error = value.error !== null && typeof value.error === 'object' && typeof value.error.code === 'string'
          ? value.error
          : { code: 'unknown' }
        return { ok: false, error }
      }
      return null
    }

    /**
     * Daily usage cost with up to four decimals (a day of DeepSeek usage is
     * usually well under ¥1), keeping at least two like formatMoney; amounts
     * below half a cent round to the "<¥0.01" marker instead of ¥0.00.
     */
    function formatCost(value, currency) {
      const amount = Number(value)
      if (!Number.isFinite(amount)) return ''
      const symbol = CURRENCY_SYMBOLS[currency] ?? `${String(currency || '')} `
      if (amount === 0) return `${symbol}0.00`
      if (amount > 0 && amount < 0.00005) return `<${symbol}0.01`
      if (amount < 0 && amount > -0.00005) return `-${symbol}0.01`
      const sign = amount < 0 ? '-' : ''
      const [whole, fraction = ''] = Math.abs(amount).toFixed(4).split('.')
      const trimmed = fraction.replace(/0+$/, '')
      const digits = trimmed.length >= 2 ? trimmed : trimmed.padEnd(2, '0')
      return `${sign}${symbol}${groupThousands(whole)}.${digits}`
    }

    function formatTime(timestamp) {
      const date = new Date(timestamp)
      if (Number.isNaN(date.getTime())) return ''
      const pad = value => String(value).padStart(2, '0')
      return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    function beijingCalendar(date) {
      const shifted = new Date(date.getTime() + BEIJING_UTC_OFFSET_MS)
      return {
        year: shifted.getUTCFullYear(),
        monthDay: String(shifted.getUTCMonth() + 1).padStart(2, '0') + String(shifted.getUTCDate()).padStart(2, '0'),
        weekday: shifted.getUTCDay(),
        minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
      }
    }

    function isCnHoliday(year, monthDay) {
      const spec = CN_HOLIDAYS[year]
      if (typeof spec !== 'string') return false
      for (const part of spec.split(',')) {
        const dash = part.indexOf('-')
        if (dash < 0) {
          if (part === monthDay) return true
        } else if (monthDay >= part.slice(0, dash) && monthDay <= part.slice(dash + 1)) {
          return true
        }
      }
      return false
    }

    /**
     * DeepSeek billing phase at one instant: 'peak' inside the weekday
     * 09:00–12:00 / 14:00–18:00 Beijing windows (public holidays excluded),
     * 'offpeak' everywhere else.
     */
    function billingPhaseAt(date) {
      const { year, monthDay, weekday, minutes } = beijingCalendar(date)
      if (weekday < 1 || weekday > 5) return 'offpeak'
      if (isCnHoliday(year, monthDay)) return 'offpeak'
      return PEAK_WINDOWS_MINUTES.some(([start, end]) => minutes >= start && minutes < end) ? 'peak' : 'offpeak'
    }

    /** Beijing wall-clock minutes on one calendar day → UTC instant. */
    function beijingInstant(year, monthDay, minutes) {
      // monthDay is the concatenated MMDD form beijingCalendar produces.
      const monthStr = monthDay.slice(0, 2)
      const dayStr = monthDay.slice(2, 4)
      return Date.UTC(year, Number(monthStr) - 1, Number(dayStr), Math.floor(minutes / 60) - 8, minutes % 60)
    }

    /**
     * Milliseconds until the billing phase next flips: peak-window edges on
     * peak days plus day rollovers that change the day type. Ten-day scan;
     * falls back to 30 minutes if nothing flips that far out.
     */
    function nextBoundaryMs(nowMs) {
      const currentPhase = billingPhaseAt(new Date(nowMs))
      let best = Infinity
      for (let dayOffset = 0; dayOffset < 10; dayOffset += 1) {
        const cal = beijingCalendar(new Date(nowMs + dayOffset * 86400000))
        for (const minutes of [0, 540, 720, 840, 1080]) {
          const instant = beijingInstant(cal.year, cal.monthDay, minutes)
          if (instant <= nowMs) continue
          if (billingPhaseAt(new Date(instant)) !== currentPhase && instant < best) best = instant
        }
      }
      return (best === Infinity ? 30 * 60 * 1000 : best - nowMs)
    }

    function describeError(t, error) {
      if (error === null || typeof error !== 'object') return t('reason.unknown')
      const code = typeof error.code === 'string' ? error.code : 'unknown'
      if (code === 'http-error') return t('reason.http-error', { status: error.status == null ? '?' : String(error.status) })
      const key = `reason.${code}`
      const text = t(key)
      return text === key ? t('reason.unknown') : text
    }

    function CoinIcon() {
      return h('svg', {
        className: 'dsb-icon', viewBox: '0 0 36 36', width: 14, height: 14,
        'aria-hidden': 'true', focusable: 'false',
      },
        h('circle', { cx: 18, cy: 18, r: 15, fill: '#E3A72F' }),
        h('circle', { cx: 18, cy: 18, r: 13.4, fill: '#F0BE4D', stroke: '#B47C1F', strokeWidth: 1.6 }),
        h('circle', { cx: 18, cy: 18, r: 10.7, fill: 'none', stroke: '#FFE19A', strokeWidth: 0.9, opacity: 0.75 }),
        h('path', {
          d: 'M12.4 10.6 18 17.2l5.6-6.6M18 17.2v8.4M13.6 18.4h8.8M13.6 22h8.8',
          fill: 'none', stroke: '#FFF7E2', strokeWidth: 2.3, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    // Per-session sessionCost cache so switching conversations paints the
    // footer chips from cache immediately and refreshes in the background.
    const SESSION_COST_CACHE = new Map()

    // Shared footer-row helpers: the cost chip and the provider-agnostic
    // duration chip both pair transcript DOM footers with session turns.
    const MSG_CLASS = 'dsb-msg-session'
    const DUR_ATTR = 'data-dsb-duration'
    // The native clock is date-aware (message-chrome formatMessageClock):
    // same-day rows show a bare "HH:mm", older rows prefix a date such as
    // "12月25日 22:53" or "2025年12月25日 22:53". Key footers by the trailing
    // HH:mm only, or every non-today row silently stops pairing.
    const CLOCK_TAIL_RE = /(?:^|\s)(\d{1,2}):(\d{2})\s*$/
    const clockKeyOf = (text) => {
      const match = CLOCK_TAIL_RE.exec(String(text ?? '').trim())
      if (match === null) return null
      const hour = Number(match[1])
      const minute = Number(match[2])
      if (hour > 23 || minute > 59) return null
      return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
    }
    // Both chip effects run in the same debounce tick after a mutation and
    // share one leaf-element scan instead of each walking the whole body.
    let footerScanVersion = 0
    let footerCache = { version: -1, skipClass: '', list: [] }
    const findFooters = (skipClass) => {
      if (footerCache.version === footerScanVersion && footerCache.skipClass === skipClass) return footerCache.list
      const footers = []
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT)
      while (walker.nextNode()) {
        const el = walker.currentNode
        if (el.childElementCount !== 0 || clockKeyOf(el.textContent) === null) continue
        let prev = el.previousElementSibling
        while (prev !== null && (prev.className === skipClass || prev.hasAttribute(DUR_ATTR))) prev = prev.previousElementSibling
        // Assistant footers sit in a data-clock="end" row; the usage pill
        // ("… tok") is the previous sibling when performance usage is detailed,
        // but the clock alone inside that row identifies a footer too.
        const inEndRow = el.parentElement?.parentElement?.getAttribute('data-clock') === 'end'
          || el.parentElement?.getAttribute('data-clock') === 'end'
        if ((prev !== null && typeof prev.textContent === 'string' && prev.textContent.includes('tok')) || inEndRow) footers.push(el)
      }
      footerCache = { version: footerScanVersion, skipClass, list: footers }
      return footers
    }
    const formatDur = (ms, lang) => {
      // Truncate, like the native turn footer ("用时 1 分 14 秒" for 89.6s).
      const total = Math.max(0, Math.floor(ms / 1000))
      const sec = total % 60
      const min = Math.floor(total / 60) % 60
      const hour = Math.floor(total / 3600)
      if (hour > 0) return lang === 'zh' ? `${hour} 小时 ${min} 分` : `${hour}h ${min}m`
      if (min > 0) return lang === 'zh' ? `${min} 分 ${sec} 秒` : `${min}m ${sec}s`
      return lang === 'zh' ? `${sec} 秒` : `${sec}s`
    }
    const validDur = (entry) => {
      const ms = Number(entry ? entry.durationMs : null)
      return Number.isFinite(ms) && ms > 0
    }
    const durKey = (pair) => `${pair.entry.at}:${pair.entry.durationMs}`
    // Row footers carry their HH:MM time label and every session entry carries
    // its own timestamp, so pair by minute bucket in order instead of by index:
    // virtualized transcripts render only part of the footers and index tails
    // silently misplace every chip.
    const minuteKeyOf = (ms) => {
      const d = new Date(ms)
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    }
    const pairFootersByTime = (footers, entries) => {
      // Bucket EVERY entry (unfiltered) by minute: a filtered-out entry (null
      // duration, local row, missing cost) must never shift the chips of the
      // entries after it inside the same minute bucket. Callers apply their
      // own accept test per pair when rendering.
      const timed = entries.filter((entry) => typeof entry.at === 'number')
      if (timed.length === 0) {
        // Host predates the per-entry timestamps: fall back to tail
        // alignment so chips still appear instead of vanishing.
        const offset = entries.length - footers.length
        return footers
          .map((footer, index) => ({ footer, entry: entries[Math.max(0, offset) + index], index }))
          .filter((pair) => pair.entry !== undefined)
      }
      const queue = new Map()
      for (const entry of timed) {
        const key = minuteKeyOf(entry.at)
        if (!queue.has(key)) queue.set(key, [])
        queue.get(key).push(entry)
      }
      // Virtualized transcripts unmount rows at the cut edge, so a minute bucket
      // can hold more entries than rendered footers. At the transcript bottom the
      // cut is the head (older rows unmounted): a short bucket must tail-align so
      // the oldest rendered footer never inherits the unmounted row's entry.
      // Scrolled up, the cut is the tail and the head-aligned shift is correct.
      const footersPerKey = new Map()
      for (const footer of footers) {
        const key = clockKeyOf(footer.textContent)
        if (key !== null) footersPerKey.set(key, (footersPerKey.get(key) ?? 0) + 1)
      }
      const lastFooterKey = footers.length === 0 ? '' : (clockKeyOf(footers[footers.length - 1].textContent) ?? '')
      const lastEntryKey = minuteKeyOf(timed[timed.length - 1].at)
      const tailAlign = lastFooterKey === lastEntryKey
      const seen = new Map()
      const pairs = []
      for (const footer of footers) {
        const key = clockKeyOf(footer.textContent)
        if (key === null) continue
        const bucket = queue.get(key)
        if (bucket === undefined || bucket.length === 0) continue
        const used = seen.get(key) ?? 0
        seen.set(key, used + 1)
        const total = footersPerKey.get(key) ?? 1
        const offset = tailAlign && total < bucket.length ? bucket.length - total : 0
        const entry = bucket[offset + used]
        if (entry === undefined) continue
        pairs.push({ footer, entry, index: pairs.length })
      }
      return pairs
    }
    const buildDuration = (pair, lang) => {
      const ms = Number(pair.entry ? pair.entry.durationMs : null)
      if (!Number.isFinite(ms) || ms <= 0) return null
      const text = formatDur(ms, lang)
      const seg = document.createElement('span')
      // Mirror the time label's own class so size, color and spacing follow
      // the same logic as the rest of the row; plain text, no controls.
      seg.className = pair.footer.className
      seg.setAttribute(DUR_ATTR, '1')
      seg.setAttribute('data-dkey', durKey(pair))
      seg.style.marginLeft = '8px'
      // Full turn-footer wording inline in the row: 已完成，用时 6 分 42 秒.
      seg.textContent = lang === 'zh' ? `已完成，用时 ${text}` : `Completed, took ${text}`
      return seg
    }

    /**
     * A composer-dock pill between the built-in usage pill (order 1) and the
     * context meter that the composer renders right after the dock slot.
     * Renders nothing for every provider except the two official DeepSeek
     * routes; local and third-party models stay clean.
     */
    const EMPTY_SESSION_STATUS = new Map()
    const useSessionStatusFallback = (selector) => selector(EMPTY_SESSION_STATUS)

    function BalancePill({ useBalanceModel, useSessionStatus = useSessionStatusFallback, sessionId, t, getLocale }) {
      const provider = useBalanceModel(state => (
        state && state.current && typeof state.current.provider === 'string' ? state.current.provider : null
      ))
      const eligible = provider === ACCOUNT_PROVIDER || provider === API_KEY_PROVIDER
      // Host running state is true for the whole turn and false once it has
      // ended (completed, failed or cancelled). This replaces the old
      // per-closed-step signal, which refreshed the wallet many times inside
      // one long thinking/tool-call turn.
      const running = useSessionStatus((snapshot) => {
        if (!snapshot || typeof snapshot.get !== 'function' || typeof sessionId !== 'string') return undefined
        const status = snapshot.get(sessionId)
        return status && typeof status === 'object' ? status.running : undefined
      })
      const [data, setData] = useState(null)
      const [durCost, setDurCost] = useState(null)
      // durTick drives the sessionCost refetch (turn end + bounded self-heal).
      // turnTick additionally refreshes the wallet/today-used snapshot once.
      const [durTick, setDurTick] = useState(0)
      const [turnTick, setTurnTick] = useState(0)
      const healRef = useRef({ key: '', attempts: 0, at: 0 })
      const [announcement, setAnnouncement] = useState('')
      const [phaseNow, setPhaseNow] = useState(() => Date.now())
      const [open, setOpen] = useState(false)
      const manualRefresh = useRef({ active: false, sawLoading: false })
      const lastRunningRef = useRef({ sessionId, running })
      const lastProviderRef = useRef(null)
      const triggerRef = useRef(null)
      const lastFetchStart = useRef(0)
      const pendingManual = useRef(false)
      const pendingManualTimer = useRef(0)
      const anchorRef = useRef(null)
      const popupRef = useRef(null)
      const getLocaleRef = useRef(getLocale)
      getLocaleRef.current = getLocale

      // The phase is piecewise constant, so wake exactly at the next flip
      // (peak-window edge or day-type rollover) instead of ticking.
      useEffect(() => {
        if (!eligible) return undefined
        let timer = 0
        const reschedule = () => {
          window.clearTimeout(timer)
          timer = window.setTimeout(() => {
            setPhaseNow(Date.now())
            reschedule()
          }, nextBoundaryMs(Date.now()))
        }
        reschedule()
        // Safety net for frozen/suspended tabs: recompute from the local
        // clock when the page becomes visible again. Pure UI, no requests.
        const onVisible = () => {
          if (document.visibilityState === 'visible') setPhaseNow(Date.now())
        }
        document.addEventListener('visibilitychange', onVisible)
        return () => {
          window.clearTimeout(timer)
          document.removeEventListener('visibilitychange', onVisible)
        }
      }, [eligible])
      const phase = billingPhaseAt(new Date(phaseNow))

      // The details card is click-opened (the hover title box is gone); an
      // outside press or Escape closes it again.
      useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          const anchor = anchorRef.current
          if (anchor !== null && typeof anchor.contains === 'function' && anchor.contains(event.target)) return
          setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      // Edge-aware horizontal placement (same logic as local-model-health):
      // the card sits at left: 0 of the anchor; near the viewport edges shift
      // it just enough to stay fully on screen.
      useEffect(() => {
        if (!open) return undefined
        const place = () => {
          const pop = popupRef.current
          const anchor = anchorRef.current
          if (pop === null || anchor === null) return
          pop.style.left = ''
          const a = anchor.getBoundingClientRect()
          const width = pop.offsetWidth
          const margin = 12
          const vw = window.innerWidth
          let left = 0
          if (a.left + width > vw - margin) left = vw - margin - width - a.left
          if (a.left + left < margin) left = margin - a.left
          pop.style.left = `${left}px`
        }
        place()
        window.addEventListener('resize', place)
        window.addEventListener('scroll', place, true)
        return () => {
          window.removeEventListener('resize', place)
          window.removeEventListener('scroll', place, true)
        }
      }, [open])

      // Derived before every effect: effect dependency arrays are evaluated
      // during render, so a const declared below them would hit a TDZ error
      // and crash the whole pill.
      const current = data && data.provider === provider ? data : null
      const wallets = current ? current.wallets : []
      const hasWallets = wallets.length > 0
      const todayUsed = current ? current.todayUsed : null

      // A turn-end transition (same session, true → false) refreshes both the
      // wallet snapshot and the per-session cost fold exactly once. Switching
      // sessions or spurious undefined/false transitions never count.
      useEffect(() => {
        const previous = lastRunningRef.current
        lastRunningRef.current = { sessionId, running }
        if (previous.sessionId === sessionId && previous.running === true && running === false) {
          setDurTick(value => value + 1)
          setTurnTick(value => value + 1)
        }
      }, [sessionId, running])

      // Provider-agnostic per-turn duration: every session (local included)
      // fetches its own session cost and paints a plain-text duration after
      // each assistant footer. The balance pill above stays cloud-only.
      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') return undefined
        let alive = true
        let controller = null
        const cached = SESSION_COST_CACHE.get(sessionId)
        if (cached !== undefined) {
          // Touch on read so the map behaves as LRU, not FIFO.
          SESSION_COST_CACHE.delete(sessionId)
          SESSION_COST_CACHE.set(sessionId, cached)
          setDurCost(cached)
        }
        // Uncached session: drop the previous session's turns right away so
        // live footers can never be paired against another session's costs.
        else setDurCost(null)
        const load = async () => {
          if (!alive) return
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          if (controller !== null) return
          const abort = new AbortController()
          controller = abort
          try {
            const lang = typeof getLocale === 'function' ? getLocale() : 'en'
            // sessionOnly: the duration chip never needs wallets or today-used
            // data, so this fetch must not hit the official balance/usage APIs.
            const url = `${ROUTE}?provider=${encodeURIComponent(provider)}&locale=${encodeURIComponent(lang)}&sessionId=${encodeURIComponent(sessionId)}&sessionOnly=1`
            const response = await fetch(url, {
              signal: abort.signal,
              headers: { accept: 'application/json' },
              credentials: 'same-origin',
            })
            const body = await response.json()
            if (!alive) return
            const next = body && typeof body.sessionCost === 'object' && body.sessionCost !== null ? body.sessionCost : null
            if (next !== null) {
              SESSION_COST_CACHE.delete(sessionId)
              SESSION_COST_CACHE.set(sessionId, next)
              // LRU cap: Map keeps insertion order; drop the oldest entries
              // so a long-lived process cannot grow the cache without bound.
              while (SESSION_COST_CACHE.size > 50) SESSION_COST_CACHE.delete(SESSION_COST_CACHE.keys().next().value)
              // Entry budget: a thousand-message session carries ~1k allTurns
              // entries plus the same number of cloud `turns`; count both so
              // fifty such sessions cannot stack up hundreds of MB.
              const entryTotal = () => {
                let n = 0
                for (const value of SESSION_COST_CACHE.values()) {
                  n += (Array.isArray(value.allTurns) ? value.allTurns.length : 0) + (Array.isArray(value.turns) ? value.turns.length : 0)
                }
                return n
              }
              let evictions = 0
              while (entryTotal() > 200000 && SESSION_COST_CACHE.size > 1 && evictions < 60) {
                SESSION_COST_CACHE.delete(SESSION_COST_CACHE.keys().next().value)
                evictions += 1
              }
            }
            setDurCost(next)
          } catch {
            if (alive) setDurCost(null)
          } finally {
            controller = null
          }
        }
        load()
        const onVisible = () => {
          if (document.visibilityState === 'visible') load()
        }
        document.addEventListener('visibilitychange', onVisible)
        // Long backstop only: real updates arrive via the debounced step tick,
        // the pairing self-heal and visibility changes; a short poll would just
        // re-read unchanged session logs.
        const timer = window.setInterval(load, 120000)
        return () => {
          alive = false
          if (controller !== null) controller.abort()
          document.removeEventListener('visibilitychange', onVisible)
          window.clearInterval(timer)
        }
      }, [sessionId, provider, durTick])
      useEffect(() => {
        const removeDurSpans = () => {
          const stale = document.querySelectorAll(`[${DUR_ATTR}]`)
          for (let index = 0; index < stale.length; index++) stale[index].remove()
        }
        const placeDur = () => {
          const all = durCost && Array.isArray(durCost.allTurns) ? durCost.allTurns : []
          const footers = findFooters(MSG_CLASS)
          if (footers.length === 0 || all.length === 0) {
            removeDurSpans()
            return
          }
          const pairs = pairFootersByTime(footers, all)
          const renderable = pairs.filter((pair) => validDur(pair.entry))
          // Self-heal: a footer without a paired entry means this session's
          // sessionCost is stale (the turn just completed and the fresh host
          // log has not been fetched yet). Refetch a bounded number of times
          // per footer count so a turn that can never pair (missing turn/end)
          // cannot loop forever.
          if (!running && durCost !== null && footers.length > 0 && pairs.length < footers.length) {
            const healKey = `${sessionId}:${footers.length}`
            const now = Date.now()
            const heal = healRef.current
            if (heal.key !== healKey) {
              heal.key = healKey
              heal.attempts = 0
            }
            if (heal.attempts < 2 && now - heal.at >= 2000) {
              heal.at = now
              heal.attempts += 1
              setDurTick(value => value + 1)
            }
          }
          const existing = document.querySelectorAll(`[${DUR_ATTR}]`)
          if (existing.length === renderable.length && renderable.every((pair, index) => existing[index].getAttribute('data-dkey') === durKey(pair) && existing[index].previousElementSibling === pair.footer)) return
          removeDurSpans()
          const lang = typeof getLocale === 'function' && getLocale() === 'zh' ? 'zh' : 'en'
          for (const pair of renderable) {
            const seg = buildDuration(pair, lang)
            // Directly after the time label: 用量 · ¥ · 时间 · 用时.
            if (seg !== null) pair.footer.parentElement.insertBefore(seg, pair.footer.nextSibling)
          }
        }
        placeDur()
        // Debounced like the cost observer: streaming transcripts mutate on
        // every token flush; a full transcript scan per batch is wasted work.
        let durTimer = 0
        const observer = new MutationObserver(() => {
          footerScanVersion += 1
          window.clearTimeout(durTimer)
          durTimer = window.setTimeout(placeDur, 250)
        })
        observer.observe(document.body, { childList: true, subtree: true })
        return () => {
          window.clearTimeout(durTimer)
          observer.disconnect()
        }
      }, [durCost, running])

      // Every cloud DeepSeek reply gets a monochrome outlined coin plus its
      // whole-turn spend inline before the message's time label (the usage pill sits
      // immediately before it). The glyph copies the row's native text styling
      // and opens a cache-split details card on click, mirroring the native
      // menu chrome. Every step is guarded so a surprise in the transcript can
      // never take the composer pill down with it; the observer self-terminates
      // because a pass that changes nothing is a no-op and stops touching DOM.
      useEffect(() => {
        if (!eligible) return undefined
        try {
          const CLASS = MSG_CLASS
          const POP_CLASS = 'dsb-msg-pop'
          let popup = null
          let popOwner = null
          // Each trigger chip gets a unique CSS anchor name (the native
          // TurnUsagePanel does the same with --dsh-stat-<useId>); the open
          // popover binds to it via position-anchor and the browser handles
          // all follow/flip/hide behavior.
          let segSeq = 0
          const removeSpans = () => {
            const stale = document.querySelectorAll(`.${CLASS}`)
            for (let index = 0; index < stale.length; index++) stale[index].remove()
          }
          const closePop = () => {
            if (popup !== null) popup.remove()
            if (popOwner !== null) popOwner.setAttribute('aria-expanded', 'false')
            popup = null
            popOwner = null
          }
          const makeCoin = () => {
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
            svg.setAttribute('class', 'dsb-msg-coin')
            svg.setAttribute('viewBox', '0 0 36 36')
            svg.setAttribute('width', '12')
            svg.setAttribute('height', '12')
            svg.setAttribute('aria-hidden', 'true')
            svg.setAttribute('focusable', 'false')
            const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
            circle.setAttribute('cx', '18')
            circle.setAttribute('cy', '18')
            circle.setAttribute('r', '14.5')
            circle.setAttribute('fill', 'none')
            circle.setAttribute('stroke', 'currentColor')
            circle.setAttribute('stroke-width', '2')
            svg.appendChild(circle)
            const mark = document.createElementNS('http://www.w3.org/2000/svg', 'path')
            mark.setAttribute('d', 'M13 12l5 6 5-6M18 18v7M14 19.5h8M14 23h8')
            mark.setAttribute('fill', 'none')
            mark.setAttribute('stroke', 'currentColor')
            mark.setAttribute('stroke-width', '2')
            mark.setAttribute('stroke-linecap', 'round')
            svg.appendChild(mark)
            return svg
          }
          const pushRow = (rows, key, value) => {
            const k = document.createElement('span')
            k.className = 'dsb-msg-pop-key'
            k.textContent = key
            const v = document.createElement('span')
            v.className = 'dsb-msg-pop-value'
            v.textContent = value
            rows.appendChild(k)
            rows.appendChild(v)
          }
          const turnTitleOf = (turn) => {
            const steps = Number(turn && turn.steps)
            return Number.isFinite(steps) && steps > 0
              ? t('pop.turn.titleSteps', { steps: String(steps) })
              : t('pop.turn.title')
          }
          const buildPop = (turn) => {
            const pop = document.createElement('div')
            pop.className = POP_CLASS
            const head = document.createElement('div')
            head.className = 'dsb-msg-pop-head'
            const headLabel = document.createElement('span')
            headLabel.className = 'dsb-msg-pop-headlabel'
            headLabel.appendChild(makeCoin())
            const title = document.createElement('span')
            title.textContent = turnTitleOf(turn)
            headLabel.appendChild(title)
            head.appendChild(headLabel)
            const total = document.createElement('span')
            total.className = 'dsb-msg-pop-total'
            total.textContent = formatCost(turn.cost, 'CNY')
            head.appendChild(total)
            pop.appendChild(head)
            const rule = document.createElement('div')
            rule.className = 'dsb-msg-pop-rule'
            pop.appendChild(rule)
            const rows = document.createElement('div')
            rows.className = 'dsb-msg-pop-rows'
            const parts = [
              [t('pop.cacheHit'), turn.hitCost],
              [t('pop.cacheMiss'), turn.missCost],
              [t('pop.output'), turn.outCost],
            ]
            for (const [key, value] of parts) {
              if (typeof value === 'number' && Number.isFinite(value)) pushRow(rows, key, formatCost(value, 'CNY'))
            }
            pushRow(rows, t('pop.total'), formatCost(turn.cost, 'CNY'))
            pop.appendChild(rows)
            return pop
          }
          const openPop = (segment, turn) => {
            closePop()
            popup = buildPop(turn)
            popOwner = segment
            document.body.appendChild(popup)
            segment.setAttribute('aria-expanded', 'true')
            popup.style.positionAnchor = segment.style.anchorName
          }
          const pairKey = (pair) => `${pair.index}:${pair.entry.cost}:${pair.entry.hitCost}:${pair.entry.missCost}:${pair.entry.outCost}`
          const buildSegment = (pair) => {
            const segment = document.createElement('span')
            segment.className = CLASS
            segment.style.anchorName = '--dsb-stat-' + String(++segSeq)
            segment.setAttribute('data-key', pairKey(pair))
            segment.setAttribute('data-idx', String(pair.index))
            segment.setAttribute('role', 'button')
            segment.setAttribute('aria-haspopup', 'dialog')
            segment.setAttribute('tabindex', '0')
            segment.setAttribute('aria-label', `${turnTitleOf(pair.entry)} ${formatCost(pair.entry.cost, 'CNY')}`)
            // Typography, color and glyph size come from the CSS recipe that
            // mirrors the native .trigger rule. The box height alone is copied
            // from the neighboring usage pill's measured rect: row-level
            // overrides can resize the native trigger, and a one-number copy
            // keeps the hover/selected box exactly as tall as the pill's.
            let pill = pair.footer.previousElementSibling
            while (pill !== null && pill.className === CLASS) pill = pill.previousElementSibling
            if (pill !== null) {
              try {
                const rect = pill.getBoundingClientRect()
                if (rect.height > 0) {
                  segment.style.boxSizing = 'border-box'
                  segment.style.height = `${rect.height}px`
                }
              } catch { /* the CSS height stands when layout is unavailable */ }
            }
            segment.appendChild(makeCoin())
            const amount = document.createElement('span')
            amount.className = 'dsb-msg-session-label'
            amount.textContent = formatCost(pair.entry.cost, 'CNY')
            segment.appendChild(amount)
            segment.addEventListener('click', (event) => {
              if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
              if (popup !== null && popOwner === segment) closePop()
              else openPop(segment, pair.entry)
            })
            return segment
          }
          const place = () => {
            // Same provider-agnostic fetch source as the duration chip, so the
            // cost chip paints from cache on session switch too.
            const all = durCost && Array.isArray(durCost.allTurns) ? durCost.allTurns : []
            const cloudCount = durCost && Number.isFinite(Number(durCost.cloudCount)) ? durCost.cloudCount : 0
            if (cloudCount <= 0) {
              closePop()
              removeSpans()
              return
            }
            const footers = findFooters(MSG_CLASS)
            if (footers.length === 0 || all.length === 0) {
              closePop()
              removeSpans()
              return
            }
            // Per-message pairing by the row's time label: a cloud turn with
            // tool steps emits one footer per step, and virtualized transcripts
            // render only part of them, so index pairing misplaces or drops
            // chips; the time label is the stable join key.
            const pairs = pairFootersByTime(footers, all)
            const renderable = pairs.filter((pair) => pair.entry.cloud === true && Number.isFinite(Number(pair.entry.cost)))
            const existing = document.querySelectorAll(`.${CLASS}`)
            if (existing.length === renderable.length) {
              let match = true
              for (let index = 0; index < renderable.length && match; index++) {
                match = existing[index].getAttribute('data-key') === pairKey(renderable[index])
                  && existing[index].nextSibling === renderable[index].footer
              }
              if (match) return
            }
            closePop()
            removeSpans()
            for (const pair of renderable) {
              pair.footer.parentElement.insertBefore(buildSegment(pair), pair.footer)
            }
          }
          const onPointerDown = (event) => {
            if (popup === null) return
            const target = event.target
            if (target === popup) return
            if (target !== null && typeof popup.contains === 'function' && popup.contains(target)) return
            if (popOwner !== null && target !== null && typeof popOwner.contains === 'function' && popOwner.contains(target)) return
            closePop()
          }
          const onKeyDown = (event) => {
            if (event.key === 'Escape') closePop()
          }
          place()
          let timer = 0
          const observer = new MutationObserver(() => {
            footerScanVersion += 1
            window.clearTimeout(timer)
            timer = window.setTimeout(place, 250)
          })
          observer.observe(document.body, { childList: true, subtree: true })
          document.addEventListener('pointerdown', onPointerDown)
          document.addEventListener('keydown', onKeyDown)
          return () => {
            window.clearTimeout(timer)
            observer.disconnect()
            document.removeEventListener('pointerdown', onPointerDown)
            document.removeEventListener('keydown', onKeyDown)
            closePop()
            removeSpans()
          }
        } catch {
          return undefined
        }
      }, [eligible, durCost, t])
      // Announce the outcome of a user-initiated refresh through a polite live
      // region. A manual refresh must first pass through its loading state so
      // the pre-click value is never announced as the new result.
      useEffect(() => {
        const manual = manualRefresh.current
        if (!manual.active) return
        if (data === null || data.provider !== provider) return
        if (data.loading) {
          manual.sawLoading = true
          return
        }
        if (!manual.sawLoading) return
        manual.active = false
        manual.sawLoading = false
        const text = data.wallets.map(wallet => formatMoney(wallet.total, wallet.currency)).filter(Boolean).join(' · ')
        const withBadge = data.available === false ? `${text} · ${t('insufficient.badge')}` : text
        if (data.error) {
          const reason = describeError(t, data.error)
          setAnnouncement(data.wallets.length > 0
            ? t('aria.stale', { amount: withBadge, reason })
            : t('unavailable.aria.reason', { reason }))
        } else if (data.wallets.length > 0) {
          setAnnouncement(data.available === false ? t('aria.insufficient', { amount: text }) : t('aria.amount', { amount: text }))
        }
      }, [data, provider, t])

      useEffect(() => {
        if (!eligible) {
          lastProviderRef.current = null
          triggerRef.current = null
          setOpen(false)
          setData(prev => (prev === null ? prev : null))
          return undefined
        }

        let alive = true
        let timer = 0
        let controller = null
        let queued = false

        function applyError(requestProvider, error) {
          setData(prev => (
            prev && prev.provider === requestProvider
              ? { ...prev, loading: false, error }
              : { provider: requestProvider, loading: false, wallets: [], fetchedAt: 0, error, available: true, todayUsed: null }
          ))
        }

        async function load() {
          if (!alive) return
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          if (controller !== null) {
            queued = true
            return
          }
          const abort = new AbortController()
          controller = abort
          lastFetchStart.current = Date.now()
          const requestProvider = provider
          setData(prev => (
            prev && prev.provider === requestProvider
              ? { ...prev, loading: true, error: null }
              : { provider: requestProvider, loading: true, wallets: [], fetchedAt: 0, error: null, available: true, todayUsed: null }
          ))
          try {
            let locale = 'en'
            try {
              const readLocale = getLocaleRef.current
              if (typeof readLocale === 'function') locale = String(readLocale() || 'en')
            } catch { /* the request still works with the default locale */ }
            // The wallet snapshot is provider-level, not session-level. Do not
            // send sessionId: the per-session sessionCost fold is fetched by
            // the sessionOnly arm, so every request does exactly one job.
            const url = `${ROUTE}?provider=${encodeURIComponent(requestProvider)}&locale=${encodeURIComponent(locale)}`
            const response = await fetch(url, {
              method: 'GET',
              headers: { accept: 'application/json' },
              credentials: 'same-origin',
              cache: 'no-store',
              signal: abort.signal,
            })
            let payload = null
            try {
              payload = await response.json()
            } catch {
              payload = null
            }
            if (!alive || abort.signal.aborted) return
            const wallets = payload && payload.ok === true ? readWallets(payload.wallets) : []
            if (response.ok && payload && payload.ok === true && wallets.length > 0) {
              const next = {
                provider: requestProvider,
                loading: false,
                error: null,
                wallets,
                todayUsed: readTodayUsed(payload),
                available: payload.available !== false,
                fetchedAt: Number(payload.fetchedAt) || Date.now(),
              }
              balanceCache.delete(requestProvider)
              balanceCache.set(requestProvider, next)
              while (balanceCache.size > BALANCE_CACHE_MAX) balanceCache.delete(balanceCache.keys().next().value)
              setData(next)
              return
            }
            const error = payload && payload.error && typeof payload.error === 'object' && typeof payload.error.code === 'string'
              ? payload.error
              : { code: response.ok ? 'bad-response' : 'http-error', status: response.status }
            applyError(requestProvider, error)
          } catch {
            if (!alive || abort.signal.aborted) return
            applyError(requestProvider, { code: 'network' })
          } finally {
            if (controller === abort) controller = null
            if (alive && queued) {
              // One coalesced follow-up per 1.5s window, never a chain.
              queued = false
              timer = window.setTimeout(() => {
                if (alive) void load()
              }, HINT_DELAY_MS)
            }
          }
        }

        const trigger = () => { void load() }
        triggerRef.current = trigger
        // Paint the provider-level cache immediately. Refresh when there is no
        // cache, when the provider changed, or when the cached snapshot is old;
        // a quick model/session switch within the same provider reuses it.
        const cached = balanceCache.get(provider)
        const providerChanged = lastProviderRef.current !== provider
        lastProviderRef.current = provider
        if (cached !== undefined) setData(cached)
        const cachedAt = cached !== undefined ? Number(cached.fetchedAt) : NaN
        const cacheAge = Number.isFinite(cachedAt) ? Date.now() - cachedAt : Infinity
        if (cached === undefined || providerChanged || cacheAge >= BALANCE_CACHE_TTL_MS) void load()
        const onFocus = () => { void load() }
        const onOnline = () => { void load() }
        window.addEventListener('focus', onFocus)
        window.addEventListener('online', onOnline)

        return () => {
          alive = false
          if (triggerRef.current === trigger) triggerRef.current = null
          window.removeEventListener('focus', onFocus)
          window.removeEventListener('online', onOnline)
          window.clearTimeout(timer)
          if (controller !== null) controller.abort()
        }
      }, [eligible, provider])

      // Refresh the wallet/today-used once when the turn just ended. Declared
      // after the main effect so triggerRef is already assigned on that render.
      useEffect(() => {
        if (turnTick === 0 || !eligible) return
        const trigger = triggerRef.current
        if (trigger !== null) trigger()
      }, [turnTick, eligible])

      if (!eligible) return null

      const loading = current === null || current.loading
      const stale = hasWallets && current.error != null
      const insufficient = hasWallets && current.available === false
      const refreshNow = () => {
        manualRefresh.current = { active: true, sawLoading: false }
        setAnnouncement('')
        const fire = () => {
          const fn = triggerRef.current
          if (fn !== null) fn()
        }
        const since = Date.now() - lastFetchStart.current
        if (since >= MANUAL_DEBOUNCE_MS) {
          fire()
        } else if (!pendingManual.current) {
          // Keep accepting clicks, but collapse them into a single deferred
          // fetch at the end of the debounce window.
          pendingManual.current = true
          window.clearTimeout(pendingManualTimer.current)
          pendingManualTimer.current = window.setTimeout(() => {
            pendingManual.current = false
            fire()
          }, MANUAL_DEBOUNCE_MS - since)
        }
      }
      const amountText = hasWallets
        ? wallets.map(wallet => formatMoney(wallet.total, wallet.currency)).filter(Boolean).join(' · ')
        : ''
      let label
      if (hasWallets) label = insufficient ? `${amountText} · ${t('insufficient.badge')}` : amountText
      else if (current && current.error) label = t('unavailable')
      else label = t('checking')

      let ariaLabel
      if (hasWallets) {
        if (stale) ariaLabel = t('aria.stale', { amount: label, reason: describeError(t, current.error) })
        else if (insufficient) ariaLabel = t('aria.insufficient', { amount: amountText })
        else ariaLabel = t('aria.amount', { amount: label })
      } else if (current && current.error) {
        ariaLabel = t('unavailable.aria.reason', { reason: describeError(t, current.error) })
      } else {
        ariaLabel = t('loading.aria')
      }
      const phaseName = phase === 'peak' ? t('phase.name.peak') : t('phase.name.offpeak')
      ariaLabel = `${t('aria.phase', { phase: phaseName })} ${ariaLabel}`

      const popRows = []
      if (hasWallets) {
        popRows.push(h('span', { className: 'dsb-pop-key' }, t('pop.recharge')))
        popRows.push(h('span', { className: 'dsb-pop-value' }, amountsOf(wallets, 'recharge')))
        popRows.push(h('span', { className: 'dsb-pop-key' }, t('pop.bonus')))
        popRows.push(h('span', { className: 'dsb-pop-value' }, amountsOf(wallets, 'bonus')))
        // Per-session spend row: read the session-keyed cache at render time so
        // switching conversations never paints another session's total (the
        // durCost state can still hold the previous session for one frame
        // before its effect resets it).
        const cardSessionCost = typeof sessionId === 'string' && sessionId !== ''
          ? SESSION_COST_CACHE.get(sessionId)
          : null
        if (cardSessionCost !== null && typeof cardSessionCost === 'object') {
          const sessionTotal = Number(cardSessionCost.total)
          const sessionText = Number.isFinite(sessionTotal)
            ? formatCost(sessionTotal, typeof cardSessionCost.currency === 'string' ? cardSessionCost.currency : 'CNY')
            : '--'
          popRows.push(h('span', { className: 'dsb-pop-key' }, t('pop.sessionTotal')))
          popRows.push(h('span', {
            className: 'dsb-pop-value',
            title: t('title.session', { amount: sessionText }),
          }, sessionText))
        }
        if (todayUsed !== null && typeof todayUsed === 'object') {
          const usedText = todayUsed.ok === true ? formatCost(todayUsed.cost, todayUsed.currency) : '--'
          popRows.push(h('span', { className: 'dsb-pop-key' }, t('pop.todayUsed')))
          popRows.push(h('span', {
            className: 'dsb-pop-value',
            title: todayUsed.ok === true
              ? t('title.todayUsed', { amount: usedText })
              : t('title.todayUsed.unavailable', { reason: describeError(t, todayUsed.error) }),
          }, usedText))
        }
        if (current.fetchedAt) {
          popRows.push(h('span', { className: 'dsb-pop-key' }, t('pop.updated')))
          popRows.push(h('span', { className: 'dsb-pop-value' }, formatTime(current.fetchedAt)))
        }
        popRows.push(h('span', { className: 'dsb-pop-key' }, t('pop.phase')))
        popRows.push(h('span', {
          className: phase === 'peak' ? 'dsb-pop-value dsb-pop-phase-peak' : 'dsb-pop-value dsb-pop-phase-offpeak',
        }, phase === 'peak' ? t('phase.peak') : t('phase.offpeak')))
      }
      const popNotes = []
      if (hasWallets) popNotes.push(h('div', { className: 'dsb-pop-note' }, phase === 'peak' ? t('title.phase.peak') : t('title.phase.offpeak')))
      if (stale) {
        popNotes.push(h('div', { className: 'dsb-pop-note dsb-pop-warn' }, `${t('title.stale')} · ${t('title.refreshFailed', { reason: describeError(t, current.error) })}`))
      }
      if (insufficient) popNotes.push(h('div', { className: 'dsb-pop-note dsb-pop-warn' }, t('title.insufficient')))
      if (current && current.error && !hasWallets) {
        popNotes.push(h('div', { className: 'dsb-pop-note dsb-pop-warn' }, t('title.unavailable', { reason: describeError(t, current.error) })))
      }
      return h(React.Fragment, null,
        h('style', { dangerouslySetInnerHTML: { __html: CSS_TEXT } }),
        h('span', { className: 'dsb-anchor', ref: anchorRef },
          h('span', { className: 'dsb-sr', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' }, announcement),
          h('button', {
            type: 'button',
            className: stale ? 'dsb-pill dsb-pill-stale' : 'dsb-pill',
            'data-dsh-deepseek-balance': 'pill',
            'aria-label': ariaLabel,
            'aria-busy': loading ? 'true' : undefined,
            'aria-haspopup': 'dialog',
            'aria-expanded': open ? 'true' : 'false',
            onClick: () => setOpen(value => !value),
          },
            h('span', {
              className: phase === 'peak' ? 'dsb-phase dsb-phase-peak' : 'dsb-phase dsb-phase-offpeak',
              'aria-hidden': 'true',
            }, phase === 'peak' ? t('phase.peak') : t('phase.offpeak')),
            h(CoinIcon),
            h('span', { className: 'dsb-label' }, label),
            stale ? h('span', { className: 'dsb-warn', 'aria-hidden': 'true' }, '⚠') : null,
          ),
          open ? h('div', { ref: popupRef, className: 'dsb-pop', role: 'dialog', 'aria-label': t('pop.title') },
            h('div', { className: 'dsb-pop-head' },
              h('span', { className: 'dsb-pop-head-label' }, h(CoinIcon), t('pop.title')),
              h('span', { className: 'dsb-pop-head-value' }, label),
            ),
            h('div', { className: 'dsb-pop-rule', 'aria-hidden': 'true' }),
            hasWallets ? h('div', { className: 'dsb-pop-rows' }, popRows) : null,
            popNotes,
            h('button', { type: 'button', className: 'dsb-pop-refresh', onClick: refreshNow },
              loading ? h('span', { className: 'dsb-spin', 'aria-hidden': 'true' }) : null,
              t('pop.refresh')),
          ) : null,
        ),
      )
    }

    // A store-shaped stand-in used only when the session has no model directory
    // yet; the pill then renders nothing instead of crashing the dock.
    const EMPTY_STATE = Object.freeze({ current: null })
    const EMPTY_MODEL = Object.freeze({
      getSnapshot: () => EMPTY_STATE,
      subscribe: () => () => {},
    })

    return {
      inject: ['slots', 'locale', 'modelDirectories', 'uiSession.sessionStatus'],
      apply(ctx, config) {
        ctx.effect(() => ctx.locale.register(NS, { zh: STRINGS.zh, en: STRINGS.en }), 'deepseek-balance: dictionaries')

        const getLocale = () => {
          try {
            return ctx.locale.getSnapshot().active || 'en'
          } catch {
            return 'en'
          }
        }

        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'deepseek-balance',
          // After the built-in activity (0) and usage (1) pills, and before the
          // context meter, which the composer renders right after this slot.
          order: 2,
          locale: NS,
          inject: (sessionId) => {
            let model = EMPTY_MODEL
            try {
              model = ctx.modelDirectories.directoryFor(sessionId).store
            } catch { /* keep the inert stand-in */ }
            return { hooks: { balanceModel: model }, getLocale }
          },
        }, BalancePill))
      },

      // Pure billing-phase helpers, exposed for the Node test suite; the web
      // bundle only ever reads inject/apply.
      internals: Object.freeze({
        clockKeyOf,
        beijingCalendar,
        isCnHoliday,
        billingPhaseAt,
        beijingInstant,
        nextBoundaryMs,
        CN_HOLIDAYS,
        PEAK_WINDOWS_MINUTES,
      }),
    }
  },
})
