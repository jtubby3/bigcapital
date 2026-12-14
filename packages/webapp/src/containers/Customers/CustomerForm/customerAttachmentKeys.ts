import type { AttachmentFile } from '@/containers/Attachments/UploadAttachmentsPopoverContent';

/** Preserve saved files whose metadata is unavailable, and never save upload placeholders. */
export function customerAttachmentKeys(
  savedKeys: string[],
  visibleFiles: Pick<AttachmentFile, 'key' | 'loading'>[],
  nextFiles: Pick<AttachmentFile, 'key' | 'loading'>[],
) {
  return [
    ...savedKeys.filter(
      (key) => !visibleFiles.some((file) => file.key === key),
    ),
    ...nextFiles.filter((file) => !file.loading).map((file) => file.key),
  ];
}
