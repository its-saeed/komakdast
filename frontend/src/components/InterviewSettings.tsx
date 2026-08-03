import { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Textarea } from './ui/textarea';
import { Switch } from './ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Button } from './ui/button';
import { Code2, Pencil, Trash2, Plus, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import Analytics from '@/lib/analytics';
import { ModelConfig } from './ModelSettingsModal';
import { ConfirmationModal } from './ConfirmationModel/confirmation-modal';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';

const DEFAULT_SYSTEM_PROMPT =
  "You're in a Rust programming language interview, try to answer the questions with examples.";

// Small local list, not imported from ModelSettingsModal — that component is tightly
// coupled to the global summary ConfigContext singleton and isn't meant to be embedded
// a second time for an independent picker.
const INTERVIEW_PROVIDERS: { value: string; label: string }[] = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'claude', label: 'Claude' },
  { value: 'groq', label: 'Groq' },
  { value: 'ollama', label: 'Ollama' },
  { value: 'openrouter', label: 'OpenRouter' },
  { value: 'custom-openai', label: 'Custom Server (OpenAI)' },
  { value: 'builtin-ai', label: 'Built-in AI (Offline, No API needed)' },
];

const MODEL_PLACEHOLDER: Record<string, string> = {
  openai: 'gpt-4o',
  claude: 'claude-3-5-sonnet-20241022',
  groq: 'llama-3.3-70b-versatile',
  ollama: 'llama3',
  openrouter: 'openai/gpt-4o',
  'custom-openai': 'your-model-name',
};

// Only these two providers support vision in this app today — no point offering the
// others here, they'd just produce a redirect error when extraction runs.
const VISION_PROVIDERS: { value: string; label: string }[] = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'claude', label: 'Claude' },
];

interface InterviewSettingsDto {
  system_prompt: string | null;
  use_summary_model: boolean;
  provider: string | null;
  model: string | null;
  vision_use_interview_model: boolean;
  vision_provider: string | null;
  vision_model: string | null;
  extraction_use_interview_model: boolean;
  extraction_provider: string | null;
  extraction_model: string | null;
  clipboard_watch_enabled: boolean;
  extraction_prompt: string | null;
  answer_prompt: string | null;
}

interface InterviewPromptDefaultsDto {
  extraction_prompt: string;
  answer_prompt: string;
  placeholders: string[];
}

interface InterviewRole {
  id: string;
  name: string;
  description: string;
}

