/**
 * Helpers for downloading split story images.
 *
 * Browsers coalesce or block multiple automatic downloads fired synchronously in
 * one task, so each part is triggered in its own turn with a short delay between
 * them. Object URLs stay alive until the dialog closes or the previews change.
 */
export const STORY_DOWNLOAD_DELAY_MS = 500;

export function makeStoryFilename(handle, index = null, count = 1) {
  if (index === null || count <= 1) {
    const safeHandle = String(handle || "owner").replace(/[^a-z0-9_-]/gi, "");
    return `gecret-story-${safeHandle || "owner"}.png`;
  }
  return `gecret-${index + 1}-of-${count}.png`;
}

export function waitForDownloadDelay(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    };
    const onAbort = () => {
      clearTimeout(timer);
      finish();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

/**
 * Trigger each part download in order, waiting `delayMs` between parts.
 * Returns true only when every part was triggered before cancellation.
 */
export async function runSequentialDownloads({
  parts,
  trigger,
  onProgress,
  isCancelled = () => false,
  delayMs = STORY_DOWNLOAD_DELAY_MS,
  wait = (ms) => waitForDownloadDelay(ms),
}) {
  if (!Array.isArray(parts) || parts.length === 0) return false;

  for (let index = 0; index < parts.length; index += 1) {
    if (isCancelled()) return false;
    onProgress?.({ current: index + 1, total: parts.length });
    trigger(parts[index], index);
    if (index < parts.length - 1) {
      await wait(delayMs);
      if (isCancelled()) return false;
    }
  }
  return true;
}
