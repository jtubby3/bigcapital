import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { MonthlyPayments } from './MonthlyPayments.service';

@Controller('monthly-vendor-payments')
@ApiTags('Monthly vendor payments')
@ApiCommonHeaders()
export class MonthlyPaymentsController {
  constructor(private payments: MonthlyPayments) {}
  @Get('settings/:vendor')
  settings(@Param('vendor', ParseIntPipe) vendor: number) {
    return this.payments.settings(vendor);
  }
  @Put('settings/:vendor')
  configure(
    @Param('vendor', ParseIntPipe) vendor: number,
    @Body() body: unknown,
  ) {
    return this.payments.settings(vendor, body);
  }
  @Get(':month')
  dashboard(@Param('month') month: string) {
    return this.payments.dashboard(month);
  }
  @Put(':month/:vendor')
  save(
    @Param('month') month: string,
    @Param('vendor', ParseIntPipe) vendor: number,
    @Body() body: unknown,
  ) {
    return this.payments.save(month, vendor, body);
  }
  @Post(':month/:vendor/confirm')
  confirm(
    @Param('month') month: string,
    @Param('vendor', ParseIntPipe) vendor: number,
    @Body() body: unknown,
  ) {
    return this.payments.save(month, vendor, body, true);
  }
}
