-- Remove dangerous table-level privileges that bypass row-level security.
REVOKE ALL PRIVILEGES ON TABLE public.chat_sessions, public.user_reminders FROM anon;
REVOKE ALL PRIVILEGES ON TABLE public.chat_sessions, public.user_reminders FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.chat_sessions, public.user_reminders TO authenticated;

-- Social connection tokens and publishing jobs are server-only.
REVOKE ALL PRIVILEGES ON TABLE
  public.instagram_connections,
  public.instagram_oauth_states,
  public.instagram_reel_jobs,
  public.woopsocial_connections,
  public.woopsocial_oauth_states,
  public.woopsocial_reel_jobs
FROM anon, authenticated;

-- Remove RLS-bypassing table privileges from future tables created by
-- the current migration role.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES FROM anon, authenticated;