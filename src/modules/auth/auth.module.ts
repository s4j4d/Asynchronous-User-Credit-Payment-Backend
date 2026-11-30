import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PasswordHasher } from '@nestjs/authentication';
import { AuthController } from './auth.controller.ts';
import { AuthService } from './auth.service.ts';
import { JwtAccessProvider } from './jwt-access.provider.ts';
import { AdminPolicy } from './policies/admin.policy.ts';
import { AuthenticatedUserPolicy } from './policies/user.policy.ts';

@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController],
  providers: [
    AuthService,
    JwtAccessProvider,
    PasswordHasher,
    AdminPolicy,
    AuthenticatedUserPolicy,
  ],
  exports: [AuthService, AdminPolicy, AuthenticatedUserPolicy],
})
export class AuthModule {}
