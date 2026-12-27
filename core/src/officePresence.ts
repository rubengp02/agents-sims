export interface OfficePresence {
  id: number;
  name: string;
  project: string;
  provider: string;
  status: 'Trabajando' | 'Disponible' | 'Terminado' | 'En pausa';
  signal?: OfficeWorkSignal;
  /** Set only while the session needs the person. */
  attention?: OfficeAttention;
  context?: { used: number; max: number };
  /** Identifies its transcript in the history. */
  historyId?: string;
}
export interface OfficeAttention {
  kind: 'permission' | 'question' | 'finished' | 'stalled';
  label: string;
  since: number;
}
export type SessionApprovalDecision = 'allow' | 'deny';
export interface SessionApproval {
  id: string;
  /** Matches `OfficePresence.historyId`. */
  sessionId: string;
  project: string;
  tool: string;
  /** Complete input of the tool. */
  detail: string;
  since: number;
  expiresAt: number;
}
export interface SessionHistoryItem {
  id: string;
  project: string;
  title: string | null;
  updatedAt: number;
}
export interface SessionHistoryDetail {
  id: string;
  startedAt: number | null;
  updatedAt: number;
  /** The transcript is too long and only its last part was read. */
  partial: boolean;
  prompts: number;
  lastPrompt: string | null;
  lastReply: string | null;
  tools: Array<{ name: string; count: number }>;
  files: string[];
}
export interface OfficeWorkSignal {
  label: string;
  tone: 'active' | 'paused' | 'done' | 'neutral';
  active: boolean;
  conversationId?: string;
}
export interface OfficePresenceSnapshot {
  employees: OfficePresence[];
  sessions: OfficePresence[];
  approvals?: { enabled: boolean; pending: SessionApproval[] };
}
