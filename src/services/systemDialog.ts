import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Windows PowerShell 5.1 writes redirected stdout in the console code page (GBK on zh-CN),
 * not UTF-8. The script requests UTF-8; this fallback also decodes legacy GBK if a host
 * ignores that request, so Chinese folder names survive selection.
 */
export function decodePowerShellOutput(buffer: Buffer): string {
  const utf8 = buffer.toString('utf8');
  if (!utf8.includes('\uFFFD')) return utf8.trim();
  try {
    return new TextDecoder('gbk').decode(buffer).trim();
  } catch {
    return utf8.trim();
  }
}

function runPowerShell(script: string, timeoutMs: number): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const command = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${script}`;
  execFile(
    'powershell.exe',
    ['-NoProfile', '-STA', '-Command', command],
    { timeout: timeoutMs, windowsHide: true, encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 },
    (error, stdout, stderr) => {
      if (error) {
        const detail = decodePowerShellOutput(Buffer.isBuffer(stderr) ? stderr : Buffer.from(String(stderr)));
        reject(new Error(detail || error.message));
        return;
      }
      resolve(decodePowerShellOutput(Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout))));
    },
  );
  return promise;
}

const DESCRIPTIONS: Record<string, string> = {
  import: '选择要导入的照片目录',
  export: '选择照片导出目录',
  lightroom: '选择 Lightroom 预设目录（仅在确认后写入）',
  preset: '选择 Lightroom 预设目录（仅在确认后写入）',
};

/** Finds the installed Doubao desktop executable; never guesses a non-existent path. */
export async function detectDoubaoExe(): Promise<string | null> {
  const known = [
    'D:\\Doubao\\app\\Doubao.exe',
    'D:\\Doubao\\Doubao.exe',
    'C:\\Program Files\\Doubao\\Doubao.exe',
    'C:\\Program Files (x86)\\Doubao\\Doubao.exe',
    path.join(os.homedir(), 'AppData', 'Local', 'Doubao', 'Doubao.exe'),
  ];
  for (const candidate of known) {
    if (fs.existsSync(candidate)) return candidate;
  }
  if (process.platform !== 'win32') return null;
  const shortcuts = [
    path.join(os.homedir(), 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', '豆包.lnk'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Doubao.lnk'),
    'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\豆包.lnk',
    'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Doubao.lnk',
  ];
  const script = [
    '$ws=New-Object -ComObject WScript.Shell',
    `foreach($p in @(${shortcuts.map((item) => `'${item.replace(/'/g, "''")}'`).join(',')})) {`,
    '  if (Test-Path -LiteralPath $p) {',
    '    $s=$ws.CreateShortcut($p)',
    '    if ($s.TargetPath -and (Test-Path -LiteralPath $s.TargetPath)) { Write-Output $s.TargetPath; break }',
    '  }',
    '}',
  ].join('; ');
  try {
    const stdout = await runPowerShell(script, 15_000);
    const found = stdout.split(/\r?\n/).filter(Boolean)[0];
    return found && fs.existsSync(found) ? found : null;
  } catch {
    return null;
  }
}

/** Native folder picker. The returned path is the user's explicit authorization for that operation. */
export async function pickDirectory(purpose = 'import'): Promise<string | null> {
  if (process.platform !== 'win32') {
    throw new Error('当前平台不支持原生目录选择，请手动输入绝对路径');
  }
  const description = DESCRIPTIONS[purpose] || '选择目录';
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
    `$dialog.Description = '${description.replace(/'/g, "''")}'`,
    "$dialog.ShowNewFolderButton = $true",
    "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }",
  ].join('; ');
  try {
    const selected = await runPowerShell(script, 300_000);
    if (!selected) return null;
    if (!fs.existsSync(selected)) {
      throw new Error(`所选目录不存在: ${selected}`);
    }
    return selected;
  } catch (error) {
    throw new Error(`目录选择失败: ${(error as Error).message}`);
  }
}
