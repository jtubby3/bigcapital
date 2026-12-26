import { Button, Callout, Intent, Text, Spinner } from '@blueprintjs/core';
import { isEmpty } from 'lodash';
import { useRef, useState } from 'react';
import { AttachmentPreviewDialog } from './AttachmentPreviewDialog';
import styles from './UploadAttachmentPopoverContent.module.scss';
import { Box, Group, Icon, Stack } from '@/components';
import { MIME_TYPES } from '@/components/Dropzone/mine-types';
import {
  ImportDropzoneField,
  ImportDropzoneFieldProps,
} from '@/containers/Import/ImportDropzoneFile';
import { useUploadAttachments } from '@/hooks/query/attachments';
import { useUncontrolled } from '@/hooks/useUncontrolled';
import { formatBytes } from '@/utils/format-bytes';

const MAX_ATTACHMENT_MB = 25;

export interface AttachmentFile {
  originName: string;
  key: string;
  size: number;
  mimeType: string;
  loading?: boolean;
}
export type AttachmentFileCommon = AttachmentFile;
export type AttachmentFileLoaded = AttachmentFile;
export type AttachmentFileLoading = AttachmentFile & { loading: boolean };

interface UploadAttachmentsPopoverContentProps {
  maxFiles?: number;
  initialValue?: AttachmentFile[];
  value?: AttachmentFile[];
  onChange?: (value: AttachmentFile[]) => void;
  onUploadedChange?: (value: AttachmentFile[]) => void;
  onView?: (file: AttachmentFile) => void;
  dropzoneFieldProps?: ImportDropzoneFieldProps;
}

/**
 * Uploads and list the attachments with ability to delete particular attachment.
 * @param {UploadAttachmentsPopoverContentProps}
 */
export function UploadAttachmentsPopoverContent({
  maxFiles,
  initialValue,
  value,
  onChange,
  onUploadedChange,
  onView,
  dropzoneFieldProps,
}: UploadAttachmentsPopoverContentProps) {
  const [preview, setPreview] = useState<AttachmentFile>();
  const [uploadError, setUploadError] = useState('');
  const uploadId = useRef(0);
  // Controlled/uncontrolled value state.
  const [localFiles, handleFilesChange] = useUncontrolled<AttachmentFile[]>({
    finalValue: [],
    initialValue,
    value,
    onChange: onChange,
  });
  // Uploads may finish out of order; always apply results to the latest list and callbacks.
  const filesRef = useRef(localFiles);
  filesRef.current = localFiles;
  const callbacksRef = useRef({ handleFilesChange, onUploadedChange });
  callbacksRef.current = { handleFilesChange, onUploadedChange };
  const changeFiles = (files: AttachmentFile[], uploaded = false) => {
    filesRef.current = files;
    callbacksRef.current.handleFilesChange(files);
    if (uploaded) callbacksRef.current.onUploadedChange?.(files);
  };
  const { mutateAsync: uploadAttachments } = useUploadAttachments();
  // Deletes the attachment of the given file key.
  const handleClick = (key: string) => () => {
    changeFiles(
      filesRef.current.filter((file) => file.key !== key),
      true,
    );
  };

  // Handle change dropzone.
  const uploadFile = async (file: File) => {
    const formData = new FormData();
    const key = `upload-${Date.now()}-${++uploadId.current}`;

    formData.append('file', file);
    formData.append('internalKey', key);

    changeFiles([
      {
        originName: file.name,
        size: file.size,
        mimeType: file.type,
        key,
        loading: true,
      },
      ...filesRef.current,
    ]);
    try {
      const data = await uploadAttachments(formData);
      changeFiles(
        filesRef.current.map((localFile) =>
          localFile.key === key
            ? { ...localFile, key: data.key, loading: false }
            : localFile,
        ),
        true,
      );
    } catch {
      changeFiles(
        filesRef.current.filter((localFile) => localFile.key !== key),
      );
      const message = `${file.name} could not be uploaded. Choose the file again to retry.`;
      setUploadError((previous) => [previous, message].filter(Boolean).join(' '));
    }
  };

  return (
    <div className={styles.content}>
      <div>
        <Text className={styles.label}>Attach documents</Text>
        <Stack spacing={0}>
          <ImportDropzoneField
            uploadIcon={null}
            value={null}
            title={''}
            subtitle={'Drag and drop file here or choose file'}
            classNames={{ root: styles.dropzoneRoot }}
            dropzoneProps={{
              multiple: true,
              onDrop: (files) => {
                if (maxFiles !== undefined) {
                  const remaining = Math.max(0, maxFiles - filesRef.current.length);
                  if (files.length > remaining) {
                    setUploadError(
                      remaining === 0
                        ? 'Attachment limit reached. Remove a file before adding another.'
                        : `Choose up to ${remaining} more ${remaining === 1 ? 'file' : 'files'}. No files from this selection were uploaded.`,
                    );
                    return;
                  }
                }
                setUploadError('');
                return Promise.all(files.map(uploadFile));
              },
              maxSize: MAX_ATTACHMENT_MB * 1_000_000,
              accept: [
                MIME_TYPES.doc,
                MIME_TYPES.docx,
                MIME_TYPES.pdf,
                MIME_TYPES.png,
                MIME_TYPES.jpeg,
              ],
            }}
            {...dropzoneFieldProps}
          />
          <Group className={styles.hintText}>
            <Box>Maximum: {MAX_ATTACHMENT_MB} MB per file</Box>
          </Group>
          {uploadError && (
            <Callout intent="danger" role="alert">
              {uploadError}
            </Callout>
          )}
        </Stack>

        {!isEmpty(localFiles) && (
          <Stack spacing={0} className={styles.attachments}>
            {localFiles.map((localFile: AttachmentFile, index: number) => (
              <Group
                position={'apart'}
                className={styles.attachmentItem}
                key={index}
              >
                <Group spacing={14} className={styles.attachmentContent}>
                  <div className={styles.attachmentIconWrap}>
                    {localFile.loading ? (
                      <Spinner size={20} />
                    ) : (
                      <Icon
                        icon={'media'}
                        iconSize={16}
                        className={styles.attachmentIcon}
                      />
                    )}
                  </div>
                  <Stack spacing={2}>
                    <Text className={styles.attachmentFilenameText}>
                      {localFile.originName}
                    </Text>
                    {localFile.loading ? (
                      <Text className={styles.attachmentLoadingText}>
                        Loading...
                      </Text>
                    ) : (
                      <Text className={styles.attachmentSizeText}>
                        {formatBytes(localFile.size)}
                      </Text>
                    )}
                  </Stack>
                </Group>

                {!localFile.loading && (
                  <Group spacing={2}>
                    <Button
                      small
                      minimal
                      onClick={() => (onView || setPreview)(localFile)}
                      intent={Intent.PRIMARY}
                    >
                      View
                    </Button>
                    <Button
                      small
                      minimal
                      intent={Intent.DANGER}
                      onClick={handleClick(localFile.key)}
                    >
                      <Icon icon={'trash-16'} iconSize={16} />
                    </Button>
                  </Group>
                )}
              </Group>
            ))}
          </Stack>
        )}
      </div>
      {preview && (
        <AttachmentPreviewDialog
          key={preview.key}
          file={preview}
          onClose={() => setPreview(undefined)}
        />
      )}
    </div>
  );
}
