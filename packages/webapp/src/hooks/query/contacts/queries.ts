import {
  fetchContact,
  fetchContactsAutoComplete,
  activateContact,
  inactivateContact,
  ContactResponse,
} from '@bigcapital/sdk-ts';
import {
  useMutation,
  useQuery,
  useQueryClient,
  UseMutationOptions,
  UseQueryOptions,
} from '@tanstack/react-query';
import { useAuthOrganizationId } from '../../state';
import { useApiFetcher } from '../../useRequest';
import { customersKeys } from '../customers/query-keys';
import { vendorsKeys } from '../vendors/query-keys';
import { contactsKeys } from './query-keys';

// Common invalidate queries.
const commonInvalidateQueries = (
  queryClient: ReturnType<typeof useQueryClient>,
  id: number,
) => {
  queryClient.invalidateQueries({ queryKey: contactsKeys.all() });
  queryClient.invalidateQueries({ queryKey: customersKeys.all() });
  queryClient.invalidateQueries({ queryKey: customersKeys.detail(id) });
  queryClient.invalidateQueries({ queryKey: vendorsKeys.all() });
  queryClient.invalidateQueries({ queryKey: vendorsKeys.detail(id) });
  queryClient.invalidateQueries({ queryKey: ['customers-workspace'] });
};

export function useContact(
  id: number | string | undefined | null,
  props?: Omit<UseQueryOptions<ContactResponse>, 'queryKey' | 'queryFn'>,
) {
  const fetcher = useApiFetcher({ enableCamelCaseTransform: true });
  const organizationId = useAuthOrganizationId();
  const contactId = id != null ? Number(id) : 0;

  return useQuery({
    ...props,
    queryKey: [...contactsKeys.detail(contactId), organizationId],
    queryFn: () => fetchContact(fetcher, contactId),
    enabled: contactId > 0 && (props?.enabled ?? true),
  });
}

export function useAutoCompleteContacts(
  props?: Omit<
    UseQueryOptions<Awaited<ReturnType<typeof fetchContactsAutoComplete>>>,
    'queryKey' | 'queryFn'
  >,
) {
  const fetcher = useApiFetcher({ enableCamelCaseTransform: true });
  const organizationId = useAuthOrganizationId();
  return useQuery({
    ...props,
    queryKey: [...contactsKeys.autoComplete(), organizationId],
    queryFn: () => fetchContactsAutoComplete(fetcher),
  });
}

export function useActivateContact(
  props?: UseMutationOptions<void, Error, number>,
) {
  const queryClient = useQueryClient();
  const fetcher = useApiFetcher();

  return useMutation({
    ...props,
    mutationFn: (id: number) => activateContact(fetcher, id),
    onSuccess: (_data, id) => {
      queryClient.invalidateQueries({ queryKey: contactsKeys.detail(id) });
      commonInvalidateQueries(queryClient, id);
    },
  });
}

export function useInactivateContact(
  props?: UseMutationOptions<void, Error, number>,
) {
  const queryClient = useQueryClient();
  const fetcher = useApiFetcher();

  return useMutation({
    ...props,
    mutationFn: (id: number) => inactivateContact(fetcher, id),
    onSuccess: (_data, id) => {
      queryClient.invalidateQueries({ queryKey: contactsKeys.detail(id) });
      commonInvalidateQueries(queryClient, id);
    },
  });
}
