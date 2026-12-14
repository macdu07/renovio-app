import { neon } from '@neondatabase/serverless';

const databaseUrl = process.env.DATABASE_URL;
const email = process.argv[2];

if (!databaseUrl) {
  console.error('DATABASE_URL not set');
  process.exit(1);
}
if (!email) {
  console.error('Usage: tsx scripts/check-user.ts <email>');
  process.exit(1);
}

const sql = neon(databaseUrl);
const result = await sql`SELECT email, password_hash FROM users WHERE email = ${email}`;
console.log('User:', JSON.stringify(result));