// Named persona presets ("Roles"), managed here and selected per-session in the New
// Interview setup flow — replaces editing one global system prompt every time.
function InterviewRolesManager() {
  const [roles, setRoles] = useState<InterviewRole[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);

  const loadRoles = async () => {
    try {
      const result = await invoke<InterviewRole[]>('api_list_interview_roles');
      setRoles(result);
    } catch (error) {
      console.error('Failed to load interview roles:', error);
      toast.error('Failed to load roles');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadRoles();
  }, []);

  const startEdit = (role: InterviewRole) => {
    setEditingId(role.id);
    setEditName(role.name);
    setEditDescription(role.description);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditName('');
    setEditDescription('');
  };

  const saveEdit = async (role: InterviewRole) => {
    const trimmedName = editName.trim();
    const trimmedDescription = editDescription.trim();
    if (!trimmedName || !trimmedDescription) {
      toast.error('Role name and description cannot be empty');
      return;
    }

    setSaving(true);
    try {
      if (trimmedName !== role.name) {
        await invoke('api_rename_interview_role', { id: role.id, name: trimmedName });
      }
      if (trimmedDescription !== role.description) {
        await invoke('api_update_interview_role', { id: role.id, description: trimmedDescription });
      }
      await loadRoles();
      cancelEdit();
      toast.success('Role updated');
    } catch (error) {
      console.error('Failed to update role:', error);
      toast.error('Failed to update role', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleCreate = async () => {
    const trimmedName = newName.trim();
    const trimmedDescription = newDescription.trim();
    if (!trimmedName || !trimmedDescription) {
      toast.error('Role name and description cannot be empty');
      return;
    }

    setSaving(true);
    try {
      await invoke('api_create_interview_role', { name: trimmedName, description: trimmedDescription });
      await loadRoles();
      setIsCreating(false);
      setNewName('');
      setNewDescription('');
      toast.success('Role created');
    } catch (error) {
      console.error('Failed to create role:', error);
      toast.error('Failed to create role', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTargetId) return;
    const id = deleteTargetId;
    setDeleteTargetId(null);
    try {
      await invoke('api_delete_interview_role', { id });
      await loadRoles();
      toast.success('Role deleted');
    } catch (error) {
      console.error('Failed to delete role:', error);
      toast.error('Failed to delete role', {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  if (loading) {
    return <div className="text-sm text-gray-500">Loading roles...</div>;
  }

  return (
    <div className="space-y-3">
      {roles.map((role) => (
        <div key={role.id} className="p-4 border rounded-lg">
          {editingId === role.id ? (
            <div className="space-y-2">
              <Input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                placeholder="Role name"
                disabled={saving}
              />
              <Textarea
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                rows={3}
                placeholder="Persona/domain description used as the AI's system prompt"
                disabled={saving}
              />
              <div className="flex gap-2">
                <Button size="sm" onClick={() => saveEdit(role)} disabled={saving}>
                  {saving ? 'Saving...' : 'Save'}
                </Button>
                <Button size="sm" variant="outline" onClick={cancelEdit} disabled={saving}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex items-start justify-between gap-4">
              <div className="flex-1 min-w-0">
                <div className="font-medium">{role.name}</div>
                <div className="text-sm text-gray-600 mt-1">{role.description}</div>
              </div>
              <div className="flex items-center gap-1 flex-shrink-0">
                <button
                  onClick={() => startEdit(role)}
                  className="hover:text-blue-600 p-1.5 rounded-md hover:bg-blue-50"
                  aria-label="Edit role"
                >
                  <Pencil className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setDeleteTargetId(role.id)}
                  className="hover:text-red-600 p-1.5 rounded-md hover:bg-red-50"
                  aria-label="Delete role"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      ))}

      {isCreating ? (
        <div className="p-4 border rounded-lg bg-gray-50 space-y-2">
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Role name (e.g. Backend Rust)"
            disabled={saving}
          />
          <Textarea
            value={newDescription}
            onChange={(e) => setNewDescription(e.target.value)}
            rows={3}
            placeholder="Persona/domain description used as the AI's system prompt"
            disabled={saving}
          />
          <div className="flex gap-2">
            <Button size="sm" onClick={handleCreate} disabled={saving}>
              {saving ? 'Creating...' : 'Create'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => { setIsCreating(false); setNewName(''); setNewDescription(''); }}
              disabled={saving}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="outline" onClick={() => setIsCreating(true)} className="gap-1">
          <Plus className="w-4 h-4" /> Add Role
        </Button>
      )}

      <ConfirmationModal
        isOpen={deleteTargetId !== null}
        text="Are you sure you want to delete this role? This action cannot be undone."
        onConfirm={handleDeleteConfirm}
        onCancel={() => setDeleteTargetId(null)}
      />
    </div>
  );
}

interface ActiveRepoStatus {
  repo_url: string;
  project_name: string;
  local_path: string;
  indexed_at: string;
  nodes: number;
  edges: number;
}

interface InterviewSettingsProps {
  summaryModelConfig?: ModelConfig;
}

type PromptKind = 'extraction' | 'answer';

const PROMPT_SAMPLES: Record<string, string> = {
  '{{role}}': 'Senior backend and distributed-systems engineer',
  '{{interview_context}}': 'High-throughput infrastructure role at a fintech company',
  '{{transcript}}': '[12:04] How would you design a rate limiter?\n[12:10] What trade-offs would you consider?',
  '{{pending_questions}}': '- Explain how you would monitor the service.',
  '{{question}}': 'How would you design a rate limiter, and what trade-offs would you consider?',
  '{{repository_context}}': 'The service uses Rust, Axum, Redis, and PostgreSQL.',
};

function unknownPromptPlaceholders(template: string, allowed: string[]): string[] {
  const placeholders = template.match(/{{[^{}]*}}/g) ?? [];
  const unknown = placeholders.filter(placeholder => !allowed.includes(placeholder));
  if ((template.includes('{{') || template.includes('}}')) && placeholders.length === 0) {
    unknown.push('unclosed placeholder');
  }
  return Array.from(new Set(unknown));
}

function renderPromptPreview(template: string): string {
  return Object.entries(PROMPT_SAMPLES).reduce(
    (preview, [placeholder, value]) => preview.replaceAll(placeholder, value),
    template
  );
}

interface PromptTemplateEditorProps {
  defaults: InterviewPromptDefaultsDto;
  extractionPrompt: string | null;
  answerPrompt: string | null;
  onExtractionPromptChange: (value: string | null) => void;
  onAnswerPromptChange: (value: string | null) => void;
  disabled: boolean;
}

function PromptTemplateEditor({
  defaults,
  extractionPrompt,
  answerPrompt,
  onExtractionPromptChange,
  onAnswerPromptChange,
  disabled,
}: PromptTemplateEditorProps) {
  const [activeTab, setActiveTab] = useState<PromptKind>('extraction');
  const [showPreview, setShowPreview] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const isExtraction = activeTab === 'extraction';
  const override = isExtraction ? extractionPrompt : answerPrompt;
  const defaultPrompt = isExtraction ? defaults.extraction_prompt : defaults.answer_prompt;
  const value = override ?? defaultPrompt;
  const setValue = isExtraction ? onExtractionPromptChange : onAnswerPromptChange;
  const availablePlaceholders = defaults.placeholders.filter(placeholder => (
    isExtraction
      ? !['{{question}}', '{{repository_context}}'].includes(placeholder)
      : placeholder !== '{{pending_questions}}'
  ));
  const unknownPlaceholders = unknownPromptPlaceholders(value, defaults.placeholders);

  const insertPlaceholder = (placeholder: string) => {
    const textarea = textareaRef.current;
    const selectionStart = textarea?.selectionStart ?? value.length;
    const selectionEnd = textarea?.selectionEnd ?? value.length;
    const next = `${value.slice(0, selectionStart)}${placeholder}${value.slice(selectionEnd)}`;
    setValue(next);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      const cursor = selectionStart + placeholder.length;
      textareaRef.current?.setSelectionRange(cursor, cursor);
    });
  };

  return (
    <details className="group overflow-hidden rounded-xl border border-slate-200 bg-white">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-700">
            <Code2 className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <div className="text-sm font-semibold text-slate-900">Advanced prompt templates</div>
            <p className="mt-0.5 text-xs leading-5 text-slate-500">
              Customize question detection and answer style. Meetily keeps response formatting protected.
            </p>
          </div>
        </div>
        <span className="text-xs font-medium text-slate-500 group-open:hidden">Customize</span>
        <span className="hidden text-xs font-medium text-slate-500 group-open:inline">Close</span>
      </summary>

      <div className="border-t border-slate-200 p-4">
        <Tabs value={activeTab} onValueChange={value => { setActiveTab(value as PromptKind); setShowPreview(false); }}>
          <TabsList className="grid h-9 w-full max-w-md grid-cols-2">
            <TabsTrigger value="extraction" className="text-xs">Question extraction</TabsTrigger>
            <TabsTrigger value="answer" className="text-xs">Answer generation</TabsTrigger>
          </TabsList>

          {(['extraction', 'answer'] as const).map(kind => (
            <TabsContent key={kind} value={kind} className="mt-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <Label htmlFor={`interview-${kind}-prompt`} className="text-sm font-medium text-slate-800">
                    {kind === 'extraction' ? 'Extraction instructions' : 'Answer instructions'}
                  </Label>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {kind === 'extraction'
                      ? 'Used by Extract and the single-call Extract & answer action.'
                      : 'Used by Answer, Ask again, screenshots, and Extract & answer.'}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1.5 text-xs"
                  onClick={() => setValue(null)}
                  disabled={disabled || override === null}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Reset
                </Button>
              </div>

              <Textarea
                ref={textareaRef}
                id={`interview-${kind}-prompt`}
                value={value}
                onChange={event => setValue(event.target.value)}
                rows={9}
                spellCheck={false}
                disabled={disabled}
                className="resize-y bg-slate-950 font-mono text-xs leading-5 text-slate-100 placeholder:text-slate-500"
              />

              <div>
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Insert variable
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {availablePlaceholders.map(placeholder => (
                    <button
                      key={placeholder}
                      type="button"
                      onClick={() => insertPlaceholder(placeholder)}
                      disabled={disabled}
                      className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] text-slate-600 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-50"
                    >
                      {placeholder}
                    </button>
                  ))}
                </div>
              </div>

              {unknownPlaceholders.length > 0 && (
                <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  Unknown or incomplete placeholder: {unknownPlaceholders.join(', ')}
                </p>
              )}

              <div className="flex items-center justify-between gap-3 border-t border-slate-100 pt-3">
                <p className="text-xs text-slate-500">
                  {override === null ? 'Using Meetily default' : 'Custom override'}
                </p>
                <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => setShowPreview(value => !value)}>
                  {showPreview ? 'Hide preview' : 'Preview with sample data'}
                </Button>
              </div>

              {showPreview && (
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-100 p-3 text-xs leading-5 text-slate-700">
                  {renderPromptPreview(value)}
                </pre>
              )}
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </details>
  );
}

export function InterviewSettings({ summaryModelConfig: summaryModelConfigProp }: InterviewSettingsProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState(DEFAULT_SYSTEM_PROMPT);
  const [useSummaryModel, setUseSummaryModel] = useState(true);
  const [provider, setProvider] = useState('openai');
  const [model, setModel] = useState('');
  const [visionUseInterviewModel, setVisionUseInterviewModel] = useState(true);
  const [visionProvider, setVisionProvider] = useState('openai');
  const [visionModel, setVisionModel] = useState('');
  const [extractionUseInterviewModel, setExtractionUseInterviewModel] = useState(true);
  const [extractionProvider, setExtractionProvider] = useState('openai');
  const [extractionModel, setExtractionModel] = useState('');
  const [promptDefaults, setPromptDefaults] = useState<InterviewPromptDefaultsDto | null>(null);
  const [extractionPrompt, setExtractionPrompt] = useState<string | null>(null);
  const [answerPrompt, setAnswerPrompt] = useState<string | null>(null);
  const [clipboardWatchEnabled, setClipboardWatchEnabled] = useState(false);
  const [cbmInstalled, setCbmInstalled] = useState<boolean | null>(null);
  const [activeRepo, setActiveRepo] = useState<ActiveRepoStatus | null>(null);
  const [forgetting, setForgetting] = useState(false);
  const [fetchedSummaryModelConfig, setFetchedSummaryModelConfig] = useState<ModelConfig | null>(null);
  const summaryModelConfig = summaryModelConfigProp ?? fetchedSummaryModelConfig ?? undefined;

  // Only self-fetch the summary model config (for the read-only display line) when the
  // caller didn't already provide one as a prop.
  useEffect(() => {
    if (summaryModelConfigProp) return;
    const loadSummaryModelConfig = async () => {
      try {
        const config = await invoke<ModelConfig | null>('api_get_model_config');
        setFetchedSummaryModelConfig(config);
      } catch (error) {
        console.error('Failed to load summary model config:', error);
      }
    };
    loadSummaryModelConfig();
  }, [summaryModelConfigProp]);

  useEffect(() => {
    const load = async () => {
      try {
        const [settings, defaults] = await Promise.all([
          invoke<InterviewSettingsDto>('api_get_interview_settings'),
          invoke<InterviewPromptDefaultsDto>('api_get_interview_prompt_defaults'),
        ]);
        setSystemPrompt(settings.system_prompt?.trim() || DEFAULT_SYSTEM_PROMPT);
        setUseSummaryModel(settings.use_summary_model);
        if (settings.provider) setProvider(settings.provider);
        if (settings.model) setModel(settings.model);
        setVisionUseInterviewModel(settings.vision_use_interview_model);
        if (settings.vision_provider) setVisionProvider(settings.vision_provider);
        if (settings.vision_model) setVisionModel(settings.vision_model);
        setExtractionUseInterviewModel(settings.extraction_use_interview_model);
        if (settings.extraction_provider) setExtractionProvider(settings.extraction_provider);
        if (settings.extraction_model) setExtractionModel(settings.extraction_model);
        setExtractionPrompt(settings.extraction_prompt?.trim() || null);
        setAnswerPrompt(settings.answer_prompt?.trim() || null);
        setPromptDefaults(defaults);
        setClipboardWatchEnabled(settings.clipboard_watch_enabled);
      } catch (error) {
        console.error('Failed to load interview settings:', error);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  useEffect(() => {
    invoke<boolean>('check_cbm_installed')
      .then(setCbmInstalled)
      .catch(() => setCbmInstalled(false));
  }, []);

  const loadActiveRepo = () => {
    invoke<ActiveRepoStatus | null>('api_get_active_repo_status')
      .then(setActiveRepo)
      .catch((error) => console.error('Failed to load active repo status:', error));
  };

  useEffect(() => {
    loadActiveRepo();
  }, []);

  const handleForgetRepo = async () => {
    setForgetting(true);
    try {
      await invoke('api_clear_active_repo');
      setActiveRepo(null);
      toast.success('Repo forgotten');
    } catch (error) {
      console.error('Failed to forget repo:', error);
      toast.error('Failed to forget repo', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setForgetting(false);
    }
  };

  const handleSave = async () => {
    if (promptDefaults) {
      const invalidPlaceholders = [
        ...unknownPromptPlaceholders(extractionPrompt ?? promptDefaults.extraction_prompt, promptDefaults.placeholders),
        ...unknownPromptPlaceholders(answerPrompt ?? promptDefaults.answer_prompt, promptDefaults.placeholders),
      ];
      if (invalidPlaceholders.length > 0) {
        toast.error('Fix invalid prompt placeholders before saving', {
          description: Array.from(new Set(invalidPlaceholders)).join(', '),
        });
        return;
      }
    }

    setSaving(true);
    // CBM must actually be installed for the toggle to take effect, regardless of
    // whatever the (possibly stale) local checkbox state claims.
    const effectiveClipboardWatchEnabled = clipboardWatchEnabled && cbmInstalled === true;
    try {
      await invoke('api_save_interview_settings', {
        systemPrompt: systemPrompt.trim() || null,
        useSummaryModel,
        provider: useSummaryModel ? null : provider,
        model: useSummaryModel ? null : (model.trim() || null),
        visionUseInterviewModel,
        visionProvider: visionUseInterviewModel ? null : visionProvider,
        visionModel: visionUseInterviewModel ? null : (visionModel.trim() || null),
        extractionUseInterviewModel,
        extractionProvider: extractionUseInterviewModel ? null : extractionProvider,
        extractionModel: extractionUseInterviewModel ? null : (extractionModel.trim() || null),
        clipboardWatchEnabled: effectiveClipboardWatchEnabled,
        extractionPrompt: extractionPrompt?.trim() || null,
        answerPrompt: answerPrompt?.trim() || null,
      });
      window.dispatchEvent(new CustomEvent('interview-clipboard-watch-changed', {
        detail: { enabled: effectiveClipboardWatchEnabled },
      }));
      toast.success('Interview settings saved');
      await Analytics.track('interview_settings_saved', {
        use_summary_model: useSummaryModel.toString(),
        provider: useSummaryModel ? 'summary' : provider,
        vision_use_interview_model: visionUseInterviewModel.toString(),
        extraction_use_interview_model: extractionUseInterviewModel.toString(),
        custom_extraction_prompt: Boolean(extractionPrompt).toString(),
        custom_answer_prompt: Boolean(answerPrompt).toString(),
        clipboard_watch_enabled: effectiveClipboardWatchEnabled.toString(),
      });
    } catch (error) {
      console.error('Failed to save interview settings:', error);
      toast.error('Failed to save interview settings', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="animate-pulse">
        <div className="h-4 bg-gray-200 rounded w-1/4 mb-4"></div>
        <div className="h-24 bg-gray-200 rounded mb-4"></div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-semibold mb-4">Interview Mode Settings</h3>
        <p className="text-sm text-gray-600 mb-6">
          Configure how the "Ask" feature in interview mode answers questions found in your transcript.
        </p>
      </div>

      <div className="space-y-2">
        <Label className="block text-sm font-medium text-gray-700">Roles</Label>
        <p className="text-xs text-gray-500">
          Named personas you pick from when starting a new interview — each sets the domain/persona
          for the AI's answers (e.g. "Backend Rust", "System Design").
        </p>
        <InterviewRolesManager />
      </div>

      {promptDefaults && (
        <PromptTemplateEditor
          defaults={promptDefaults}
          extractionPrompt={extractionPrompt}
          answerPrompt={answerPrompt}
          onExtractionPromptChange={setExtractionPrompt}
          onAnswerPromptChange={setAnswerPrompt}
          disabled={saving}
        />
      )}

      <div className="space-y-2">
        <Label className="block text-sm font-medium text-gray-700">Ask Answer Model</Label>
        <p className="text-xs text-gray-500">
          The model used when you click the Ask button to answer a question from your transcript.
        </p>
        <div className="flex items-center justify-between p-4 border rounded-lg">
          <div className="flex-1">
            <div className="font-medium">Use the same model as meeting summaries</div>
            <div className="text-sm text-gray-600">
              {summaryModelConfig
                ? `Currently using: ${summaryModelConfig.provider} / ${summaryModelConfig.model}`
                : 'Reuses whatever provider/model is configured in the Ai Summary tab'}
            </div>
          </div>
          <Switch
            checked={useSummaryModel}
            onCheckedChange={setUseSummaryModel}
            disabled={saving}
          />
        </div>
      </div>

      {!useSummaryModel && (
        <div className="space-y-4 p-4 border rounded-lg bg-gray-50">
          <div>
            <Label className="block text-sm font-medium text-gray-700 mb-1">Provider</Label>
            <Select value={provider} onValueChange={setProvider}>
              <SelectTrigger className="focus:ring-1 focus:ring-blue-500 focus:border-blue-500">
                <SelectValue placeholder="Select provider" />
              </SelectTrigger>
              <SelectContent>
                {INTERVIEW_PROVIDERS.map((p) => (
                  <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {provider !== 'builtin-ai' && (
            <div>
              <Label className="block text-sm font-medium text-gray-700 mb-1">Model</Label>
              <Input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={MODEL_PLACEHOLDER[provider] || 'model name'}
              />
            </div>
          )}

          <p className="text-xs text-gray-500">
            Uses the API key/endpoint already configured for this provider in the Ai Summary tab.
          </p>
        </div>
      )}

      <div className="flex items-center justify-between p-4 border rounded-lg">
        <div className="flex-1">
          <div className="font-medium">Use the same model for screenshot question extraction</div>
          <div className="text-sm text-gray-600">
            Only OpenAI and Claude can read screenshots. Turn this off to use one of them just for
            reading screenshots, while answers still use your regular interview model above.
          </div>
        </div>
        <Switch
          checked={visionUseInterviewModel}
          onCheckedChange={setVisionUseInterviewModel}
          disabled={saving}
        />
      </div>

      {!visionUseInterviewModel && (
        <div className="space-y-4 p-4 border rounded-lg bg-gray-50">
          <div>
            <Label className="block text-sm font-medium text-gray-700 mb-1">Vision Provider</Label>
            <Select value={visionProvider} onValueChange={setVisionProvider}>
              <SelectTrigger className="focus:ring-1 focus:ring-blue-500 focus:border-blue-500">
                <SelectValue placeholder="Select provider" />
              </SelectTrigger>
              <SelectContent>
                {VISION_PROVIDERS.map((p) => (
                  <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label className="block text-sm font-medium text-gray-700 mb-1">Vision Model</Label>
            <Input
              value={visionModel}
              onChange={(e) => setVisionModel(e.target.value)}
              placeholder={MODEL_PLACEHOLDER[visionProvider] || 'model name'}
            />
          </div>

          <p className="text-xs text-gray-500">
            Uses the API key already configured for this provider in the Ai Summary tab.
          </p>
        </div>
      )}

      <div className="space-y-2">
        <Label className="block text-sm font-medium text-gray-700">Question Extraction Model</Label>
        <p className="text-xs text-gray-500">
          The model used when you click "Extract Questions" to find and group questions from your transcript.
        </p>
        <div className="flex items-center justify-between p-4 border rounded-lg">
          <div className="flex-1">
            <div className="font-medium">Use the same model as Ask Answer</div>
            <div className="text-sm text-gray-600">
              Turn this off to use a different (e.g. more reliable or faster) model just for
              extraction, while answers still use your regular interview model above.
            </div>
          </div>
          <Switch
            checked={extractionUseInterviewModel}
            onCheckedChange={setExtractionUseInterviewModel}
            disabled={saving}
          />
        </div>
      </div>

      {!extractionUseInterviewModel && (
        <div className="space-y-4 p-4 border rounded-lg bg-gray-50">
          <div>
            <Label className="block text-sm font-medium text-gray-700 mb-1">Extraction Provider</Label>
            <Select value={extractionProvider} onValueChange={setExtractionProvider}>
              <SelectTrigger className="focus:ring-1 focus:ring-blue-500 focus:border-blue-500">
                <SelectValue placeholder="Select provider" />
              </SelectTrigger>
              <SelectContent>
                {INTERVIEW_PROVIDERS.map((p) => (
                  <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {extractionProvider !== 'builtin-ai' && (
            <div>
              <Label className="block text-sm font-medium text-gray-700 mb-1">Extraction Model</Label>
              <Input
                value={extractionModel}
                onChange={(e) => setExtractionModel(e.target.value)}
                placeholder={MODEL_PLACEHOLDER[extractionProvider] || 'model name'}
              />
            </div>
          )}

          <p className="text-xs text-gray-500">
            Uses the API key/endpoint already configured for this provider in the Ai Summary tab.
          </p>
        </div>
      )}

      <div className="flex items-center justify-between p-4 border rounded-lg">
        <div className="flex-1">
          <div className="font-medium">Watch clipboard for GitHub repos</div>
          <div className="text-sm text-gray-600">
            When you copy a GitHub repo URL, you'll be asked whether to clone and index it so
            Ask can reference its code when answering interview questions.
          </div>
          {cbmInstalled === false && (
            <div className="text-xs text-amber-700 mt-2">
              Requires{' '}
              <a
                href="https://github.com/DeusData/codebase-memory-mcp"
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                codebase-memory-mcp
              </a>{' '}
              to be installed. Install it, then reopen this tab.
            </div>
          )}
        </div>
        <Switch
          checked={clipboardWatchEnabled && cbmInstalled === true}
          onCheckedChange={setClipboardWatchEnabled}
          disabled={saving || cbmInstalled !== true}
        />
      </div>

      {activeRepo && (
        <div className="flex items-center justify-between p-4 border rounded-lg bg-gray-50">
          <div className="flex-1 min-w-0">
            <div className="font-medium">Currently indexed repo</div>
            <div className="text-sm text-gray-600 truncate">
              {activeRepo.repo_url} ({activeRepo.nodes} symbols, {activeRepo.edges} relationships)
            </div>
          </div>
          <Button variant="outline" onClick={handleForgetRepo} disabled={forgetting}>
            {forgetting ? 'Forgetting...' : 'Forget'}
          </Button>
        </div>
      )}

      <Button onClick={handleSave} disabled={saving}>
        {saving ? 'Saving...' : 'Save'}
      </Button>
    </div>
  );
}
