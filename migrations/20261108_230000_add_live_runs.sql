-- ============================================
-- 实时练习结果云端存档
--
-- 本机已经有 live_runs（SQLite），这里补云端一份：换设备、重装 App 之后
-- 「实时练习」的历史与报告还能找回来。
--
-- 幂等：表用 IF NOT EXISTS，策略先查 pg_policies 再建，可重复执行。
-- ============================================

CREATE TABLE IF NOT EXISTS public.live_runs (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  lesson_id TEXT,
  task_title TEXT NOT NULL,
  bpm INTEGER NOT NULL DEFAULT 70,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  interruptions INTEGER NOT NULL DEFAULT 0,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_accuracy INTEGER,
  repeat_positions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  attempts_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_live_runs_user_created
  ON public.live_runs (user_id, created_at DESC);

ALTER TABLE public.live_runs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'live_runs' AND policyname = 'live_runs_select_own'
  ) THEN
    CREATE POLICY live_runs_select_own ON public.live_runs
      FOR SELECT TO authenticated USING (user_id = auth.uid());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'live_runs' AND policyname = 'live_runs_insert_own'
  ) THEN
    CREATE POLICY live_runs_insert_own ON public.live_runs
      FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'live_runs' AND policyname = 'live_runs_update_own'
  ) THEN
    CREATE POLICY live_runs_update_own ON public.live_runs
      FOR UPDATE TO authenticated
      USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'live_runs' AND policyname = 'live_runs_delete_own'
  ) THEN
    CREATE POLICY live_runs_delete_own ON public.live_runs
      FOR DELETE TO authenticated USING (user_id = auth.uid());
  END IF;
END;
$$;
