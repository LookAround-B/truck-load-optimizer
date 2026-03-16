-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('admin', 'manager', 'viewer');

-- CreateEnum
CREATE TYPE "PriorityLevel" AS ENUM ('VIP', 'High', 'Normal', 'Low');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('pending', 'partial', 'delivered', 'cancelled');

-- CreateEnum
CREATE TYPE "TruckType" AS ENUM ('A', 'B', 'MULTI');

-- CreateEnum
CREATE TYPE "PlanStatus" AS ENUM ('OPTIMIZED', 'PARTIALLY_OPTIMIZED', 'INFEASIBLE', 'DRAFT', 'CONFIRMED', 'EMPTY');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT,
    "password_hash" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'viewer',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "refresh_token" TEXT,
    "access_token" TEXT,
    "expires_at" INTEGER,
    "token_type" TEXT,
    "scope" TEXT,
    "id_token" TEXT,
    "session_state" TEXT,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" TEXT NOT NULL,
    "sessionToken" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "verification_tokens" (
    "identifier" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "orders" (
    "order_id" UUID NOT NULL,
    "customer_name" TEXT NOT NULL,
    "area" TEXT NOT NULL,
    "plants_ordered" INTEGER NOT NULL,
    "plants_remaining" INTEGER NOT NULL,
    "delivery_date" DATE NOT NULL,
    "price_per_plant" DECIMAL(10,2),
    "total_amount" DECIMAL(12,2),
    "advance_payment" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "status" "OrderStatus" NOT NULL DEFAULT 'pending',
    "split_count" INTEGER NOT NULL DEFAULT 0,
    "do_not_split" BOOLEAN NOT NULL DEFAULT false,
    "priority_level" "PriorityLevel" NOT NULL DEFAULT 'Normal',
    "max_split_override" INTEGER,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("order_id")
);

-- CreateTable
CREATE TABLE "load_plans" (
    "plan_id" UUID NOT NULL,
    "plan_date" DATE NOT NULL,
    "truck_type" "TruckType" NOT NULL,
    "truck_index" INTEGER NOT NULL DEFAULT 0,
    "truck_capacity" INTEGER NOT NULL,
    "total_allocated" INTEGER NOT NULL DEFAULT 0,
    "unused_capacity" INTEGER NOT NULL DEFAULT 0,
    "plan_status" "PlanStatus" NOT NULL DEFAULT 'DRAFT',
    "plan_version" INTEGER NOT NULL DEFAULT 1,
    "is_confirmed" BOOLEAN NOT NULL DEFAULT false,
    "reasoning_log" JSONB NOT NULL DEFAULT '[]',
    "optimizer_metrics" JSONB NOT NULL DEFAULT '{}',
    "composite_score" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "confirmed_by" TEXT,
    "confirmed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "load_plans_pkey" PRIMARY KEY ("plan_id")
);

-- CreateTable
CREATE TABLE "allocations" (
    "allocation_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "load_plan_id" UUID NOT NULL,
    "delivery_date" DATE NOT NULL,
    "truck_type" "TruckType" NOT NULL,
    "truck_index" INTEGER NOT NULL DEFAULT 0,
    "plants_allocated" INTEGER NOT NULL,
    "is_borrow" BOOLEAN NOT NULL DEFAULT false,
    "is_deferral" BOOLEAN NOT NULL DEFAULT false,
    "split_reason" TEXT,
    "confirmed_by" TEXT,
    "confirmed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "allocations_pkey" PRIMARY KEY ("allocation_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_provider_providerAccountId_key" ON "accounts"("provider", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_sessionToken_key" ON "sessions"("sessionToken");

-- CreateIndex
CREATE UNIQUE INDEX "verification_tokens_token_key" ON "verification_tokens"("token");

-- CreateIndex
CREATE UNIQUE INDEX "verification_tokens_identifier_token_key" ON "verification_tokens"("identifier", "token");

-- CreateIndex
CREATE INDEX "orders_delivery_date_status_idx" ON "orders"("delivery_date", "status");

-- CreateIndex
CREATE INDEX "orders_priority_level_idx" ON "orders"("priority_level");

-- CreateIndex
CREATE INDEX "load_plans_plan_date_is_confirmed_idx" ON "load_plans"("plan_date", "is_confirmed");

-- CreateIndex
CREATE UNIQUE INDEX "load_plans_plan_date_plan_version_truck_index_key" ON "load_plans"("plan_date", "plan_version", "truck_index");

-- CreateIndex
CREATE INDEX "allocations_delivery_date_idx" ON "allocations"("delivery_date");

-- CreateIndex
CREATE INDEX "allocations_order_id_idx" ON "allocations"("order_id");

-- CreateIndex
CREATE INDEX "allocations_load_plan_id_idx" ON "allocations"("load_plan_id");

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("order_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_load_plan_id_fkey" FOREIGN KEY ("load_plan_id") REFERENCES "load_plans"("plan_id") ON DELETE RESTRICT ON UPDATE CASCADE;
