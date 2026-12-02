import {
  AnchorButton,
  Button,
  Callout,
  Classes,
  Dialog,
  Intent,
  Spinner,
} from '@blueprintjs/core';
import { fetchAttachmentBlob } from '@bigcapital/sdk-ts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { AttachmentFile } from './UploadAttachmentsPopoverContent';
import styles from './AttachmentPreviewDialog.module.scss';
import { useAuthOrganizationId } from '@/hooks/state';
import { useApiFetcher } from '@/hooks/useRequest';

const stillImages = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

export function AttachmentPreviewDialog({
  file,
  onClose,
}: {
  file: AttachmentFile;
  onClose: () => void;
}) {
  const fetcher = useApiFetcher();
  const organizationId = useAuthOrganizationId();
  const preview = useQuery({
    queryKey: ['attachment-preview', organizationId, file.key],
    queryFn: async ({ signal }) => {
      const blob = await fetchAttachmentBlob(fetcher, file.key, signal);
      if (
        (blob.type === 'application/pdf' ||
          blob.type === 'application/octet-stream' ||
          !blob.type) &&
        (await blob.slice(0, 5).text()) === '%PDF-'
      ) {
        return {
          blob:
            blob.type === 'application/pdf'
              ? blob
              : blob.slice(0, blob.size, 'application/pdf'),
          kind: 'pdf',
        };
      }

      return { blob, kind: stillImages.includes(blob.type) ? 'image' : 'file' };
    },
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [url, setUrl] = useState('');

  useEffect(() => {
    if (!preview.data) return;
    const objectUrl = URL.createObjectURL(preview.data.blob);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [preview.data]);

  const name = file.originName || 'Attachment';

  return (
    <Dialog isOpen title={name} onClose={onClose} className={styles.dialog}>
      <div className={Classes.DIALOG_BODY}>
        {preview.isError ? (
          <Callout intent={Intent.DANGER}>
            The attachment could not be loaded.{' '}
            <Button minimal onClick={() => preview.refetch()}>
              Try again
            </Button>
          </Callout>
        ) : !url ? (
          <div role="status" aria-label="Loading attachment">
            <Spinner size={24} />
          </div>
        ) : preview.data?.kind === 'pdf' ? (
          <iframe className={styles.pdf} src={url} title={name} />
        ) : preview.data?.kind === 'image' ? (
          <img className={styles.image} src={url} alt={name} />
        ) : (
          <Callout>Download this file to open it.</Callout>
        )}
      </div>
      <div className={Classes.DIALOG_FOOTER}>
        <div className={Classes.DIALOG_FOOTER_ACTIONS}>
          <Button onClick={onClose}>Close</Button>
          {url && (
            <AnchorButton href={url} download={name}>
              Download
            </AnchorButton>
          )}
        </div>
      </div>
    </Dialog>
  );
}
