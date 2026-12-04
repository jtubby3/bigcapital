import { useEffect, useState } from 'react';
import {
  Button,
  Callout,
  Dialog,
  InputGroup,
  Spinner,
} from '@blueprintjs/core';
import { useInfiniteQuery } from '@tanstack/react-query';
import {
  Option,
  OptionKind,
  scanError,
  useVendorScanApi,
} from './useVendorInvoiceScans';
import styles from './VendorInvoiceScans.module.scss';

export interface Picker {
  kind: OptionKind;
  label: string;
  choose: (value: Option | null) => void;
  canClear?: boolean;
}

export function VendorScanOptionPicker({
  picker,
  onClose,
}: {
  picker: Picker;
  onClose: () => void;
}) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const { http, key } = useVendorScanApi();
  useEffect(() => {
    const timeout = setTimeout(() => setQuery(search.trim()), 180);
    return () => clearTimeout(timeout);
  }, [search]);
  const options = useInfiniteQuery({
    queryKey: [...key, 'options', picker.kind, query],
    initialPageParam: 0,
    queryFn: async ({ signal, pageParam }) =>
      (
        await http.get<Option[]>('/options', {
          signal,
          params: { kind: picker.kind, search: query, offset: pageParam },
        })
      ).data,
    getNextPageParam: (lastPage, pages) =>
      lastPage.length === 50 ? pages.length * 50 : undefined,
    retry: false,
  });
  const rows = options.data?.pages.flat() || [];
  function choose(option: Option | null) {
    picker.choose(option);
    onClose();
  }
  return (
    <Dialog
      isOpen
      className={styles.dialog}
      title={picker.label}
      onClose={onClose}
    >
      <div className={styles.dialogBody}>
        <InputGroup
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          aria-label={`Search ${picker.kind}`}
          leftIcon="search"
          placeholder={
            picker.kind === 'item' || picker.kind === 'charge'
              ? 'Search by name, code or description'
              : 'Search by name'
          }
          autoFocus
        />
        {options.isPending || search.trim() !== query ? (
          <Spinner size={20} />
        ) : null}
        {options.isError && (
          <Callout intent="danger" role="alert">
            {scanError(options.error)}
          </Callout>
        )}
        {search.trim() === query && rows.length === 0 && !options.isPending && (
          <p>No matches found.</p>
        )}
        <div className={styles.options}>
          {picker.canClear && (
            <Button minimal onClick={() => choose(null)}>
              Clear selection
            </Button>
          )}
          {search.trim() === query &&
            rows.map((option) => (
              <Button
                alignText="left"
                key={option.id}
                onClick={() => choose(option)}
              >
                <strong>
                  {option.name}
                  {option.rate != null ? ` · ${option.rate}%` : ''}
                </strong>
                {option.code && <small>{option.code}</small>}
                {option.description && <small>{option.description}</small>}
              </Button>
            ))}
        </div>
        {search.trim() === query && rows.length > 0 && (
          <div className={styles.pickerFooter}>
            <span>
              {rows.length}{' '}
              {picker.kind === 'item'
                ? rows.length === 1
                  ? 'item'
                  : 'items'
                : rows.length === 1
                  ? 'result'
                  : 'results'}{' '}
              loaded
            </span>
            {options.hasNextPage && (
              <Button
                loading={options.isFetchingNextPage}
                disabled={options.isFetching}
                onClick={() => {
                  void options.fetchNextPage();
                }}
              >
                Load more
              </Button>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
