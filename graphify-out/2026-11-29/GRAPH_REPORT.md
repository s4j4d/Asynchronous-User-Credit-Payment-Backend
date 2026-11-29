# Graph Report - tops-task  (2026-11-29)

## Corpus Check
- 115 files · ~56,413 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 747 nodes · 1399 edges · 37 communities (31 shown, 4 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 61 edges (avg confidence: 0.81)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `509c2642`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- auth.service.ts
- users.controller.ts
- payments.controller.ts
- @nestjs/common
- postgres
- NestJS Feature Skill
- compilerOptions
- dependencies
- scripts
- NestJS Auth Skill
- devDependencies
- NestJS Feature Skill
- app.module.ts
- package.json
- tsconfig.build.json
- Authorization Reference
- NestJS Production Skill
- NestJS Data Skill
- reports.controller.ts
- PrismaService
- app.controller.ts
- PaymentsWorkerService
- NestJS Testing Skill
- seed.ts
- .oxlintrc.json
- nest-cli.json
- HTTP Reference
- @nestjs/config
- .getRoot
- RedisModule
- main.ts
- prisma.module.ts
- Prefer NestJS First-Party Packages
- NestJS CLI Non-interactive Scaffolding
- NestJS ESM Conventions

## God Nodes (most connected - your core abstractions)
1. `@nestjs/common` - 43 edges
2. `PrismaService` - 25 edges
3. `scripts` - 22 edges
4. `@prisma/client` - 22 edges
5. `RabbitmqService` - 20 edges
6. `AuthenticatedUser` - 20 edges
7. `compilerOptions` - 20 edges
8. `NestJS Auth Skill` - 20 edges
9. `@nestjs/config` - 19 edges
10. `@nestjs/swagger` - 19 edges

## Surprising Connections (you probably didn't know these)
- `Authentication Reference (Claude)` --semantically_similar_to--> `Authentication Reference`  [INFERRED] [semantically similar]
  .claude/skills/nestjs-auth/references/authentication.md → .agents/skills/nestjs-auth/references/authentication.md
- `NestJS Auth Skill (Claude)` --semantically_similar_to--> `NestJS Auth Skill`  [INFERRED] [semantically similar]
  .claude/skills/nestjs-auth/SKILL.md → .agents/skills/nestjs-auth/SKILL.md
- `Map Constraint Violations to 409` --semantically_similar_to--> `PasswordHasher Timing-safe Verification`  [INFERRED] [semantically similar]
  .agents/skills/nestjs-data/SKILL.md → .agents/skills/nestjs-auth/SKILL.md
- `Tops Task Domain Model` --conceptually_related_to--> `Concurrency-Safe Data Writes`  [INFERRED]
  README.md → .claude/skills/nestjs-data/SKILL.md
- `Tops Task README` --conceptually_related_to--> `NestJS Authorization Recipes`  [INFERRED]
  README.md → .claude/skills/nestjs-auth/references/authorization.md

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **NestJS Feature Reference Cluster** — _claude_skills_nestjs_feature_skill_nestjs_feature_skill, _claude_skills_nestjs_feature_references_http_http_details, _claude_skills_nestjs_feature_references_modules_modules_providers_scopes, _claude_skills_nestjs_feature_references_structure_nestjs_structure_conventions, _claude_skills_nestjs_feature_references_validation_nestjs_validation [EXTRACTED 1.00]
- **NestJS Skill Package Cluster** — _claude_skills_nestjs_skill_nestjs_skill, _claude_skills_nestjs_feature_skill_nestjs_feature_skill, _claude_skills_nestjs_data_skill_nestjs_data_skill, _claude_skills_nestjs_testing_skill_nestjs_testing_skill, _claude_skills_nestjs_production_skill_nestjs_production_skill [EXTRACTED 1.00]
- **Project Instruction Chain** — claude_md_claude_md, agents_md_agents_md, _claude_skills_nestjs_skill_nestjs_skill [EXTRACTED 1.00]
- **NestJS Auth Security Flow** — agents_skills_nestjs_auth_skill_password_hasher_timing_safe, agents_skills_nestjs_auth_skill_signin_post_httpcode_200, agents_skills_nestjs_auth_skill_jwt_secret_min_32_bytes, agents_skills_nestjs_auth_skill_refresh_token_rotation_theft_detection, agents_skills_nestjs_auth_skill_load_user_each_request [INFERRED 0.85]
- **NestJS Data Integrity Patterns** — agents_skills_nestjs_data_skill_no_read_then_save_update, agents_skills_nestjs_data_skill_map_constraint_violations_409, agents_skills_nestjs_data_skill_owner_scoped_queries, agents_skills_nestjs_data_skill_transaction_check_then_write, agents_skills_nestjs_data_skill_cursor_pagination [INFERRED 0.85]
- **NestJS Request Guard Pipeline** — agents_skills_nestjs_feature_skill_request_lifecycle_order, agents_skills_nestjs_auth_skill_auth_before_authz_guard_order, agents_skills_nestjs_auth_skill_authorization_deny_by_default, agents_skills_nestjs_production_skill_throttler_after_authentication [INFERRED 0.85]

## Communities (37 total, 4 thin omitted)

### Community 0 - "auth.service.ts"
Cohesion: 0.05
Nodes (47): HttpCode, @nestjs/authentication, @nestjs/jwt, @prisma/client, vitest, DB_CONSTRAINT, DbConstraintName, getDbConstraintName() (+39 more)

### Community 1 - "users.controller.ts"
Cohesion: 0.07
Nodes (42): IsPositive, Max, @nestjs/swagger, CreditUserDto, ApiProperty, ApiPropertyOptional, IsInt, IsOptional (+34 more)

### Community 2 - "payments.controller.ts"
Cohesion: 0.05
Nodes (62): class-transformer, class-validator, @nestjs/authorization, AuthenticatedUser, AuthenticationTypes, @nestjs/authentication, AuthModule, Module (+54 more)

### Community 3 - "@nestjs/common"
Cohesion: 0.10
Nodes (18): HealthCheck, @nestjs/common, @nestjs/terminus, RedisService, Injectable, HealthController, Anyone, ApiOperation (+10 more)

### Community 4 - "postgres"
Cohesion: 0.06
Nodes (38): POSTGRES_DB, POSTGRES_PASSWORD, POSTGRES_USER, RABBITMQ_DEFAULT_PASS, RABBITMQ_DEFAULT_USER, interval, retries, test (+30 more)

### Community 5 - "NestJS Feature Skill"
Cohesion: 0.09
Nodes (30): Deny by Default Authorization, NestJS Authorization Recipes, Policy before() Hook, Record Checks in Services, Cursor Pagination, NestJS Data Recipes, Concurrency-Safe Data Writes, NestJS Data Skill (+22 more)

### Community 6 - "compilerOptions"
Cohesion: 0.10
Nodes (20): compilerOptions, allowSyntheticDefaultImports, declaration, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, incremental, isolatedModules (+12 more)

### Community 7 - "dependencies"
Cohesion: 0.10
Nodes (20): dependencies, amqplib, bcrypt, class-transformer, class-validator, ioredis, joi, @nestjs/authentication (+12 more)

### Community 8 - "scripts"
Cohesion: 0.09
Nodes (22): scripts, build, deploy, format, lint, prisma:deploy, prisma:generate, prisma:migrate (+14 more)

### Community 9 - "NestJS Auth Skill"
Cohesion: 0.15
Nodes (19): ApiKeyProvider, @Authenticate Route Options, Authentication Reference, JwtBearerProvider, SessionCookieProvider, SignInService Session Management, TokenService Issue and Refresh, Fixed Secret Custom AuthenticationProvider (+11 more)

### Community 10 - "devDependencies"
Cohesion: 0.10
Nodes (21): devDependencies, @nestjs/cli, @nestjs/mau, @nestjs/schematics, @nestjs/testing, oxlint, oxlint-tsgolint, prettier (+13 more)

### Community 11 - "NestJS Feature Skill"
Cohesion: 0.17
Nodes (15): AuthenticationContext AsyncLocalStorage, Single Provider Instance Per Module, Modules and Providers Reference, Request Scope Bubbling, Structure Reference, ValidationPipe with class-validator, @IsOptional Null Trap, StandardSchemaValidationPipe (+7 more)

### Community 12 - "app.module.ts"
Cohesion: 0.10
Nodes (19): @nestjs/observe, { ObserveModule, ObserveInstrument }, RabbitmqModule, Global, Module, src_config_index_appconfig, src_config_index_databaseconfig, src_config_index_rabbitmqconfig (+11 more)

### Community 13 - "package.json"
Cohesion: 0.05
Nodes (34): author, description, license, name, prisma, seed, private, type (+26 more)

### Community 14 - "tsconfig.build.json"
Cohesion: 0.29
Nodes (6): ./tsconfig.json, compilerOptions, rootDir, exclude, extends, include

### Community 15 - "Authorization Reference"
Cohesion: 0.18
Nodes (11): Authorization Reference, AuthorizationService authorize/can, @Can Decorator Route Checks, Policy before() Bypass, Policy Provider Pattern, 401 vs 403 Semantics, Authentication Before Authorization Guard Order, Authorization Deny By Default (+3 more)

### Community 16 - "NestJS Production Skill"
Cohesion: 0.27
Nodes (10): In-memory Auth Stores Blocked in Production, Production Reference, Config Startup Validation, Health and Readiness Probes, KeepAlive Timeout Behind Load Balancer, NestJS Observe APM, NestJS Production Skill, Structured JSON Logging (+2 more)

### Community 17 - "NestJS Data Skill"
Cohesion: 0.31
Nodes (10): Data Reference, Cursor Pagination, @nestjs/drizzle Integration, Map Constraint Violations to 409, NestJS Data Skill, No Read-then-save Updates, Single Prisma Client, Short Transactions (+2 more)

### Community 18 - "reports.controller.ts"
Cohesion: 0.06
Nodes (37): IsDateString, IsEnum, rxjs, CACHE_METADATA, Cached(), CacheOptions, Throttle(), THROTTLE_METADATA (+29 more)

### Community 19 - "PrismaService"
Cohesion: 0.07
Nodes (19): amqplib, PrismaService, Injectable, messageIdFromMessage(), PaymentProcessMessage, RabbitmqService, Injectable, OUTBOX_AGGREGATE (+11 more)

### Community 20 - "app.controller.ts"
Cohesion: 0.36
Nodes (5): AppController, ApiTags, Controller, AppService, Injectable

### Community 22 - "NestJS Testing Skill"
Cohesion: 0.32
Nodes (8): Sign-in POST HttpCode 200, HTTP Status Code Semantics, Testing Reference, Shared configureApp Setup, NestJS Testing Skill, Override APP_GUARD via useExisting, Per-test-file Database Isolation, Test.createTestingModule

### Community 23 - "seed.ts"
Cohesion: 0.32
Nodes (7): main(), passwordHasher, prisma, SEED_USERS, seedInitialCredit(), SeedUser, upsertUser()

### Community 24 - ".oxlintrc.json"
Cohesion: 0.29
Nodes (6): env, node, rules, typescript/no-explicit-any, typescript/no-floating-promises, $schema

### Community 26 - "nest-cli.json"
Cohesion: 0.33
Nodes (5): collection, compilerOptions, deleteOutDir, $schema, sourceRoot

### Community 27 - "HTTP Reference"
Cohesion: 0.40
Nodes (5): Stream Credential Revocation, HTTP Reference, SSE Revocation with takeUntil, Server-Sent Events Streaming, Graceful Shutdown Hooks

### Community 29 - "@nestjs/config"
Cohesion: 0.29
Nodes (3): joi, @nestjs/config, envValidationSchema

### Community 30 - ".getRoot"
Cohesion: 0.29
Nodes (5): Anyone, ApiOkResponse, ApiOperation, Get, Public

### Community 31 - "RedisModule"
Cohesion: 0.67
Nodes (3): RedisModule, Global, Module

### Community 32 - "main.ts"
Cohesion: 0.40
Nodes (3): @nestjs/core, AppModule, Module

### Community 33 - "prisma.module.ts"
Cohesion: 0.50
Nodes (3): PrismaModule, Global, Module

## Knowledge Gaps
- **193 isolated node(s):** `$schema`, `typescript/no-explicit-any`, `typescript/no-floating-promises`, `node`, `$schema` (+188 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 359 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **4 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `@nestjs/common` connect `@nestjs/common` to `auth.service.ts`, `prisma.module.ts`, `main.ts`, `payments.controller.ts`, `users.controller.ts`, `app.module.ts`, `package.json`, `reports.controller.ts`, `PrismaService`, `app.controller.ts`?**
  _High betweenness centrality (0.121) - this node is a cross-community bridge._
- **Why does `AuthenticatedUser` connect `payments.controller.ts` to `auth.service.ts`, `users.controller.ts`, `reports.controller.ts`?**
  _High betweenness centrality (0.047) - this node is a cross-community bridge._
- **Why does `@prisma/client` connect `auth.service.ts` to `users.controller.ts`, `payments.controller.ts`, `package.json`, `reports.controller.ts`, `PrismaService`, `seed.ts`?**
  _High betweenness centrality (0.046) - this node is a cross-community bridge._
- **What connects `$schema`, `typescript/no-explicit-any`, `typescript/no-floating-promises` to the rest of the system?**
  _193 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `auth.service.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.0518326545723806 - nodes in this community are weakly interconnected._
- **Should `users.controller.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.06666666666666667 - nodes in this community are weakly interconnected._
- **Should `payments.controller.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.051935081148564294 - nodes in this community are weakly interconnected._