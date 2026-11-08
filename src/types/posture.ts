/**
 * 「音频问题 → 候选姿势原因 → 只拍一张 → 云端按区域复核」链路的类型契约。
 *
 * 注意：这里的 IssueType 与 types/bass.ts 的 PracticeIssue.type 是两套口径：
 *   - bass.ts 的 type 是「练习问题记录」的分类（可能来自界面/取景/环境）；
 *   - 这里的 IssueType 只表示「用来选择复核区域的音频问题类型」。
 * 两者不要混用，避免把取景问题也当成姿势问题去拍。
 */

/** 触发视觉复核的音频问题类型 */
export type IssueType = 'pitch' | 'rhythm' | 'string_change' | 'silent' | 'low_bass_flat';

/** 复核区域（也是裁剪区域） */
export type PostureRegion = 'left_hand' | 'right_hand' | 'both_hands' | 'body';

/** 服务端提示词档位：与区域一一对应，服务端按它选模板 */
export type PosturePromptProfile = PostureRegion;

/** 由音频推断出的一个「可能原因」，置信度来自端侧规则 */
export type CandidateCause = {
  /** 机器可读的原因码，例如 left_wrist_collapse */
  code: string;
  /** 给用户看的中文 */
  label: string;
  region: PostureRegion;
  /** 0-1 */
  confidence: number;
};

/** 云端对单个区域的复核结论，字段与 Edge Function 返回的 JSON 一一对应 */
export type PostureVerification = {
  region: PostureRegion;
  /** true=画面支持这个原因；false=画面不支持；null=看不清 */
  supportsCandidate: boolean | null;
  /** 模型实际观察到的特征码，例如 ['wrist_collapse'] */
  observed: string[];
  /** 0-1 */
  confidence: number;
  unclear: boolean;
  unclearReason?: string;
};

/**
 * 归一化框。需求文档给的四个数是 [x1, y1, x2, y2] 两个角点：
 * 按 (x, y, w, h) 解释的话 0.15 + 0.95 > 1、0.25 + 0.70 > 1 会越界，
 * 按角点解释则三组数据都刚好落在画面内，因此这里按角点建模。
 */
export type NormalizedBox = { x1: number; y1: number; x2: number; y2: number };

/** 像素裁剪框 */
export type PixelCrop = { originX: number; originY: number; width: number; height: number };

/** 一次复核请求的上下文（引擎 → 页面注入的执行函数） */
export type VerifyRequest = {
  issueType: IssueType;
  candidate: CandidateCause;
  region: PostureRegion;
  promptProfile: PosturePromptProfile;
  /** 距练习开始的秒数，仅用于日志 */
  offsetSec: number;
};

/** 一次复核的执行结果（页面 → 引擎），网络/超时失败时 verification 为 null */
export type PostureVerifyOutcome = {
  verification: PostureVerification | null;
  latencyMs: number;
  cropFailed: boolean;
  /** 'timeout' | 'network' | 'http_500' | 'bad_json' | 'camera_unavailable' | 'base64_failed' ... */
  errorCode: string | null;
  /** 实际裁剪框，用于复盘「这次到底裁到了哪里」 */
  cropBox?: PixelCrop | null;
  imageWidth?: number;
  imageHeight?: number;
};

/** 一条落库的复核记录（不含图片，不存 base64） */
export type PostureCheckRecord = {
  id: string;
  sessionId: string;
  issueType: IssueType;
  candidateCode: string;
  region: PostureRegion;
  promptProfile: PosturePromptProfile;
  supportsCandidate: boolean | null;
  confidence: number;
  unclear: boolean;
  unclearReason: string | null;
  latencyMs: number;
  cropFailed: boolean;
  createdAt: number;
};

/** 引擎给出的「要不要看一眼手型？」建议 */
export type PostureSuggestion = {
  /** 距练习开始的秒数 */
  at: number;
  /** 路由后决定区域的问题类型（冲突时可能是 low_bass_flat） */
  issueType: IssueType;
  candidate: CandidateCause;
  region: PostureRegion;
  promptProfile: PosturePromptProfile;
  /** 选择这个区域的原因，便于复盘 */
  reason: string;
  /** 同一窗口内同时存在的问题类型 */
  concurrentIssues: IssueType[];
};

export type VerifyStage = 'idle' | 'capturing' | 'analyzing';

export type VerifyCounts = {
  /** 已发出的请求次数 */
  requested: number;
  supported: number;
  rejected: number;
  unclear: number;
  /** 用户点了「不用」的次数 */
  skipped: number;
  /** 网络/超时/解析失败，没有结论的次数 */
  failed: number;
};

export const EMPTY_VERIFY_COUNTS: VerifyCounts = {
  requested: 0,
  supported: 0,
  rejected: 0,
  unclear: 0,
  skipped: 0,
  failed: 0,
};