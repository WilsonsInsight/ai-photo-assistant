import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { CameraLookMode, GradingParams, GradingPlan } from '../domain/types';
import { NEUTRAL_GRADING_PARAMS } from '../domain/types';
import { mergeLookParams } from '../image/cameraLook';
import { atomicWrite, sanitizeFilename, uniquePath } from '../util/fs';

const XMP_NS = 'http://ns.adobe.com/camera-raw-settings/1.0/';

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function attr(name: string, value: string | number): string {
  return `crs:${name}="${xmlEscape(String(value))}"`;
}

function number(value: number, digits = 0): string {
  return digits === 0 ? String(Math.round(value)) : value.toFixed(digits);
}

/** XMP uses absolute Kelvin; the in-app engine uses the same 6500K + 55K/unit mapping. */
export function temperatureToKelvin(temperature: number): number {
  return Math.round(Math.max(2000, Math.min(12000, 6500 + temperature * 55)));
}

export function xmpAttributes(params: GradingParams, uuid = crypto.randomUUID().replace(/-/g, '').toUpperCase()): Record<string, string> {
  const attrs: Record<string, string> = {
    PresetType: 'Normal',
    Cluster: '',
    UUID: uuid,
    SupportsAmount: 'False',
    SupportsColor: 'True',
    SupportsMonochrome: 'False',
    SupportsHighDynamicRange: 'True',
    SupportsNormalDynamicRange: 'True',
    SupportsSceneReferred: 'True',
    SupportsOutputReferred: 'True',
    CameraModelRestriction: '',
    Copyright: '',
    ContactInfo: '',
    Version: '15.0',
    ProcessVersion: '15.4',
    ConvertToGrayscale: 'False',
    HasSettings: 'True',
  };
  const set = (key: keyof GradingParams, name: string, transform?: (v: number) => string) => {
    const value = params[key];
    if (Math.abs(value - NEUTRAL_GRADING_PARAMS[key]) < 1e-6) return;
    attrs[name] = transform ? transform(value) : number(value);
  };
  set('exposure', 'Exposure2012', (v) => number(v, 2));
  set('contrast', 'Contrast2012');
  set('highlights', 'Highlights2012');
  set('shadows', 'Shadows2012');
  set('whites', 'Whites2012');
  set('blacks', 'Blacks2012');
  set('vibrance', 'Vibrance');
  set('saturation', 'Saturation');
  set('clarity', 'Clarity2012');
  set('dehaze', 'Dehaze');
  set('sharpness', 'Sharpness', (v) => number(v * 1.5));
  set('noiseReduction', 'LuminanceSmoothing');
  if (Math.abs(params.temperature) > 1e-6 || Math.abs(params.tint) > 1e-6) {
    attrs.WhiteBalance = 'Custom';
    attrs.Temperature = String(temperatureToKelvin(params.temperature));
    attrs.Tint = String(Math.round(Math.max(-150, Math.min(150, params.tint * 1.5))));
  }
  return attrs;
}

export function buildXmp(params: GradingParams, title: string, uuid?: string): string {
  const attrs = xmpAttributes(params, uuid);
  const lines = Object.entries(attrs).map(([key, value]) => `    ${attr(key, value)}`);
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="AI Photo Assistant">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:crs="${XMP_NS}"
${lines.join('\n')}>
   <crs:Name>
    <rdf:Alt>
     <rdf:li xml:lang="x-default">${xmlEscape(title)}</rdf:li>
    </rdf:Alt>
   </crs:Name>
   <crs:ShortName>
    <rdf:Alt>
     <rdf:li xml:lang="x-default"/>
    </rdf:Alt>
   </crs:ShortName>
   <crs:SortName>
    <rdf:Alt>
     <rdf:li xml:lang="x-default"/>
    </rdf:Alt>
   </crs:SortName>
   <crs:Group>
    <rdf:Alt>
     <rdf:li xml:lang="x-default">AI Photo Assistant</rdf:li>
    </rdf:Alt>
   </crs:Group>
   <crs:Description>
    <rdf:Alt>
     <rdf:li xml:lang="x-default"/>
    </rdf:Alt>
   </crs:Description>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

export interface LightroomInstallResult {
  status: 'installed_file_verified';
  path: string;
  verified: boolean;
  version: string;
  attributes: Record<string, string>;
  note: string;
}

export async function installXmpPreset(input: {
  plan: GradingPlan;
  photoFilename: string;
  presetDir: string;
  lightroomVersion: string;
  lookMode?: CameraLookMode;
}): Promise<LightroomInstallResult> {
  if (!input.lightroomVersion.trim()) {
    throw new Error('请先在设置中选择 Lightroom 版本');
  }
  if (!input.presetDir.trim()) {
    throw new Error('请先授权 Lightroom 预设目录');
  }
  const dir = path.resolve(input.presetDir);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(dir);
  } catch {
    throw new Error(`预设目录不存在: ${dir}`);
  }
  if (!stat.isDirectory()) throw new Error(`预设路径不是目录: ${dir}`);
  const baseName = sanitizeFilename(
    `AI-${input.plan.styleName || path.parse(input.photoFilename).name}`,
    'AI-preset',
  );
  const target = uniquePath(dir, baseName, '.xmp');
  const uuid = crypto.randomUUID().replace(/-/g, '').toUpperCase();
  const effectiveParams = mergeLookParams(input.plan.params, input.lookMode || 'auto');
  const xml = buildXmp(effectiveParams, baseName, uuid);
  await atomicWrite(target, xml);
  const readBack = await fs.promises.readFile(target, 'utf8');
  const expected = xmpAttributes(effectiveParams, uuid);
  const verified = Object.entries(expected).every(([key, value]) =>
    readBack.includes(`crs:${key}="${xmlEscape(String(value))}"`),
  );
  if (!verified) throw new Error('预设写入后回读校验失败');
  return {
    status: 'installed_file_verified',
    path: target,
    verified,
    version: input.lightroomVersion,
    attributes: expected,
    note: '预设文件已写入用户授权目录并回读校验。若 Lightroom 正在运行，请重启 Lightroom 或在预设面板刷新；本软件不声称 Lightroom 已自动加载。',
  };
}

export function buildXmpForPlan(plan: GradingPlan, title: string, lookMode: CameraLookMode = 'auto'): string {
  return buildXmp(mergeLookParams(plan.params, lookMode), title);
}
