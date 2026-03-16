# Truck Load Optimizer MVP

Stack: Next.js 14 + TypeScript + PostgreSQL + Prisma + NextAuth

## Setup

1. Copy `.env.example` to `.env` and set values.
2. Run:
   - `npm install`
   - `npm run prisma:generate`
   - `npm run prisma:migrate -- --name init_auth`
   - `npm run prisma:seed`
   - `npm run dev`

## Authentication

- Login route: `/login`
- Admin routes are protected by NextAuth middleware.
- Session is JWT strategy with DB-backed users and roles.

Seeded users (password for all: `Pass@123`):
- `admin`
- `manager`
- `viewer`

## Roles

- `admin`: optimize, simulate, confirm, order CRUD
- `manager`: admin permissions + history endpoint
- `viewer`: read-only; can only view confirmed plans and order data

## App Routes

- `/admin/load-planning`
- `/admin/orders`

## API Routes

- `GET /api/load-plan?date=YYYY-MM-DD`
- `POST /api/load-plan/simulate`
- `POST /api/load-plan/confirm`
- `POST /api/load-plan/manual-override`
- `GET /api/load-plan/history?date=YYYY-MM-DD` (manager only)
- `GET/POST /api/orders`
- `GET/PATCH/DELETE /api/orders/:id`
