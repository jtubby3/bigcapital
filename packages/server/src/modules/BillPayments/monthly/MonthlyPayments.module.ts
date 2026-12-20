import { Module } from '@nestjs/common';
import { BillPaymentsModule } from '../BillPayments.module';
import { AccountsModule } from '@/modules/Accounts/Accounts.module';
import { LedgerModule } from '@/modules/Ledger/Ledger.module';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { TenancyDatabaseModule } from '@/modules/Tenancy/TenancyDB/TenancyDB.module';
import { RolesModule } from '@/modules/Roles/Roles.module';
import { VendorCreditApplyBillsModule } from '@/modules/VendorCreditsApplyBills/VendorCreditApplyBills.module';
import { MonthlyPaymentsController } from './MonthlyPayments.controller';
import { MonthlyPayments } from './MonthlyPayments.service';

@Module({
  imports: [
    BillPaymentsModule,
    AccountsModule,
    LedgerModule,
    TenancyModule,
    TenancyDatabaseModule,
    RolesModule,
    VendorCreditApplyBillsModule,
  ],
  providers: [MonthlyPayments],
  controllers: [MonthlyPaymentsController],
})
export class MonthlyPaymentsModule {}
