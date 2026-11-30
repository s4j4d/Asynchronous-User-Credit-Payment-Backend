import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
} from '@nestjs/swagger';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { AuthenticatedUser } from '../../common/types/auth.types.ts';
import { AdminPolicy } from '../auth/policies/admin.policy.ts';
import { AuthenticatedUserPolicy } from '../auth/policies/user.policy.ts';
import { CreditUserSchema } from './dto/credit-user.dto.ts';
import { ListUsersQuerySchema } from './dto/list-users-query.dto.ts';
import { PaginatedUsersResponseDto } from './dto/paginated-users-response.dto.ts';
import { UserResponseDto } from './dto/user-response.dto.ts';
import { UsersService } from './users.service.ts';
import type { CreditUserDto } from './dto/credit-user.dto.ts';
import type { ListUsersQueryDto } from './dto/list-users-query.dto.ts';

@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(@Inject(UsersService) private readonly usersService: UsersService) {}

  @Get('me')
  @Can(AuthenticatedUserPolicy, 'access')
  @ApiOperation({ summary: 'Get the current authenticated user profile' })
  @ApiOkResponse({ type: UserResponseDto })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  getMe(@CurrentUser() user: AuthenticatedUser): Promise<UserResponseDto> {
    return this.usersService.getMe(user.id);
  }

  @Get()
  @Can(AdminPolicy, 'administer')
  @ApiOperation({ summary: 'List users with balances (admin only)' })
  @ApiOkResponse({ type: PaginatedUsersResponseDto })
  @ApiForbiddenResponse({ description: 'Admin role required' })
  listUsers(@Query({ schema: ListUsersQuerySchema }) query: ListUsersQueryDto): Promise<PaginatedUsersResponseDto> {
    return this.usersService.listUsers(query);
  }

  @Get(':id')
  @Can(AdminPolicy, 'administer')
  @ApiOperation({ summary: 'Get a user by id (admin only)' })
  @ApiOkResponse({ type: UserResponseDto })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiForbiddenResponse({ description: 'Admin role required' })
  getById(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<UserResponseDto> {
    return this.usersService.getById(id);
  }

  @Post(':id/credit')
  @Can(AdminPolicy, 'administer')
  @ApiOperation({ summary: 'Credit/recharge a user balance (admin only)' })
  @ApiCreatedResponse({ type: UserResponseDto })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiForbiddenResponse({ description: 'Admin role required' })
  creditUser(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body({ schema: CreditUserSchema }) dto: CreditUserDto,
  ): Promise<UserResponseDto> {
    return this.usersService.creditUser(id, dto);
  }
}
