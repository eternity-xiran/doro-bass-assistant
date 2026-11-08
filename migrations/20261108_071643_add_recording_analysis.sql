-- 录像分析产物与进度字段。
-- report_json 存整份 SessionReport（音频事件 / 姿势事件 / 练习卡 / 抽帧标签），
-- 报告页按 jobId 读回来，不再依赖示例数据。
ALTER TABLE public.recording_jobs
  ADD COLUMN IF NOT EXISTS report_json jsonb,
  ADD COLUMN IF NOT EXISTS analyzed_frames integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_frames integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS failure_stage text;

COMMENT ON COLUMN public.recording_jobs.report_json IS '分析产物：SessionReport（含 audioEvents / postureEvents / drills / frames）';
COMMENT ON COLUMN public.recording_jobs.analyzed_frames IS '已处理帧数，用于展示分析进度，不编百分比';
COMMENT ON COLUMN public.recording_jobs.total_frames IS '计划处理帧数；0 表示还没开始抽帧';
COMMENT ON COLUMN public.recording_jobs.failure_stage IS '失败卡在哪一步：extract / upload / analyze / unknown';
