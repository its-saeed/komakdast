export interface Message {
  id: string;
  content: string;
  timestamp: string;
}

export interface Transcript {
  id: string;
  text: string;
  timestamp: string; // Wall-clock time (e.g., "14:30:05")
  source?: string;
  sequence_id?: number;
  chunk_start_time?: number; // Legacy field
  is_partial?: boolean;
  confidence?: number;
  // NEW: Recording-relative timestamps for playback sync
  audio_start_time?: number; // Seconds from recording start (e.g., 125.3)
  audio_end_time?: number;   // Seconds from recording start (e.g., 128.6)
  duration?: number;          // Segment duration in seconds (e.g., 3.3)
  // Interview mode: distinguishes an inline AI answer entry from a normal transcript segment
  kind?: 'transcript' | 'ai_answer';
  question_context?: string; // Only set when kind === 'ai_answer'
}

export interface TranscriptUpdate {
  text: string;
  timestamp: string; // Wall-clock time for reference
  source: string;
  sequence_id: number;
  chunk_start_time: number; // Legacy field
  is_partial: boolean;
  confidence: number;
  // NEW: Recording-relative timestamps for playback sync
  audio_start_time: number; // Seconds from recording start
  audio_end_time: number;   // Seconds from recording start
  duration: number;          // Segment duration in seconds
}

export interface Block {
  id: string;
  type: string;
  content: string;
  color: string;
}

export interface Section {
  title: string;
  blocks: Block[];
}

export interface Summary {
  [key: string]: Section;
}

export interface ApiResponse {
  message: string;
  num_chunks: number;
  data: any[];
}

export interface SummaryResponse {
  status: string;
  summary: Summary;
  raw_summary?: string;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

// BlockNote-specific types
export type SummaryFormat = 'legacy' | 'markdown' | 'blocknote';

export interface BlockNoteBlock {
  id: string;
  type: string;
  props?: Record<string, any>;
  content?: any[];
  children?: BlockNoteBlock[];
}

export interface SummaryDataResponse {
  markdown?: string;
  summary_json?: BlockNoteBlock[];
  // Legacy format fields
  MeetingName?: string;
  _section_order?: string[];
  [key: string]: any; // For legacy section data
}

// Pagination types for optimized transcript loading
export interface MeetingMetadata {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  folder_path?: string;
}

export interface PaginatedTranscriptsResponse {
  transcripts: Transcript[];
  total_count: number;
  has_more: boolean;
}

// Interview mode: a persisted Q&A pair, as returned by api_get_interview_answers
export interface InterviewAnswer {
  id: string;
  meeting_id: string;
  question_context: string;
  answer: string;
  anchor_audio_time?: number | null;
  created_at: string;
}

// Transcript segment data for virtualized display
export interface TranscriptSegmentData {
  id: string;
  timestamp: number; // audio_start_time in seconds
  endTime?: number; // audio_end_time in seconds
  text: string;
  confidence?: number;
  // Interview mode: distinguishes an inline AI answer entry from a normal transcript segment
  kind?: 'transcript' | 'ai_answer';
  question_context?: string; // Only set when kind === 'ai_answer'
}

// Live question detection: session-scoped question state used by the interview monitor.
// Answered questions stay in this list so newer questions can stack above them.
// 'archived' = manually archived or auto-archived after its countdown (attentionUntil)
// expired unanswered - moved out of the Current tab into History, not deleted.
export interface DetectedQuestion {
  id: string;
  text: string;
  source: 'transcript' | 'screenshot';
  status: 'pending' | 'answering' | 'answered' | 'archived';
  createdAt: number;
  updatedAt: number;
  attentionUntil: number;
  answer?: string;
  answerTranscriptId?: string;
  answerSuggestions?: string[];
  refinement?: {
    instruction: string;
    answer: string;
    suggestions: string[];
  };
}

export interface InterviewCheckpointQuestion {
  id: string;
  text: string;
  status: 'pending' | 'answering' | 'answered';
  answer?: string;
  answerSuggestions?: string[];
}

export interface InterviewCheckpoint {
  summary: string;
  questions: InterviewCheckpointQuestion[];
  generatedAt: number;
}
