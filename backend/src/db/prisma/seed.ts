import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const DEFAULT_OWNER_EMAIL = 'owner@nodaria.local';
const DEFAULT_OWNER_NAME = 'Usuario Nodaria';

async function main(): Promise<void> {
  const user = await prisma.user.upsert({
    where: { email: DEFAULT_OWNER_EMAIL },
    update: {},
    create: {
      fullName: DEFAULT_OWNER_NAME,
      email: DEFAULT_OWNER_EMAIL,
      mascotMode: 'active',
    },
  });

  console.log(
    `Seed completado: usuario único listo (id=${user.id.toString()}, email=${user.email}, mascotMode=${user.mascotMode})`,
  );
}

main()
  .catch((error) => {
    console.error('Error ejecutando seed:', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
