import { ApiProperty } from '@nestjs/swagger';
import { z } from 'zod';
import { UserRole } from '@prisma/client';

export const UserResponseSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  role: z.nativeEnum(UserRole),
  balance: z.string(),
  createdAt: z.date(),
  updatedAt: z.date(),
});

export class UserResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'alice@tops.local' })
  email!: string;

  @ApiProperty({ enum: UserRole })
  role!: UserRole;

  @ApiProperty({
    description: 'Current balance in minor units, as a string to preserve BigInt precision',
    example: '100000',
  })
  balance!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export type UserResponseDtoType = z.infer<typeof UserResponseSchema>;
