import {
  NavbarGroup,
  NavbarDivider,
  Button,
  Classes,
  Intent,
  Switch,
  Alignment,
  InputGroup,
} from '@blueprintjs/core';
import * as FF from 'fp-ts/function';
import { isEmpty } from 'lodash';
import { useState } from 'react';
import { useHistory } from 'react-router-dom';
import { CustomerTypesButton } from '../CustomerTypes/CustomerTypesButton';
import { useCustomersListContext } from './CustomersListProvider';
import { useBulkDeleteCustomersDialog } from './hooks/use-bulk-delete-customers-dialog';
import { withCustomers } from './withCustomers';
import { withCustomersActions } from './withCustomersActions';
import type { WithCustomersActionsProps } from './withCustomersActions';
import type { IFilterRole } from '@/components/AdvancedFilter/interfaces';
import type { WithDialogActionsProps } from '@/containers/Dialog/withDialogActions';
import {
  Icon,
  Can,
  FormattedMessage as T,
  DashboardActionViewsList,
  AdvancedFilterPopover,
  DashboardFilterButton,
  DashboardRowsHeightButton,
  DashboardActionsBar,
  AppToaster,
} from '@/components';
import {
  CustomerAction,
  AbilitySubject,
  ReportsAction,
} from '@/constants/abilityOption';
import { DialogsName } from '@/constants/dialogs';
import { withDialogActions } from '@/containers/Dialog/withDialogActions';
import { useSaveSettings } from '@/hooks/query';
import { useRefreshCustomers } from '@/hooks/query/customers';
import { useDownloadExportPdf } from '@/hooks/query/FinancialReports/use-export-pdf';

interface CustomerActionsBarInnerProps
  extends WithCustomersActionsProps,
    WithDialogActionsProps {
  customersSelectedRows: unknown[];
  customersFilterConditions: IFilterRole[];
  customersInactiveMode: boolean | undefined;
}

/**
 * Customers actions bar.
 */
