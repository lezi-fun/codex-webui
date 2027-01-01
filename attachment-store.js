import { dirname, join } from "node:path";

export const ATTACHMENT_PREFIX = "attachment-";

// Both paths are canonical. Grant only files directly in the per-upload
// directories made by mkdtemp, not the app's tmp directory or its siblings.
export function isUploadedAttachment(file, uploadRoot) {
  if (!uploadRoot) return false;
  const directory = dirname(file);
  const prefix = join(uploadRoot, ATTACHMENT_PREFIX);
  return directory.startsWith(prefix) && /^[a-zA-Z0-9]{6}$/.test(directory.slice(prefix.length));
}
