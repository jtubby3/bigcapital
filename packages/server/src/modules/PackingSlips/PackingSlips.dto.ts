import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  ValidateIf,
  IsInt,
  Min,
  IsString,
  Length,
} from 'class-validator';
export class ConfirmPackingSlipDto {
  @ApiProperty({ required: false, type: [String] })
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(4)
  @IsString({ each: true })
  @Length(1, 1200, { each: true })
  rememberCorrections?: string[];
  @ApiProperty() @IsString() @Length(64, 64) invoiceFingerprint: string;
  @ApiProperty() @IsInt() @Min(1) invoiceId: number;
  @ApiProperty() @IsInt() @Min(1) version: number;
}
export class PackingSlipVersionDto {
  @ApiProperty() @IsInt() @Min(1) version: number;
}
export class AttachPackingSlipMatchDto extends PackingSlipVersionDto {
  @ApiProperty() @IsInt() @Min(1) invoiceId: number;
}
export class RegroupPackingSlipsDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'array', items: { type: 'integer' } },
  })
  @IsArray()
  @ArrayMaxSize(200)
  groups: number[][];
  @ApiProperty({ type: [Object] }) @IsArray() @ArrayMaxSize(200) versions: {
    id: number;
    version: number;
  }[];
}
