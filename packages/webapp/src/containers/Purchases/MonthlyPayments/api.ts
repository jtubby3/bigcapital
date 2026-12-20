import axios from 'axios';
import { useMemo } from 'react';
import { useAuthOrganizationId, useAuthToken } from '@/hooks/state';

export function useMonthlyApi() {
  const token = useAuthToken(),
    org = useAuthOrganizationId();
  return useMemo(
    () =>
      axios.create({
        baseURL: '/api/monthly-vendor-payments',
        headers: { Authorization: 'Bearer ' + token, 'organization-id': org },
      }),
    [token, org],
  );
}
export function message(err: unknown) {
  const detail = axios.isAxiosError(err) ? err.response?.data?.message : null;
  return typeof detail === 'string'
    ? detail
    : 'Could not complete the request. Reload and check payment history before retrying.';
}
