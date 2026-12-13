const ANSI_RE = /\x1b\[[0-9;]*m/g;
const ANSI_TOKEN_RE = /(\x1b\[[0-9;]*m)/g;
const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

// Optional Pi TUI helpers (literal specifier so Pi's jiti alias resolves it; zero-dep fallback in standalone tests)
let piTui = null;
try {
  const mod = await import('@mariozechner/pi-tui');
  if (typeof mod.visibleWidth === 'function' && typeof mod.truncateToWidth === 'function') {
    piTui = mod;
  }
} catch {
  try {
    const mod = await import('@earendil-works/pi-tui');
    if (typeof mod.visibleWidth === 'function' && typeof mod.truncateToWidth === 'function') {
      piTui = mod;
    }
  } catch {
    // Running outside Pi host (e.g. standalone node --test)
  }
}

export const TABS = [
  { id: 'squads', num: '1', label: 'Squads' },
  { id: 'experts', num: '2', label: 'Experts' },
  { id: 'windows', num: '3', label: 'Windows' },
  { id: 'guide', num: '4', label: 'Guide' },
];

function sanitizeSingleLine(s) {
  return String(s ?? '').replace(/\t/g, '   ').replace(/[\r\n]+/g, ' ');
}

function stripAnsi(s) {
  return String(s ?? '').replace(ANSI_RE, '');
}

function visibleLen(s) {
  const clean = sanitizeSingleLine(s);
  if (piTui?.visibleWidth) return piTui.visibleWidth(clean);
  return [...stripAnsi(clean)].length;
}

function padRightVisible(s, width) {
  const diff = width - visibleLen(s);
  return diff > 0 ? s + ' '.repeat(diff) : s;
}

function truncatePlain(s, maxLen) {
  const clean = sanitizeSingleLine(s);
  if (maxLen <= 0) return '';
  if (piTui?.truncateToWidth) return piTui.truncateToWidth(clean, maxLen, '…');
  const chars = [...clean];
  if (chars.length <= maxLen) return clean;
  if (maxLen === 1) return '…';
  return `${chars.slice(0, maxLen - 1).join('')}…`;
}

function truncateAnsiSafe(s, maxLen) {
  const clean = sanitizeSingleLine(s);
  if (maxLen <= 0) return '';
  if (piTui?.truncateToWidth) return piTui.truncateToWidth(clean, maxLen, '…');
  if (visibleLen(clean) <= maxLen) return clean;
  if (maxLen === 1) return '…';
  const limit = maxLen - 1;
  let used = 0;
  let out = '';
  let sawAnsi = false;
  for (const part of clean.split(ANSI_TOKEN_RE)) {
    if (!part) continue;
    if (part.startsWith('\x1b[')) {
      out += part;
      sawAnsi = true;
      continue;
    }
    const chars = [...part];
    if (used + chars.length <= limit) {
      out += part;
      used += chars.length;
    } else {
      out += chars.slice(0, Math.max(0, limit - used)).join('');
      used = limit;
      break;
    }
  }
  return `${out}…${sawAnsi ? '\x1b[0m' : ''}`;
}

function tailSlicePlain(s, maxCols) {
  const clean = sanitizeSingleLine(s);
  if (maxCols <= 0) return '';
  if (visibleLen(clean) <= maxCols) return clean;
  if (maxCols <= 1) return '…';
  const chars = [...clean];
  let acc = '';
  for (let i = chars.length - 1; i >= 0; i--) {
    const next = chars[i] + acc;
    if (visibleLen(`…${next}`) > maxCols) break;
    acc = next;
  }
  return `…${acc}`;
}

function wrapPlain(text, width) {
  const maxLen = Math.max(8, width);
  const out = [];
  for (const rawLine of String(text ?? '').replace(/\r\n/g, '\n').replace(/\t/g, '   ').split('\n')) {
    if (!rawLine.trim()) {
      out.push('');
      continue;
    }
    const leadMatch = /^(\s*)/.exec(rawLine);
    const indent = leadMatch ? leadMatch[1].slice(0, Math.min(8, Math.floor(maxLen / 4))) : '';
    const words = rawLine.trim().split(/\s+/);
    let cur = indent;
    for (const w of words) {
      const candidate = cur === indent ? `${indent}${w}` : `${cur} ${w}`;
      if (visibleLen(candidate) <= maxLen) {
        cur = candidate;
      } else {
        if (cur !== indent) out.push(cur);
        if (visibleLen(`${indent}${w}`) > maxLen) {
          out.push(truncatePlain(`${indent}${w}`, maxLen));
          cur = indent;
        } else {
          cur = `${indent}${w}`;
        }
      }
    }
    if (cur !== indent) out.push(cur);
  }
  return out.length ? out : [''];
}

function safeFg(theme, token, text) {
  try {
    if (theme && typeof theme.fg === 'function') return theme.fg(token, text);
  } catch {
    // Fallback to plain text if token is unsupported
  }
  return text;
}

function isKey(data, name) {
  if (typeof data !== 'string' || !data) return false;
  if (piTui?.matchesKey) {
    const piKeyName =
      name === 'ctrlC'
        ? 'ctrl+c'
        : name === 'shiftTab'
          ? 'shift+tab'
          : name;
    try {
      if (piTui.matchesKey(data, piKeyName)) return true;
    } catch {
      // Fall through to built-in matcher
    }
  }
  // Ignore Kitty CSI-u key-release events (:3)
  if (/^\x1b\[[^a-zA-Z~]*:3[a-zA-Z~]$/.test(data)) return false;
  if (name === 'up') return data === '\x1b[A' || data === '\x1bOA' || /^\x1b\[1;\d+(?::[12])?A$/.test(data);
  if (name === 'down') return data === '\x1b[B' || data === '\x1bOB' || /^\x1b\[1;\d+(?::[12])?B$/.test(data);
  if (name === 'right') return data === '\x1b[C' || data === '\x1bOC' || /^\x1b\[1;\d+(?::[12])?C$/.test(data);
  if (name === 'left') return data === '\x1b[D' || data === '\x1bOD' || /^\x1b\[1;\d+(?::[12])?D$/.test(data);
  if (name === 'pageUp') return /^\x1b\[5(?:;\d+(?::[12])?)?~$/.test(data);
  if (name === 'pageDown') return /^\x1b\[6(?:;\d+(?::[12])?)?~$/.test(data);
  if (name === 'enter') return data === '\r' || data === '\n' || /^\x1b\[(?:13|57414)(?:;\d+(?::[12])?)?u$/.test(data);
  if (name === 'escape') return data === '\x1b' || /^\x1b\[27(?:;\d+(?::[12])?)?u$/.test(data);
  if (name === 'ctrlC') return data === '\x03' || /^\x1b\[99;(?:5|69|133)(?::[12])?u$/.test(data);
  if (name === 'tab') return data === '\t' || /^\x1b\[9(?:;(?:1|65|129)(?::[12])?)?u$/.test(data);
  if (name === 'shiftTab') return data === '\x1b[Z' || /^\x1b\[9;(?:2|66|130)(?::[12])?u$/.test(data);
  if (name === 'backspace') return data === '\x7f' || data === '\b' || /^\x1b\[127(?:;\d+(?::[12])?)?u$/.test(data);
  return false;
}

/**
 * Single floating modal overlay for Captain's View inside Pi.
 * Owns tab switching, searchable lists, scrollable readers, inline inputs, confirms, and live busy timers.
 */
export class CaptainModal {
  constructor(tui, theme, isCancelKey) {
    this.tui = tui;
    this.theme = theme;
    this.isCancelKey = isCancelKey || ((d) => isKey(d, 'escape'));
    this.focused = true;
    this.disposed = false;

    this.mode = 'idle'; // 'list' | 'reader' | 'input' | 'confirm' | 'busy'
    this.tab = 'squads';
    this.breadcrumb = '';
    this.subtitle = '';
    this.notice = '';
    this.noticeTone = 'muted';

    // List state
    this.items = [];
    this.cursor = 0;
    this.listOffset = 0;
    this.positions = new Map(); // cursor memory per viewKey
    this.viewKey = '';
    this.allowSearch = true;
    this.allowTabSwitch = true;
    this.allowRefresh = false;
    this.allowToggleAll = false;
    this.allowCleanup = false;
    this.escLabel = 'Close';
    this.searching = false;
    this.searchQuery = '';

    // Reader state
    this.readerText = '';
    this.readerScroll = 0;
    this.readerActions = [];
    this.readerActionIdx = 0;

    // Input state
    this.inputLabel = '';
    this.inputPlaceholder = '';
    this.inputValue = '';
    this.inputOptional = false;
    this.inputSubmitLabel = 'Save';

    // Busy state
    this.busyTitle = '';
    this.busyStartMs = 0;
    this.busyFrame = 0;
    this.busyTimer = null;
    this.cancelBusy = null;

    this.resolve = null;
  }

  requestRender() {
    if (!this.disposed && typeof this.tui?.requestRender === 'function') {
      this.tui.requestRender();
    }
  }

  setNotice(text, tone = 'muted') {
    this.notice = text || '';
    this.noticeTone = tone;
    this.requestRender();
  }

  clearNotice() {
    this.notice = '';
    this.noticeTone = 'muted';
  }

  _settle(value) {
    const fn = this.resolve;
    this.resolve = null;
    if (this.mode === 'list' && this.viewKey) {
      const filtered = this._filteredItems();
      const chosen = filtered[this.cursor];
      if (chosen?.id) this.positions.set(this.viewKey, chosen.id);
    }
    this.mode = 'idle';
    this.searching = false;
    this.searchQuery = '';
    fn?.(value);
    this.requestRender();
  }

  _filteredItems() {
    if (!this.searchQuery) return this.items;
    const q = this.searchQuery.toLowerCase();
    return this.items.filter((item) => {
      const hay = `${item.label || ''} ${item.detail || ''} ${item.badge || ''} ${item.id || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }

  selectView({
    tab = 'squads',
    viewKey,
    breadcrumb = '',
    subtitle = '',
    items = [],
    allowSearch = true,
    allowTabSwitch = true,
    allowRefresh = false,
    allowToggleAll = false,
    allowCleanup = false,
    escLabel = 'Close',
  }) {
    if (this.disposed) return Promise.resolve({ type: 'close' });
    this.mode = 'list';
    this.tab = tab;
    this.viewKey = viewKey || `${tab}:${breadcrumb}`;
    this.breadcrumb = breadcrumb;
    this.subtitle = subtitle;
    this.items = items;
    this.allowSearch = allowSearch;
    this.allowTabSwitch = allowTabSwitch;
    this.allowRefresh = allowRefresh;
    this.allowToggleAll = allowToggleAll;
    this.allowCleanup = allowCleanup;
    this.escLabel = escLabel;
    this.searching = false;
    this.searchQuery = '';

    const savedId = this.positions.get(this.viewKey);
    const savedIdx = savedId ? items.findIndex((it) => it.id === savedId) : -1;
    this.cursor = savedIdx >= 0 ? savedIdx : 0;
    this.listOffset = 0;

    return new Promise((resolve) => {
      this.resolve = resolve;
      this.requestRender();
    });
  }

  showReader({
    tab = 'guide',
    breadcrumb = '',
    subtitle = '',
    text = '',
    actions = [],
    allowTabSwitch = false,
    allowRefresh = false,
    escLabel = 'Back',
  }) {
    if (this.disposed) return Promise.resolve({ type: 'close' });
    this.mode = 'reader';
    this.tab = tab;
    this.breadcrumb = breadcrumb;
    this.subtitle = subtitle;
    this.readerText = text;
    this.readerScroll = 0;
    this.readerActions = actions;
    this.readerActionIdx = 0;
    this.allowTabSwitch = allowTabSwitch;
    this.allowRefresh = allowRefresh;
    this.escLabel = escLabel;

    return new Promise((resolve) => {
      this.resolve = resolve;
      this.requestRender();
    });
  }

  promptInput({ tab, breadcrumb = '', label = '', placeholder = '', optional = false, submitLabel = 'Save' }) {
    if (this.disposed) return Promise.resolve(undefined);
    this.mode = 'input';
    this.tab = tab;
    this.breadcrumb = breadcrumb;
    this.subtitle = '';
    this.inputLabel = label;
    this.inputPlaceholder = placeholder;
    this.inputValue = '';
    this.inputOptional = optional;
    this.inputSubmitLabel = submitLabel;
    this.allowTabSwitch = false;
    this.clearNotice();

    return new Promise((resolve) => {
      this.resolve = resolve;
      this.requestRender();
    });
  }

  promptConfirm({ tab, breadcrumb = '', message = '', confirmLabel = 'Confirm' }) {
    if (this.disposed) return Promise.resolve(false);
    this.mode = 'confirm';
    this.tab = tab;
    this.breadcrumb = breadcrumb;
    this.subtitle = '';
    this.readerText = message;
    this.readerScroll = 0;
    this.readerActions = [
      { id: 'cancel', label: 'Cancel' },
      { id: 'confirm', label: confirmLabel },
    ];
    this.readerActionIdx = 0; // cancel-first default
    this.allowTabSwitch = false;
    this.clearNotice();

    return new Promise((resolve) => {
      this.resolve = (res) => resolve(res?.type === 'action' && res.actionId === 'confirm');
      this.requestRender();
    });
  }

  async busy(tab, title, work) {
    if (this.disposed) throw new Error('Cancelled.');
    const controller = new AbortController();
    this.mode = 'busy';
    this.tab = tab;
    this.breadcrumb = '';
    this.subtitle = '';
    this.busyTitle = title;
    this.busyStartMs = Date.now();
    this.busyFrame = 0;
    this.clearNotice();
    this.cancelBusy = () => {
      if (!controller.signal.aborted) {
        controller.abort(new Error('Cancelled.'));
        this.setNotice('Cancelling…', 'warning');
      }
    };
    this.busyTimer = setInterval(() => {
      this.busyFrame = (this.busyFrame + 1) % SPINNER.length;
      this.requestRender();
    }, 180);
    this.busyTimer.unref?.();
    this.requestRender();

    try {
      return await work(controller.signal);
    } finally {
      if (this.busyTimer) {
        clearInterval(this.busyTimer);
        this.busyTimer = null;
      }
      this.cancelBusy = null;
      if (this.mode === 'busy') this.mode = 'idle';
      this.requestRender();
    }
  }

  _tryTabShortcut(data) {
    if (!this.allowTabSwitch) return false;
    if (data === '1' || data === '2' || data === '3' || data === '4') {
      const target = TABS[Number(data) - 1]?.id;
      if (target && target !== this.tab) {
        this._settle({ type: 'tab', tab: target });
        return true;
      }
      return true;
    }
    if (isKey(data, 'tab')) {
      const idx = TABS.findIndex((t) => t.id === this.tab);
      const next = TABS[(idx + 1) % TABS.length].id;
      this._settle({ type: 'tab', tab: next });
      return true;
    }
    if (isKey(data, 'shiftTab')) {
      const idx = TABS.findIndex((t) => t.id === this.tab);
      const prev = TABS[(idx + TABS.length - 1) % TABS.length].id;
      this._settle({ type: 'tab', tab: prev });
      return true;
    }
    return false;
  }

  handleInput(data) {
    if (this.mode === 'busy') {
      if (isKey(data, 'ctrlC') || isKey(data, 'escape') || this.isCancelKey(data)) {
        this.cancelBusy?.();
      }
      return;
    }
    if (!this.resolve) return;

    if (this.mode === 'input') {
      if (isKey(data, 'ctrlC') || isKey(data, 'escape') || this.isCancelKey(data)) {
        this._settle(undefined);
        return;
      }
      if (isKey(data, 'enter')) {
        const val = this.inputValue.trim();
        if (!val && !this.inputOptional) {
          this.setNotice('Please enter a value (or press Esc to cancel).', 'warning');
          return;
        }
        this._settle(val);
        return;
      }
      if (isKey(data, 'backspace')) {
        const chars = [...this.inputValue];
        chars.pop();
        this.inputValue = chars.join('');
        this.clearNotice();
        this.requestRender();
        return;
      }
      if (typeof data === 'string' && data.length > 0) {
        const isBracketedPaste = data.startsWith('\x1b[200~');
        const cleaned = isBracketedPaste
          ? data.replace(/^\x1b\[200~/, '').replace(/\x1b\[201~$/, '')
          : data;
        if (isBracketedPaste || !cleaned.startsWith('\x1b')) {
          const hasSubmit = !isBracketedPaste && /[\r\n]/.test(cleaned);
          const printable = cleaned.replace(/[\r\n\t]+/g, ' ').replace(/[\x00-\x1f\x7f]/g, '');
          if (printable) {
            this.inputValue += printable;
            this.clearNotice();
            this.requestRender();
          }
          if (hasSubmit) {
            const val = this.inputValue.trim();
            if (!val && !this.inputOptional) {
              this.setNotice('Please enter a value (or press Esc to cancel).', 'warning');
              return;
            }
            this._settle(val);
          }
        }
      }
      return;
    }

    if (this.mode === 'list') {
      if (this.searching) {
        if (isKey(data, 'ctrlC')) {
          this._settle({ type: 'close' });
          return;
        }
        if (isKey(data, 'escape')) {
          this.searching = false;
          this.searchQuery = '';
          this.cursor = 0;
          this.listOffset = 0;
          this.requestRender();
          return;
        }
        if (isKey(data, 'backspace')) {
          const chars = [...this.searchQuery];
          chars.pop();
          this.searchQuery = chars.join('');
          this.cursor = 0;
          this.listOffset = 0;
          this.requestRender();
          return;
        }
        if (!isKey(data, 'up') && !isKey(data, 'down') && !isKey(data, 'enter') && typeof data === 'string') {
          const isBracketedPaste = data.startsWith('\x1b[200~');
          const cleaned = isBracketedPaste
            ? data.replace(/^\x1b\[200~/, '').replace(/\x1b\[201~$/, '')
            : data;
          if (isBracketedPaste || !cleaned.startsWith('\x1b')) {
            const printable = cleaned.replace(/[\r\n\t]+/g, ' ').replace(/[\x00-\x1f\x7f]/g, '');
            if (printable) {
              this.searchQuery += printable;
              this.cursor = 0;
              this.listOffset = 0;
              this.requestRender();
              return;
            }
          }
        }
      }

      if (!this.searching && this._tryTabShortcut(data)) return;

      if (!this.searching && this.allowSearch && data === '/') {
        this.searching = true;
        this.searchQuery = '';
        this.cursor = 0;
        this.listOffset = 0;
        this.requestRender();
        return;
      }
      if (!this.searching && this.allowRefresh && (data === 'r' || data === 'R')) {
        this._settle({ type: 'refresh' });
        return;
      }
      if (!this.searching && this.allowToggleAll && (data === 'a' || data === 'A')) {
        this._settle({ type: 'toggleAll' });
        return;
      }
      if (!this.searching && this.allowCleanup && (data === 'c' || data === 'C')) {
        this._settle({ type: 'cleanup' });
        return;
      }
      if (
        isKey(data, 'ctrlC') ||
        isKey(data, 'escape') ||
        this.isCancelKey(data) ||
        (!this.searching && (data === 'q' || data === 'Q'))
      ) {
        this._settle({ type: 'close' });
        return;
      }

      const filtered = this._filteredItems();
      if (isKey(data, 'up') || (!this.searching && data === 'k')) {
        if (filtered.length > 0) {
          this.cursor = (this.cursor - 1 + filtered.length) % filtered.length;
          this.requestRender();
        }
        return;
      }
      if (isKey(data, 'down') || (!this.searching && data === 'j')) {
        if (filtered.length > 0) {
          this.cursor = (this.cursor + 1) % filtered.length;
          this.requestRender();
        }
        return;
      }
      if (isKey(data, 'enter')) {
        const picked = filtered[this.cursor];
        if (picked) {
          this._settle({ type: 'select', item: picked });
        }
        return;
      }
      return;
    }

    if (this.mode === 'reader' || this.mode === 'confirm') {
      if (this.mode === 'reader' && this._tryTabShortcut(data)) return;
      if (this.mode === 'reader' && this.allowRefresh && (data === 'r' || data === 'R')) {
        this._settle({ type: 'refresh' });
        return;
      }
      if (
        isKey(data, 'ctrlC') ||
        isKey(data, 'escape') ||
        this.isCancelKey(data) ||
        (this.mode === 'reader' && (data === 'q' || data === 'Q'))
      ) {
        this._settle({ type: 'close' });
        return;
      }
      if (isKey(data, 'pageUp')) {
        this.readerScroll = Math.max(0, this.readerScroll - 8);
        this.requestRender();
        return;
      }
      if (isKey(data, 'pageDown')) {
        this.readerScroll += 8;
        this.requestRender();
        return;
      }
      if (this.mode === 'confirm') {
        if (isKey(data, 'left') || isKey(data, 'up') || isKey(data, 'shiftTab')) {
          this.readerActionIdx = (this.readerActionIdx - 1 + this.readerActions.length) % this.readerActions.length;
          this.requestRender();
          return;
        }
        if (isKey(data, 'right') || isKey(data, 'down') || isKey(data, 'tab')) {
          this.readerActionIdx = (this.readerActionIdx + 1) % this.readerActions.length;
          this.requestRender();
          return;
        }
        if (isKey(data, 'enter')) {
          const action = this.readerActions[this.readerActionIdx];
          this._settle({ type: 'action', actionId: action.id });
          return;
        }
        return;
      }

      if (isKey(data, 'up') || data === 'k') {
        this.readerScroll = Math.max(0, this.readerScroll - 1);
        this.requestRender();
        return;
      }
      if (isKey(data, 'down') || data === 'j') {
        this.readerScroll += 1;
        this.requestRender();
        return;
      }
      if (this.readerActions.length > 0) {
        if (this.readerActions.length > 1 && (isKey(data, 'left') || (!this.allowTabSwitch && isKey(data, 'shiftTab')))) {
          this.readerActionIdx = (this.readerActionIdx - 1 + this.readerActions.length) % this.readerActions.length;
          this.requestRender();
          return;
        }
        if (this.readerActions.length > 1 && (isKey(data, 'right') || (!this.allowTabSwitch && isKey(data, 'tab')))) {
          this.readerActionIdx = (this.readerActionIdx + 1) % this.readerActions.length;
          this.requestRender();
          return;
        }
        if (isKey(data, 'enter')) {
          const action = this.readerActions[this.readerActionIdx];
          this._settle({ type: 'action', actionId: action.id });
          return;
        }
      } else if (!this.allowTabSwitch && isKey(data, 'enter')) {
        this._settle({ type: 'close' });
        return;
      }
    }
  }

  _footerText() {
    if (this.mode === 'busy') return 'Esc Cancel';
    if (this.mode === 'input') return `Enter ${this.inputSubmitLabel} · Esc Cancel`;
    if (this.mode === 'confirm') return '←→ Choose · Enter Select · Esc Cancel';
    if (this.mode === 'reader') {
      const parts = ['↑↓/PgUp/PgDn Scroll'];
      if (this.readerActions.length > 1) parts.push('←→ Choose · Enter Select');
      else if (this.readerActions.length === 1) parts.push(`Enter ${this.readerActions[0].label}`);
      if (this.allowTabSwitch) parts.push('1-4/Tab Switch');
      parts.push(`Esc ${this.escLabel}`);
      return parts.join(' · ');
    }
    if (this.searching) return 'Type to filter · ↑↓ Move · Enter Open · Esc Clear search';
    const parts = [];
    if (this.items.length > 0) parts.push('↑↓ Move', 'Enter Open');
    if (this.allowSearch) parts.push('/ Search');
    if (this.allowToggleAll) parts.push('a All/Current');
    if (this.allowCleanup) parts.push('c Clean up');
    if (this.allowRefresh) parts.push('r Refresh');
    if (this.allowTabSwitch) parts.push('1-4/Tab Switch');
    parts.push(`Esc ${this.escLabel}`);
    return parts.join(' · ');
  }

  render(width) {
    if (width < 12) return [truncatePlain("Captain's View", width)];
    const inner = width - 4;
    const termRows = this.tui?.terminal?.rows || 28;
    const maxHeight = Math.max(10, Math.min(34, Math.floor(termRows * 0.85)));
    const border = (s) => safeFg(this.theme, 'border', s);

    const frameRow = (content = '') => {
      const fitted = truncateAnsiSafe(content, inner);
      return `${border('│ ')}${padRightVisible(fitted, inner)}${border(' │')}`;
    };

    // Header
    const heading = this.breadcrumb ? `Captain's View › ${this.breadcrumb}` : "Captain's View";
    const titleChunk = ` ${truncatePlain(heading, Math.max(4, width - 6))} `;
    const topLine =
      border('╭') +
      safeFg(this.theme, 'accent', titleChunk) +
      border('─'.repeat(Math.max(0, width - 2 - visibleLen(titleChunk))) + '╮');

    // Tab bar
    const tabBar = TABS.map((t) => {
      const label = `${t.num} ${t.label}`;
      return t.id === this.tab
        ? safeFg(this.theme, 'accent', `[${label}]`)
        : safeFg(this.theme, 'muted', ` ${label} `);
    }).join(' ');

    const headerRows = [frameRow(tabBar)];
    if (this.subtitle) {
      headerRows.push(frameRow(safeFg(this.theme, 'muted', this.subtitle)));
    }
    headerRows.push(border(`├${'─'.repeat(width - 2)}┤`));

    const noticeRows = this.notice
      ? wrapPlain(this.notice, inner)
          .slice(0, 2)
          .map((line) => frameRow(safeFg(this.theme, this.noticeTone, line)))
      : [];
    const footerRows = [
      border(`├${'─'.repeat(width - 2)}┤`),
      frameRow(safeFg(this.theme, 'dim', this._footerText())),
      border(`╰${'─'.repeat(width - 2)}╯`),
    ];

    const bodyHeight = Math.max(3, maxHeight - 1 - headerRows.length - noticeRows.length - footerRows.length);
    const bodyRows = [];

    if (this.mode === 'busy') {
      const elapsedSec = Math.max(0, Math.floor((Date.now() - this.busyStartMs) / 1000));
      const spin = safeFg(this.theme, 'accent', SPINNER[this.busyFrame]);
      bodyRows.push(frameRow(''));
      bodyRows.push(frameRow(`${spin} ${this.busyTitle}  ${safeFg(this.theme, 'dim', `${elapsedSec}s`)}`));
      bodyRows.push(frameRow(''));
    } else if (this.mode === 'input') {
      bodyRows.push(frameRow(safeFg(this.theme, 'accent', this.inputLabel)));
      if (this.inputPlaceholder) {
        bodyRows.push(frameRow(safeFg(this.theme, 'dim', this.inputPlaceholder)));
      }
      bodyRows.push(frameRow(''));
      const shownVal = tailSlicePlain(this.inputValue, Math.max(1, inner - 3));
      bodyRows.push(frameRow(`> ${shownVal}█`));
    } else if (this.mode === 'list') {
      let avail = bodyHeight;
      if (this.searching) {
        const shownQuery = tailSlicePlain(this.searchQuery, Math.max(1, inner - 9));
        bodyRows.push(frameRow(safeFg(this.theme, 'accent', `Search: ${shownQuery}█`)));
        avail = Math.max(1, avail - 1);
      }
      const filtered = this._filteredItems();
      if (filtered.length === 0) {
        bodyRows.push(
          frameRow(
            safeFg(
              this.theme,
              'muted',
              this.searchQuery ? `No matches for "${this.searchQuery}".` : 'Nothing here yet.',
            ),
          ),
        );
      } else {
        const listRows = filtered.length > avail ? Math.max(1, avail - 1) : avail;
        if (this.cursor >= filtered.length) this.cursor = filtered.length - 1;
        if (this.cursor < this.listOffset) this.listOffset = this.cursor;
        if (this.cursor >= this.listOffset + listRows) this.listOffset = this.cursor - listRows + 1;
        const visible = filtered.slice(this.listOffset, this.listOffset + listRows);
        visible.forEach((item, idx) => {
          const absIdx = this.listOffset + idx;
          const selected = absIdx === this.cursor;
          const prefix = selected ? safeFg(this.theme, 'accent', '▸ ') : '  ';
          const badge = item.badge ? `${safeFg(this.theme, item.badgeTone || 'muted', item.badge)} ` : '';
          const mainLabel = selected ? safeFg(this.theme, 'accent', item.label) : item.label;
          const detail = item.detail ? ` ${safeFg(this.theme, 'dim', item.detail)}` : '';
          bodyRows.push(frameRow(`${prefix}${badge}${mainLabel}${detail}`));
        });
        if (filtered.length > listRows) {
          const shownEnd = Math.min(filtered.length, this.listOffset + listRows);
          bodyRows.push(frameRow(safeFg(this.theme, 'dim', `Showing ${this.listOffset + 1}–${shownEnd} of ${filtered.length}`)));
        }
      }
    } else if (this.mode === 'reader' || this.mode === 'confirm') {
      const hasActions = this.readerActions.length > 0;
      const textBudget = Math.max(1, bodyHeight - (hasActions ? 3 : 1));
      const wrapped = wrapPlain(this.readerText, inner);
      const maxScroll = Math.max(0, wrapped.length - textBudget);
      this.readerScroll = Math.min(this.readerScroll, maxScroll);
      const slice = wrapped.slice(this.readerScroll, this.readerScroll + textBudget);
      for (const line of slice) {
        bodyRows.push(frameRow(line));
      }
      if (wrapped.length > textBudget) {
        const endLine = Math.min(wrapped.length, this.readerScroll + textBudget);
        bodyRows.push(
          frameRow(safeFg(this.theme, 'dim', `Lines ${this.readerScroll + 1}–${endLine} of ${wrapped.length} · PgUp/PgDn`)),
        );
      }
      if (hasActions) {
        bodyRows.push(frameRow(''));
        const buttons = this.readerActions
          .map((act, i) =>
            i === this.readerActionIdx
              ? safeFg(this.theme, 'accent', `› [${act.label}]`)
              : safeFg(this.theme, 'muted', `  [${act.label}]`),
          )
          .join('   ');
        bodyRows.push(frameRow(buttons));
      }
    }

    return [topLine, ...headerRows, ...bodyRows, ...noticeRows, ...footerRows];
  }

  invalidate() {}

  dispose() {
    this.disposed = true;
    if (this.busyTimer) {
      clearInterval(this.busyTimer);
      this.busyTimer = null;
    }
    this.cancelBusy?.();
    if (this.resolve) {
      const fn = this.resolve;
      this.resolve = null;
      fn(this.mode === 'input' ? undefined : { type: 'close' });
    }
  }
}

export async function openCaptainModal(ctx, run) {
  await ctx.ui.custom(
    (tui, theme, keys, done) => {
      const isCancel =
        keys && typeof keys.matches === 'function'
          ? (data) => {
              if (isKey(data, 'escape')) return true;
              try {
                return Boolean(keys.matches(data, 'tui.select.cancel'));
              } catch {
                return false;
              }
            }
          : (data) => isKey(data, 'escape');
      const modal = new CaptainModal(tui, theme, isCancel);
      void Promise.resolve()
        .then(() => run(modal))
        .catch((err) => {
          ctx.ui?.notify?.(`Captain's View error: ${err instanceof Error ? err.message : String(err)}`, 'error');
        })
        .finally(() => {
          modal.dispose();
          done();
        });
      return modal;
    },
    {
      overlay: true,
      overlayOptions: {
        anchor: 'center',
        width: '88%',
        maxHeight: '90%',
        margin: 1,
      },
    },
  );
}
