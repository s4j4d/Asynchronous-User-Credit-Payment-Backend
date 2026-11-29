import { ApiProperty } from '@nestjs/swagger';
import { z } from 'zod';
import { UserResponseDto, UserResponseSchema } from './user-response.dto.ts';

export const PaginatedUsersResponseSchema = z.object({
  items: z.array(UserResponseSchema),
  page: z.number().int().positive(),
  limit: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  totalPages: z.number().int().nonnegative(),
});

export class PaginatedUsersResponseDto {
  @ApiProperty({ type: [UserResponseDto] })
  items!: UserResponseDto[];

  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: 20 })
  limit!: number;

  @ApiProperty({ example: 42 })
  total!: number;

  @ApiProperty({ example: 3 })
  totalPages!: number;
}

export type PaginatedUsersResponseDtoType = z.infer<
  typeof PaginatedUsersResponseSchema
>;
