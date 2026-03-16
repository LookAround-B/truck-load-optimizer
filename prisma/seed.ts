import { Prisma, PrismaClient, PriorityLevel, UserRole } from "@prisma/client";
import { hashSync } from "bcryptjs";

const prisma = new PrismaClient();

function dateOffset(days: number): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

async function main() {
  await prisma.allocation.deleteMany();
  await prisma.loadPlan.deleteMany();
  await prisma.order.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();

  const pwd = hashSync("Pass@123", 10);
  await prisma.user.createMany({
    data: [
      { username: "admin", name: "Admin User", email: "admin@example.com", password_hash: pwd, role: UserRole.admin },
      { username: "manager", name: "Manager User", email: "manager@example.com", password_hash: pwd, role: UserRole.manager },
      { username: "viewer", name: "Viewer User", email: "viewer@example.com", password_hash: pwd, role: UserRole.viewer },
    ],
  });

  const mk = (name: string, plants: number, dayOffset: number, priority: PriorityLevel = "Normal") => ({
    customer_name: name,
    area: "Central",
    plants_ordered: plants,
    plants_remaining: plants,
    delivery_date: dateOffset(dayOffset),
    price_per_plant: new Prisma.Decimal(8),
    total_amount: new Prisma.Decimal(plants * 8),
    advance_payment: new Prisma.Decimal(plants * 2),
    status: "pending" as const,
    split_count: 0,
    do_not_split: false,
    priority_level: priority,
    notes: "Seed order",
  });

  await prisma.order.createMany({
    data: [
      mk("Jayachandra", 4000, 0),
      mk("Malli", 4200, 0),
      mk("Mukundha", 4000, 0),
      mk("Satish", 7000, 0),
      mk("Mahesh", 5000, 0),
      mk("Raju", 3000, 1),
      mk("Kumar", 8000, 1),
      mk("Priya", 900, 1, "VIP"),
      mk("Balu", 6000, 2),
      mk("Ravi", 500, 2),
      mk("Geetha", 400, 2),
    ],
  });
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
