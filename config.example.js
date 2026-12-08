// Copy this file to config.js (which is gitignored) for local static testing,
// OR let Vercel generate config.js at build time from:
//   NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL)
//   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (or SUPABASE_ANON_KEY)
// NEVER put SUPABASE_SERVICE_ROLE_KEY in any frontend file.
window.CAMPUS_RADAR_CONFIG = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'YOUR-SUPABASE-PUBLISHABLE-KEY',
  SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co',
  SUPABASE_ANON_KEY: 'YOUR-SUPABASE-PUBLISHABLE-KEY',
};
