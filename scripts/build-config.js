// Generates /config.js during Vercel build from public environment variables.
// Never reads or writes secret/service_role keys.
const fs = require('fs');
const path = require('path');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const result = {};
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let val = line.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

const localEnv = {
  ...loadEnvFile(path.join(process.cwd(), '.env')),
  ...loadEnvFile(path.join(process.cwd(), '.env.local')),
};

const env = (name) => (process.env[name] || localEnv[name] || '').trim();

const DEFAULT_PUBLIC_SUPABASE_URL = 'https://awwnolgukmzqxstgpxli.supabase.co';
const DEFAULT_PUBLIC_SUPABASE_KEY = 'sb_publishable_RhvcD64JfEXQkSz7WWNrlA_FUf2it9U';

const envUrl = env('NEXT_PUBLIC_SUPABASE_URL') || env('SUPABASE_URL');
const envKey =
  env('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY') ||
  env('NEXT_PUBLIC_SUPABASE_ANON_KEY') ||
  env('SUPABASE_ANON_KEY');

const outPath = path.join(process.cwd(), 'config.js');
const isLocalOrDev = !process.env.VERCEL || process.env.VERCEL_ENV === 'development';

if ((!envUrl || !envKey) && fs.existsSync(outPath) && isLocalOrDev) {
  console.log('[build-config] Using existing local config.js');
  process.exit(0);
}

const url = envUrl || DEFAULT_PUBLIC_SUPABASE_URL;
const key = envKey || DEFAULT_PUBLIC_SUPABASE_KEY;

if (!envUrl || !envKey) {
  console.warn(
    '[build-config] Environment variables not set; using public Supabase fallback config for /config.js.'
  );
}

const content = `// Auto-generated at build time from environment variables (or public fallback).
window.CAMPUS_RADAR_CONFIG = {
  NEXT_PUBLIC_SUPABASE_URL: ${JSON.stringify(url)},
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: ${JSON.stringify(key)},
  SUPABASE_URL: ${JSON.stringify(url)},
  SUPABASE_ANON_KEY: ${JSON.stringify(key)},
};
`;

fs.writeFileSync(outPath, content, 'utf8');
console.log('[build-config] Generated config.js from environment variables.');
