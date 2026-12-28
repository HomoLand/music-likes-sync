import fs from 'node:fs/promises';
import path from 'node:path';

export const chromiumFlags = process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];

export async function findEdgePath() {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = [
    process.env.MUSIC_LIKES_SYNC_BROWSER_PATH, process.env.CHROME_PATH,
    ...[process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean)
      .flatMap((dir) => ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe'].map((file) => path.join(dir, file))),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ...['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'].flatMap((name) => dirs.map((dir) => path.join(dir, name))),
  ];
  for (const file of candidates.filter(Boolean)) {
    try {
      await fs.access(file, fs.constants.X_OK);
      if ((await fs.stat(file)).isFile()) return file;
    } catch { /* try next installation */ }
  }
  throw new Error('没有找到 Chromium、Edge 或 Chrome，请设置 MUSIC_LIKES_SYNC_BROWSER_PATH。');
}
