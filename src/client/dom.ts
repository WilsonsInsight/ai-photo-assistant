export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

export function formatNumber(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toFixed(digits);
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function usageText(usage: { promptTokens: number | null; completionTokens: number | null; totalTokens: number | null; source: string; costUsd?: number | null } | null | undefined): string {
  if (!usage) return 'Token 用量：未知';
  if (usage.source === 'unknown') return 'Token 用量：接口未返回（未知）';
  const parts = [
    `输入 ${usage.promptTokens ?? '未知'}`,
    `输出 ${usage.completionTokens ?? '未知'}`,
    `合计 ${usage.totalTokens ?? '未知'}`,
  ];
  if (usage.costUsd !== null && usage.costUsd !== undefined) parts.push(`$${usage.costUsd.toFixed(5)}`);
  return `Token 用量：${parts.join(' / ')}`;
}

function selectorFor(selector: string): string {
  if (selector.startsWith('#') || selector.startsWith('.') || selector.startsWith('[') || selector.includes(' ')) {
    return selector;
  }
  return `#${selector}`;
}

export function $(selector: string): HTMLElement {
  const node = document.querySelector(selectorFor(selector));
  if (!node) throw new Error(`缺少元素 ${selector}`);
  return node as HTMLElement;
}

export function $input(selector: string): HTMLInputElement {
  return $(selector) as HTMLInputElement;
}

export function $select(selector: string): HTMLSelectElement {
  return $(selector) as HTMLSelectElement;
}

let toastTimer: number | undefined;

export function toast(message: string, kind: 'ok' | 'error' | 'info' = 'info'): void {
  const node = document.getElementById('toast');
  if (!node) return;
  node.textContent = message;
  node.className = `toast show ${kind === 'error' ? 'error' : kind === 'ok' ? 'ok' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    node.className = 'toast';
  }, kind === 'error' ? 7000 : 3500);
}

export function downloadUrl(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

export function debounce<Args extends unknown[]>(
  fn: (...args: Args) => void,
  delay: number,
): (...args: Args) => void {
  let timer: number | undefined;
  return (...args: Args) => {
    clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), delay);
  };
}
