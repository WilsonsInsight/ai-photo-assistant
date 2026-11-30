import fs from 'node:fs/promises';
import sharp from 'sharp';
import pngToIco from 'png-to-ico';

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#20242b"/>
      <stop offset="1" stop-color="#0f1114"/>
    </linearGradient>
    <linearGradient id="ring" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#e7b066"/>
      <stop offset="1" stop-color="#b65d33"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#bg)"/>
  <circle cx="256" cy="256" r="148" fill="none" stroke="url(#ring)" stroke-width="18"/>
  <g fill="url(#ring)">
    <path d="M256 128 L292 190 L256 214 L220 190 Z"/>
    <path d="M368 190 L334 252 L300 228 L314 186 Z"/>
    <path d="M368 322 L300 322 L300 282 L338 268 Z"/>
    <path d="M256 384 L220 322 L256 298 L292 322 Z"/>
    <path d="M144 322 L178 260 L212 284 L198 326 Z"/>
    <path d="M144 190 L212 190 L212 230 L174 244 Z"/>
  </g>
  <circle cx="256" cy="256" r="46" fill="#13161a" stroke="#e7b066" stroke-width="10"/>
  <circle cx="256" cy="256" r="17" fill="#e7b066"/>
</svg>`;

await fs.mkdir('build', { recursive: true });
const pngPath = 'build/icon.png';
await sharp(Buffer.from(svg)).png().toFile(pngPath);
const ico = await pngToIco(pngPath);
await fs.writeFile('build/icon.ico', ico);
console.log(`icon written: ${pngPath}, build/icon.ico (${ico.length} bytes)`);
