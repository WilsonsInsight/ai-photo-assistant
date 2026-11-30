import type { AiCompletionRequest, AiCompletionResult } from '../../src/ai/provider';
import { FakeProvider, fakeResult } from './app';

export function taskProvider(
  override?: (request: AiCompletionRequest, index: number) => AiCompletionResult | Promise<AiCompletionResult> | null,
): FakeProvider {
  return new FakeProvider(async (request, index) => {
    const custom = override?.(request, index);
    if (custom) return custom;
    const text = request.userText;
    if (text.includes('请为这张照片打分')) {
      return fakeResult({
        score: 7,
        reason: '构图平衡，主体明确，色彩自然。',
        dimensions: { composition: 8, theme: 7, color: 7, technical: 6 },
      });
    }
    if (text.includes('为这张照片生成中文标签')) {
      return fakeResult({ tags: ['城市', '夜景', '霓虹', '街道', '蓝调', '建筑'] });
    }
    if (text.includes('设计一套可执行的调色方案')) {
      return fakeResult({
        params: { exposure: 0.6, contrast: 20, temperature: 20, vibrance: 15, clarity: 10 },
        reason: '适当提亮并增强冷暖对比。',
      });
    }
    if (text.includes('给出一个裁切建议')) {
      return fakeResult({
        x: 0.1,
        y: 0.1,
        width: 0.7,
        height: 0.7,
        aspect: '3:2',
        reason: '保留主体并留出呼吸空间。',
        confidence: 0.82,
      });
    }
    if (text.includes('推荐 1-3 个相近的摄影师或摄影风格')) {
      return fakeResult({
        theme: '城市夜景',
        certainty: 0.78,
        recommendations: [
          {
            photographer: '风格 A',
            style: '冷调城市街拍',
            reason: '画面以蓝调为主，适合冷调城市质感。',
            params: { exposure: 0.4, temperature: -30, contrast: 18, clarity: 12 },
          },
          {
            photographer: '风格 B',
            style: '暖色霓虹',
            reason: '霓虹与街道对比明显。',
            params: { exposure: 0.2, temperature: 25, saturation: 10, dehaze: 8 },
          },
        ],
      });
    }
    if (text.includes('为这一组已导出的照片写一条朋友圈文案')) {
      return fakeResult({ caption: '夜色正好' });
    }
    throw new Error(`FakeProvider 未覆盖该提示: ${text.slice(0, 40)}`);
  });
}
