import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAccessProvider } from './jwt-access.provider.js';
import { AdminPolicy } from './policies/admin.policy.js';
import { AuthenticatedUserPolicy } from './policies/user.policy.js';

@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController],
  providers: [
    AuthService,
    JwtAccessProvider,
    AdminPolicy,
    AuthenticatedUserPolicy,
  ],
  exports: [AuthService, AdminPolicy, AuthenticatedUserPolicy],
})
export class AuthModule {}
