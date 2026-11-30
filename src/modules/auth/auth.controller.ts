import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Public } from '@nestjs/authentication';
import { AuthService } from './auth.service.ts';
import { AuthResponseDto } from './dto/auth-response.dto.ts';
import { LoginSchema } from './dto/login.dto.ts';
import { RegisterSchema } from './dto/register.dto.ts';
import type { LoginDto } from './dto/login.dto.ts';
import type { RegisterDto } from './dto/register.dto.ts';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Register a new user account' })
  @ApiCreatedResponse({ type: AuthResponseDto })
  @ApiConflictResponse({ description: 'Email is already registered' })
  register(@Body({ schema: RegisterSchema }) dto: RegisterDto): Promise<AuthResponseDto> {
    return this.authService.register(dto);
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login with email and password' })
  @ApiOkResponse({ type: AuthResponseDto })
  @ApiUnauthorizedResponse({ description: 'Invalid email or password' })
  login(@Body({ schema: LoginSchema }) dto: LoginDto): Promise<AuthResponseDto> {
    return this.authService.login(dto);
  }


}
