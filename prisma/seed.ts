import { PrismaClient, UserRole, TransactionType } from '@prisma/client';
import { PasswordHasher } from '@nestjs/authentication';

const prisma = new PrismaClient();
const passwordHasher = new PasswordHasher();

type SeedUser = {
  email: string;
  password: string;
  role: UserRole;
  balance: bigint;
};

const SEED_USERS: SeedUser[] = [
  {
    email: 'admin@tops.local',
    password: 'Admin123!',
    role: UserRole.ADMIN,
    balance: 0n,
  },
  {
    email: 'alice@tops.local',
    password: 'Password123!',
    role: UserRole.USER,
    balance: 100_000n, // 1,000.00 in minor units
  },
  {
    email: 'bob@tops.local',
    password: 'Password123!',
    role: UserRole.USER,
    balance: 50_000n, // 500.00
  },
  {
    email: 'charlie@tops.local',
    password: 'Password123!',
    role: UserRole.USER,
    balance: 0n,
  },
];

async function upsertUser(user: SeedUser) {
  const passwordHash = await passwordHasher.hash(user.password);
  return prisma.user.upsert({
    where: { email: user.email },
    create: {
      email: user.email,
      passwordHash,
      role: user.role,
      balance: user.balance,
    },
    update: {
      passwordHash,
      role: user.role,
      // Do not overwrite balance on re-seed to avoid clobbering local testing state.
    },
    select: { id: true, email: true, role: true, balance: true, createdAt: true },
  });
}

async function seedInitialCredit(userId: string, amount: bigint, reference: string) {
  const existing = await prisma.transaction.findFirst({
    where: {
      userId,
      type: TransactionType.CREDIT,
      reference,
      paymentRequestId: null,
    },
    select: { id: true },
  });
  if (existing) return existing;

  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { balance: true },
  });

  return prisma.transaction.create({
    data: {
      userId,
      paymentRequestId: null,
      type: TransactionType.CREDIT,
      amount,
      balanceAfter: user.balance,
      reference,
      description: 'Seed initial credit balance',
    },
    select: { id: true },
  });
}

async function main() {
  console.log('Seeding database...');

  const seededUsers = [];
  for (const user of SEED_USERS) {
    const seeded = await upsertUser(user);
    seededUsers.push(seeded);
    console.log(
      `- user ${seeded.email} (${seeded.role}) balance=${seeded.balance.toString()}`,
    );
  }

  const alice = seededUsers.find((u) => u.email === 'alice@tops.local');
  const bob = seededUsers.find((u) => u.email === 'bob@tops.local');

  if (alice && alice.balance > 0n) {
    await seedInitialCredit(alice.id, alice.balance, 'SEED-CREDIT-ALICE');
  }
  if (bob && bob.balance > 0n) {
    await seedInitialCredit(bob.id, bob.balance, 'SEED-CREDIT-BOB');
  }

  const counts = await Promise.all([
    prisma.user.count(),
    prisma.transaction.count(),
    prisma.paymentRequest.count(),
    prisma.paymentEvent.count(),
    prisma.outboxMessage.count(),
  ]);

  console.log('Seed complete:', {
    users: counts[0],
    transactions: counts[1],
    paymentRequests: counts[2],
    paymentEvents: counts[3],
    outboxMessages: counts[4],
  });
}

main()
  .catch((error) => {
    console.error('Seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
