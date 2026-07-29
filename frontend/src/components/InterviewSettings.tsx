import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Textarea } from './ui/textarea';
import { Switch } from './ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Button } from './ui/button';
import { toast } from 'sonner';
import Analytics from '@/lib/analytics';
import { ModelConfig } from './ModelSettingsModal';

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
  clipboard_watch_enabled: boolean;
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
        const settings = await invoke<InterviewSettingsDto>('api_get_interview_settings');
        setSystemPrompt(settings.system_prompt?.trim() || DEFAULT_SYSTEM_PROMPT);
        setUseSummaryModel(settings.use_summary_model);
        if (settings.provider) setProvider(settings.provider);
        if (settings.model) setModel(settings.model);
        setVisionUseInterviewModel(settings.vision_use_interview_model);
        if (settings.vision_provider) setVisionProvider(settings.vision_provider);
        if (settings.vision_model) setVisionModel(settings.vision_model);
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
        clipboardWatchEnabled: effectiveClipboardWatchEnabled,
      });
      window.dispatchEvent(new CustomEvent('interview-clipboard-watch-changed', {
        detail: { enabled: effectiveClipboardWatchEnabled },
      }));
      toast.success('Interview settings saved');
      await Analytics.track('interview_settings_saved', {
        use_summary_model: useSummaryModel.toString(),
        provider: useSummaryModel ? 'summary' : provider,
        vision_use_interview_model: visionUseInterviewModel.toString(),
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
        <Label className="block text-sm font-medium text-gray-700">System Prompt</Label>
        <p className="text-xs text-gray-500">
          Sets the persona/domain for the AI's answers — e.g. what kind of interview this is.
        </p>
        <Textarea
          value={systemPrompt}
          onChange={(e) => setSystemPrompt(e.target.value)}
          rows={4}
          placeholder={DEFAULT_SYSTEM_PROMPT}
          disabled={saving}
        />
      </div>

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
