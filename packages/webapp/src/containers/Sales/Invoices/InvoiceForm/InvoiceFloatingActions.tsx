import {
  Button,
  ButtonGroup,
  Classes,
  Dialog,
  Intent,
  Menu,
  MenuItem,
  Popover,
  Position,
} from '@blueprintjs/core';
import { useFormikContext } from 'formik';
import React, { useState } from 'react';
import { useCustomerReturnTo } from '@/hooks/useCustomerReturnTo';
import { useHistory } from 'react-router-dom';
import { useInvoiceFormContext } from './InvoiceFormProvider';
import styles from './InvoiceEntryWorkspace.module.scss';
import type {
  InvoiceAfterSaveAction,
  InvoiceDocumentAction,
} from './invoiceWorkflow';
import type { InvoiceFormValues } from './utils';
import { Group, FormattedMessage as T } from '@/components';
import { PageForm } from '@/components/PageForm';

export function InvoiceFloatingActions({
  onDocument,
}: {
  onDocument: (id: number, action: InvoiceDocumentAction) => void;
}) {
  const [pending, setPending] = useState<InvoiceDocumentAction>();
  const history = useHistory();
  const customerReturnTo = useCustomerReturnTo();
  const { submitForm, isSubmitting, dirty } =
    useFormikContext<InvoiceFormValues>();
  const { setSubmitPayload, invoice } = useInvoiceFormContext();
  const save = (options: {
    redirect?: boolean;
    deliver?: boolean;
    resetForm?: boolean;
    action?: InvoiceAfterSaveAction;
  }) => {
    setSubmitPayload(options);
    submitForm();
  };
  const requestDocument = (action: InvoiceDocumentAction) => {
    if (invoice?.id && !dirty) {
      onDocument(invoice.id, action);
    } else {
      setPending(action);
    }
  };
  const cancel = () => setPending(undefined);

  return (
    <>
      <PageForm.FooterActions position="apart" className={styles.footerActions}>
        <Group spacing={8}>
          <Button
            minimal
            disabled={isSubmitting}
            onClick={() => history.push(customerReturnTo || '/invoices')}
          >
            Cancel
          </Button>
          <Button
            minimal
            disabled={isSubmitting || Boolean(invoice?.isDelivered)}
            onClick={() => save({ redirect: true, deliver: false })}
          >
            <T id="sales.save_for_later" />
          </Button>
        </Group>
        <Button
          minimal
          type="button"
          icon="box"
          disabled={isSubmitting}
          onClick={() => requestDocument('packing-slip-preview')}
        >
          Packing slip
        </Button>
        <ButtonGroup>
          <Button
            minimal
            type="button"
            icon="print"
            disabled={isSubmitting}
            onClick={() => requestDocument('invoice-preview')}
          >
            Preview / print invoice
          </Button>
          <Popover
            minimal
            position={Position.TOP}
            content={
              <Menu>
                <MenuItem
                  text="Download invoice PDF"
                  icon="document"
                  onClick={() => requestDocument('invoice-pdf')}
                />
                <MenuItem
                  text="Download packing slip"
                  icon="box"
                  onClick={() => requestDocument('packing-slip')}
                />
              </Menu>
            }
          >
            <Button
              minimal
              type="button"
              icon="chevron-down"
              aria-label="Invoice download options"
              disabled={isSubmitting}
            />
          </Popover>
        </ButtonGroup>
        <Group spacing={10}>
          <ButtonGroup>
            <Button
              disabled={isSubmitting}
              onClick={() => save({ redirect: true, deliver: true })}
            >
              Save and close
            </Button>
            <Popover
              minimal
              position={Position.TOP_RIGHT}
              content={
                <Menu>
                  <MenuItem
                    text="Save and new"
                    onClick={() => save({ resetForm: true, deliver: true })}
                  />
                  <MenuItem
                    text="Save and continue editing"
                    onClick={() => save({ deliver: true })}
                  />
                </Menu>
              }
            >
              <Button
                aria-label="More save options"
                disabled={isSubmitting}
                icon="chevron-down"
              />
            </Popover>
          </ButtonGroup>
          <Button
            intent={Intent.PRIMARY}
            loading={isSubmitting}
            disabled={isSubmitting}
            onClick={() => save({ action: 'review-email', deliver: true })}
          >
            Review and send
          </Button>
        </Group>
      </PageForm.FooterActions>
      <Dialog
        isOpen={!!pending}
        onClose={cancel}
        title={
          invoice ? 'Save changes to this invoice?' : 'Save this invoice first?'
        }
      >
        <div className={Classes.DIALOG_BODY}>
          {invoice
            ? 'Save to include your changes in the PDF, or use the last saved version and keep your changes in the editor.'
            : 'Save this invoice as a draft to generate the PDF.'}
        </div>
        <div className={Classes.DIALOG_FOOTER}>
          <div className={Classes.DIALOG_FOOTER_ACTIONS}>
            <Button type="button" onClick={cancel}>
              Cancel
            </Button>
            {invoice && (
              <Button
                type="button"
                onClick={() => {
                  if (!pending) return;
                  cancel();
                  onDocument(invoice.id, pending);
                }}
              >
                Use last saved PDF
              </Button>
            )}
            <Button
              type="button"
              intent={Intent.PRIMARY}
              disabled={isSubmitting}
              onClick={() => {
                if (!pending) return;
                cancel();
                save({
                  action: pending,
                  deliver: Boolean(invoice?.isDelivered),
                });
              }}
            >
              Save and continue
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
