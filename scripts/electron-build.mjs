import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const env = {
  ...process.env,
  CSC_IDENTITY_AUTO_DISCOVERY: 'false',
};

const nsisDir = path.resolve('tools', 'nsis');
const nsisResourcesDir = path.resolve('tools', 'nsis-resources');
if (fs.existsSync(path.join(nsisDir, 'Bin', 'makensis.exe'))) {
  env.ELECTRON_BUILDER_NSIS_DIR = nsisDir;
}
if (fs.existsSync(path.join(nsisResourcesDir, 'plugins'))) {
  env.ELECTRON_BUILDER_NSIS_RESOURCES_DIR = nsisResourcesDir;
}

const cli = path.resolve('node_modules', 'electron-builder', 'cli.js');
const child = spawn(process.execPath, [cli, '--win', '--x64', '--publish', 'never'], {
  stdio: 'inherit',
  env,
});
child.on('exit', (code) => process.exit(code ?? 1));
child.on('error', (error) => {
  console.error(error);
  process.exit(1);
});
