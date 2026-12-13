import { isNative } from './apiBase';

export type WyBuildFileKind = 'apk' | 'aab' | 'archive' | 'log' | 'generic';
const safeName = (value: string) => String(value || 'download.bin').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, '-').slice(0, 150) || 'download.bin';
// DownloadManager can refuse (or silently fail) when a file with the same name already exists in the public
// Downloads folder, e.g. when the same artifact is downloaded twice. A short time suffix avoids that.
const uniqueName = (name: string) => {
  const stamp = Date.now().toString(36).slice(-5);
  const i = name.lastIndexOf('.');
  return i > 0 ? `${name.slice(0, i)}-${stamp}${name.slice(i)}` : `${name}-${stamp}`;
};
export function folderForFile(kind: WyBuildFileKind): string {
  if (kind === 'apk' || kind === 'aab') return 'WyBuild/Builds/Installers';
  if (kind === 'archive') return 'WyBuild/Builds/Archives';
  if (kind === 'log') return 'WyBuild/Builds/Logs';
  return 'WyBuild/Downloads';
}

/** Stream a remote artifact into a stable, type-specific app folder. Large APK/ZIP files
 * are never converted to base64 or buffered in the JS heap. */
export async function saveNativeFile(url: string, filename: string, kind: WyBuildFileKind) {
  if (!isNative()) throw new Error('Native file saving is only available inside the Android app.');
  const parsed = new URL(url, window.location.href);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('A secure HTTPS download URL is required.');
  const name = uniqueName(safeName(filename));
  const mimeType = kind === 'apk' ? 'application/vnd.android.package-archive' : kind === 'log' ? 'text/plain' : 'application/octet-stream';
  try {
    const { registerPlugin } = await import('@capacitor/core');
    const Downloads = registerPlugin<any>('WyBuildDownloads');
    const queued = await Downloads.enqueue({ url: parsed.href, filename: name, category: kind, mimeType });
    const requestId = Number(queued?.requestId);
    if (!Number.isFinite(requestId) || requestId < 0) throw new Error('Android did not confirm that the download was queued.');
    // DownloadManager owns the transfer and shows native progress/completion notifications.
    return { ...queued, filename: name, folder: queued.folder || `Downloads/${folderForFile(kind)}`, directory: 'Downloads' as const, queued: true, requestId };
  } catch (downloadManagerError) {
    // Compatibility fallback for older URL-shell builds without the custom DownloadManager plugin.
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    const { Share } = await import('@capacitor/share');
    const folder = folderForFile(kind);
    // Documents is public storage and can be refused on newer Android without extra permissions; the app cache
    // always works and the share sheet then lets the person save the file anywhere.
    let saved: any, where = 'Documents';
    try {
      await Filesystem.mkdir({ path: folder, directory: Directory.Documents, recursive: true }).catch(() => {});
      saved = await Filesystem.downloadFile({ url: parsed.href, path: `${folder}/${name}`, directory: Directory.Documents, recursive: true } as any);
    } catch {
      where = 'Cache';
      saved = await Filesystem.downloadFile({ url: parsed.href, path: `${folder}/${name}`, directory: Directory.Cache, recursive: true } as any);
    }
    const uri = saved?.uri || saved?.path;
    if (!uri) throw downloadManagerError;
    await Share.share({ title: name, text: `Saved in app ${where}/${folder}`, url: uri, dialogTitle: 'Export or share downloaded file' }).catch(() => {});
    return { uri, filename: name, folder: `${where}/${folder}`, directory: where as any, fallback: true };
  }
}

/** DownloadManager runs the transfer in the background, so a failure is otherwise invisible. Poll briefly and
 * report a clear result: 'done', 'failed' (with a reason) or 'running' if it is still going after the window. */
const DM_REASONS: Record<number, string> = { 1000: 'storage error', 1001: 'file error', 1002: 'the server sent an unexpected response', 1004: 'bad data received', 1005: 'too many redirects', 1006: 'not enough storage space', 1007: 'no storage found', 1008: 'cannot resume', 1009: 'a file with this name already exists', 401: 'the download link was rejected (it may have expired; try again)', 403: 'the download link was refused (it may have expired; try again)', 404: 'the file was not found (the artifact may have expired; rebuild)' };
export async function watchNativeDownload(requestId: number, windowMs = 25000): Promise<{ state: 'done' | 'failed' | 'running'; reason?: string }> {
  const { registerPlugin } = await import('@capacitor/core');
  const Downloads = registerPlugin<any>('WyBuildDownloads');
  const end = Date.now() + windowMs;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 1500));
    let st: any;
    try { st = await Downloads.status({ requestId }); } catch { return { state: 'running' }; }
    if (st?.status === 8) return { state: 'done' };
    if (st?.status === 16) return { state: 'failed', reason: DM_REASONS[Number(st.reason)] || `Android error ${st.reason}` };
  }
  return { state: 'running' };
}

export function classifyArtifact(filename: string): WyBuildFileKind {
  const ext = String(filename).toLowerCase().split('.').pop();
  if (ext === 'apk') return 'apk';
  if (ext === 'aab') return 'aab';
  if (['zip', 'tar', 'gz', 'tgz'].includes(ext || '')) return 'archive';
  if (['txt', 'log'].includes(ext || '')) return 'log';
  return 'generic';
}
