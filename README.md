# AmanVilla Parking

A responsive Next.js App Router foundation for the AmanVilla parking and airport shuttle management system.

## Stack

- Next.js App Router with TypeScript
- Tailwind CSS
- Lucide icons
- npm
- Supabase variables reserved for a later integration

## Local development

Requirements: Node.js 20 or newer and npm.

```powershell
npm install
cp .env.example .env.local
npm run dev
```

Open http://localhost:3000.

## Available routes

- `/` — application entry
- `/book` — public customer booking mock form
- `/login` — mock sign-in page
- `/admin` — operations overview
- `/admin/bookings` — booking list
- `/admin/parking` — parking bay overview
- `/admin/dispatch` — shuttle dispatch board
- `/admin/drivers` — driver list
- `/admin/vehicles` — fleet list
- `/admin/payments` — payment records
- `/admin/settings` — facility settings
- `/driver` — mobile driver dashboard

All mock operational dates use Asia/Kuala_Lumpur context and monetary values use MYR. No real business logic or Supabase integration is implemented in this foundation step.

## Checks

```powershell
npm run lint
npm run typecheck
npm run build
```

## Deployment

The app can be deployed to Render as a Node web service. Build with `npm run build` and start with `npm run start`. Keep secrets in Render environment variables and never commit `.env.local` or credentials.

This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
