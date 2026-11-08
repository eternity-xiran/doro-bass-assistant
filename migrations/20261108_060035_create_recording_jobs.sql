-- 双轨录像复盘：分析任务表 + 私有存储桶 + 策略
-- 一次性可重放：表与策略均按「已存在则跳过」的方式编写，重复执行不会报错。

CREATE TABLE IF NOT EXISTS public.recording_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  video_path TEXT NOT NULL,
  audio_path TEXT NOT NULL,
  video_start_ms BIGINT NOT NULL DEFAULT 0,
  audio_start_ms BIGINT NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  sync_offset_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  source TEXT NOT NULL DEFAULT 'mock',
  report_json JSONB,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS recording_jobs_user_created_idx
  ON public.recording_jobs (user_id, created_at DESC);

ALTER TABLE public.recording_jobs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'recording_jobs' AND policyname = 'users_select_own_recording_jobs'
  ) THEN
    CREATE POLICY users_select_own_recording_jobs ON public.recording_jobs
      FOR SELECT TO authenticated USING (user_id = auth.uid());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'recording_jobs' AND policyname = 'users_insert_own_recording_jobs'
  ) THEN
    CREATE POLICY users_insert_own_recording_jobs ON public.recording_jobs
      FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'recording_jobs' AND policyname = 'users_update_own_recording_jobs'
  ) THEN
    CREATE POLICY users_update_own_recording_jobs ON public.recording_jobs
      FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'recording_jobs' AND policyname = 'users_delete_own_recording_jobs'
  ) THEN
    CREATE POLICY users_delete_own_recording_jobs ON public.recording_jobs
      FOR DELETE TO authenticated USING (user_id = auth.uid());
  END IF;
END;
$$;

-- 私有桶：录像只给本人看，播放必须走签名地址
INSERT INTO storage.buckets (id, name, public)
VALUES ('0f0c3a52-6d1e-4a7b-9c1d-2e3f4a5b6c7d', 'bass-recordings', false)
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'authenticated_insert_bass_recordings'
  ) THEN
    CREATE POLICY authenticated_insert_bass_recordings ON storage.objects
      FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id = '0f0c3a52-6d1e-4a7b-9c1d-2e3f4a5b6c7d'
        AND (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'authenticated_select_bass_recordings'
  ) THEN
    CREATE POLICY authenticated_select_bass_recordings ON storage.objects
      FOR SELECT TO authenticated
      USING (
        bucket_id = '0f0c3a52-6d1e-4a7b-9c1d-2e3f4a5b6c7d'
        AND (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'authenticated_update_bass_recordings'
  ) THEN
    CREATE POLICY authenticated_update_bass_recordings ON storage.objects
      FOR UPDATE TO authenticated
      USING (
        bucket_id = '0f0c3a52-6d1e-4a7b-9c1d-2e3f4a5b6c7d'
        AND (storage.foldername(name))[1] = auth.uid()::text
      )
      WITH CHECK (
        bucket_id = '0f0c3a52-6d1e-4a7b-9c1d-2e3f4a5b6c7d'
        AND (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'authenticated_delete_bass_recordings'
  ) THEN
    CREATE POLICY authenticated_delete_bass_recordings ON storage.objects
      FOR DELETE TO authenticated
      USING (
        bucket_id = '0f0c3a52-6d1e-4a7b-9c1d-2e3f4a5b6c7d'
        AND (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;
END;
$$;
