import { Tabs, Tab } from '@blueprintjs/core';
import { useVendorDetailsDrawerContext } from './VendorDetailsDrawerProvider';
import { VendorPaymentSettings } from '@/containers/Purchases/MonthlyPayments/VendorPaymentSettings';
import clsx from 'classnames';
import { VendorDetailsActionsBar } from './VendorDetailsActionsBar';
import Style from './VendorDetailsDrawer.module.scss';
import { VendorDetailsHeader } from './VendorDetailsHeader';
import { Card } from '@/components';

/**
 * contact detail.
 */
export function VendorDetails() {
  const { vendorId } = useVendorDetailsDrawerContext();
  return (
    <div className={clsx(Style.root)}>
      <VendorDetailsActionsBar />

      <Card>
        <Tabs id="vendor-profile" renderActiveTabPanelOnly>
          <Tab id="overview" title="Overview" panel={<VendorDetailsHeader />} />
          <Tab
            id="payment-settings"
            title="Payment settings"
            panel={
              vendorId ? (
                <VendorPaymentSettings key={vendorId} id={vendorId} />
              ) : undefined
            }
          />
        </Tabs>
      </Card>
    </div>
  );
}