function CustomerActionsBar({
  // #withCustomers
  customersSelectedRows = [],
  customersFilterConditions,

  // #withCustomersActions
  setCustomersTableState,
  customersInactiveMode,

  // #withDialogActions
  openDialog,
}: CustomerActionsBarInnerProps) {
  const [search, setSearch] = useState('');
  const { mutateAsync: saveSettings } = useSaveSettings();

  const { openBulkDeleteDialog, isValidatingBulkDelete } =
    useBulkDeleteCustomersDialog();

  // History context.
  const history = useHistory();

  // Customers list context.
  const { customersViews, fields, customersSettings } =
    useCustomersListContext();
  const customersTableSize = customersSettings?.tableSize as string | undefined;

  // Customers refresh action.
  const { refresh } = useRefreshCustomers();

  // Exports pdf document.
  const { downloadAsync: downloadExportPdf } = useDownloadExportPdf();

  const onClickNewCustomer = () => {
    history.push('/customers/new');
  };

  // Handle Customers bulk delete button click.,
  const handleBulkDelete = async () => {
    try {
      await openBulkDeleteDialog(customersSelectedRows as number[]);
    } catch {
      AppToaster.show({
        intent: Intent.DANGER,
        message: 'Unable to validate selected customers. Please try again.',
      });
    }
  };

  const handleTabChange = (view?: { slug?: string }) => {
    setCustomersTableState({
      pageIndex: 0,
      viewSlug: view ? view.slug : null,
    });
  };
  // Handle inactive switch changing.
  const handleInactiveSwitchChange = (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const checked = event.target.checked;
    setCustomersTableState({ inactiveMode: checked, pageIndex: 0 });
  };

  // Handle click a refresh customers
  const handleRefreshBtnClick = () => {
    refresh();
  };

  // Handle table row size change.
  const handleTableRowSizeChange = (size: string) => {
    saveSettings({
      options: [{ group: 'customers', key: 'table_size', value: size }],
    });
  };

  // Handle import button click.
  const handleImportBtnClick = () => {
    history.push('/customers/import');
  };

  // Handle the export button click.
  const handleExportBtnClick = () => {
    openDialog(DialogsName.Export, { resource: 'customer' });
  };
  // Handle the print button click.
  const handlePrintBtnClick = () => {
    downloadExportPdf({ resource: 'Customer' });
  };

  if (!isEmpty(customersSelectedRows)) {
    return (
      <DashboardActionsBar>
        <NavbarGroup>
          <Can
            I={ReportsAction.READ_CUSTOMERS_TRANSACTIONS}
            a={AbilitySubject.Report}
          >
            <Button
              minimal
              icon="document"
              onClick={() =>
                history.push(
                  `/customers/statements/new${customersSelectedRows.length ? `?customerIds=${customersSelectedRows.join(',')}` : ''}`,
                  { statementReturnTo: { pathname: '/customers' } },
                )
              }
            >
              Create statements
            </Button>
          </Can>
          <Button
            className={Classes.MINIMAL}
            icon={<Icon icon="trash-16" iconSize={16} />}
            text={<T id={'delete'} />}
            intent={Intent.DANGER}
            onClick={handleBulkDelete}
            disabled={isValidatingBulkDelete}
            loading={isValidatingBulkDelete}
          />
        </NavbarGroup>
      </DashboardActionsBar>
    );
  }

  return (
    <DashboardActionsBar>
      <NavbarGroup>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setCustomersTableState({
              pageIndex: 0,
              filterRoles: [
                ...customersFilterConditions.filter(
                  (role) => !(role as any)._customerSearch,
                ),
                ...(search.trim()
                  ? [
                      {
                        fieldKey: 'display_name',
                        comparator: 'contains',
                        condition: 'and',
                        value: search.trim(),
                        _customerSearch: true,
                      },
                    ]
                  : []),
              ] as IFilterRole[],
            });
          }}
          style={{ marginRight: 12, maxWidth: 240 }}
        >
          <InputGroup
            aria-label="Search customers"
            placeholder="Search customers…"
            leftIcon="search"
            value={search}
            onChange={(event) => {
              const value = event.target.value;
              setSearch(value);
              if (!value)
                setCustomersTableState({
                  pageIndex: 0,
                  filterRoles: customersFilterConditions.filter(
                    (role) => !(role as any)._customerSearch,
                  ),
                });
            }}
            rightElement={
              <Button
                minimal
                small
                type="submit"
                aria-label="Apply customer search"
                icon="arrow-right"
              />
            }
          />
        </form>
        <DashboardActionViewsList
          resourceName={'customers'}
          views={customersViews}
          allMenuItem={true}
          allMenuItemText={<T id={'all'} />}
          onChange={handleTabChange}
        />
        <NavbarDivider />
        <Can I={CustomerAction.Create} a={AbilitySubject.Customer}>
          <Button
            className={Classes.MINIMAL}
            icon={<Icon icon={'plus'} />}
            text={<T id={'new_customer'} />}
            onClick={onClickNewCustomer}
          />
          <NavbarDivider />
        </Can>
        <Can I={CustomerAction.View} a={AbilitySubject.Customer}>
          <CustomerTypesButton />
          <Can
            I={ReportsAction.READ_CUSTOMERS_TRANSACTIONS}
            a={AbilitySubject.Report}
          >
            <Button
              minimal
              icon="document"
              onClick={() =>
                history.push(
                  `/customers/statements/new${customersSelectedRows.length ? `?customerIds=${customersSelectedRows.join(',')}` : ''}`,
                  { statementReturnTo: { pathname: '/customers' } },
                )
              }
            >
              Create statements
            </Button>
          </Can>
          <NavbarDivider />
        </Can>
        <AdvancedFilterPopover
          advancedFilterProps={{
            conditions: customersFilterConditions,
            defaultFieldKey: 'display_name',
            fields: fields,
            onFilterChange: (filterConditions: IFilterRole[]) => {
              setCustomersTableState({
                filterRoles: filterConditions,
                pageIndex: 0,
              });
            },
          }}
        >
          <DashboardFilterButton
            conditionsCount={customersFilterConditions.length}
          />
        </AdvancedFilterPopover>

        <Button
          className={Classes.MINIMAL}
          icon={<Icon icon="print-16" iconSize={16} />}
          text={<T id={'print'} />}
          onClick={handlePrintBtnClick}
        />
        <Button
          className={Classes.MINIMAL}
          icon={<Icon icon="file-import-16" iconSize={16} />}
          onClick={handleImportBtnClick}
          text={<T id={'import'} />}
        />
        <Button
          className={Classes.MINIMAL}
          icon={<Icon icon="file-export-16" iconSize={16} />}
          text={<T id={'export'} />}
          onClick={handleExportBtnClick}
        />
        <NavbarDivider />
        <DashboardRowsHeightButton
          value={customersTableSize}
          onChange={handleTableRowSizeChange}
        />
        <NavbarDivider />
        <Can I={CustomerAction.Edit} a={AbilitySubject.Customer}>
          <Switch
            labelElement={<T id={'inactive'} />}
            defaultChecked={customersInactiveMode}
            onChange={handleInactiveSwitchChange}
          />
        </Can>
      </NavbarGroup>
      <NavbarGroup align={Alignment.RIGHT}>
        <Button
          className={Classes.MINIMAL}
          icon={<Icon icon="refresh-16" iconSize={14} />}
          aria-label="Refresh customers"
          onClick={handleRefreshBtnClick}
        />
      </NavbarGroup>
    </DashboardActionsBar>
  );
}

export const CustomersActionsBar = FF.pipe(
  CustomerActionsBar,
  withDialogActions,
  withCustomers(({ customersSelectedRows, customersTableState }) => ({
    customersSelectedRows,
    customersInactiveMode: customersTableState.inactiveMode,
    customersFilterConditions: customersTableState.filterRoles,
  })),
  withCustomersActions,
);
