import { describe, expect, it } from 'vitest';
import { decodePowerShellOutput } from '../src/services/systemDialog';

describe('Windows PowerShell path encoding', () => {
  it('decodes legacy GBK output for a Chinese path', () => {
    // "C:\照片\LR COLOURFUL\r\n" as written by PowerShell 5.1 with a GBK console code page.
    const gbk = Buffer.from('433a5cd5d5c6ac5c4c5220434f4c4f555246554c0d0a', 'hex');
    expect(decodePowerShellOutput(gbk)).toBe('C:\\照片\\LR COLOURFUL');
  });

  it('keeps UTF-8 output intact after the script requests UTF-8', () => {
    expect(decodePowerShellOutput(Buffer.from('C:\\照片\\LR COLOURFUL\r\n', 'utf8'))).toBe(
      'C:\\照片\\LR COLOURFUL',
    );
  });
});
