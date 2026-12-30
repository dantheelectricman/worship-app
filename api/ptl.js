import { neon } from '@neondatabase/serverless';
import { makeHandlers } from './_handlers.js';

// Vercel fills this in when Neon is added to the project.
const url = process.env.DATABASE_URL || process.env.POSTGRES_URL
  || process.env[Object.keys(process.env).find(k => k.endsWith('_DATABASE_URL')) || ''];
const sql = url ? neon(url) : null;

export const { GET, POST } = makeHandlers(sql && ((text, params = []) => sql.query(text, params)), process.env.ADMIN_PASSWORD || '');
